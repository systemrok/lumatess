package local.lumatess.preview;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;
import static local.lumatess.preview.TittleStatusTest.*;

/** In-memory transport. Records writes after the same before-write guard as ModeSocket. */
public final class WeatherSenderTest {
    static final String IP="192.168.1.9";
    static class Peer implements CachedModes.Link, CachedModes.Session {
        final List<byte[]> writes=new ArrayList<>();
        final CachedModes mode=new CachedModes((name,max)->{throw new AssertionError("No upload");});
        final TittleStatus.Reply selected=TittleStatus.parse(LONG);
        final String token=mode.issue(mode.beginProbe(),IP,selected);
        byte[] status=SHORT.clone(), ack=hex("0000b0000d0a");
        int opens,closes,cancelAt=-1; String observed="",unit="F";
        Peer() throws IOException {}
        public void requireLan(){}
        static void bounded(long end){long left=end-System.nanoTime();check(left>0 && left<=TimeUnit.MILLISECONDS.toNanos(2500),"bounded step");}
        public CachedModes.Session open(long end){bounded(end);opens++;return this;}
        public byte[] exchange(byte[] packet,long end,CachedModes.Guard guard)throws IOException{
            bounded(end);if(cancelAt==writes.size())mode.beginProbe();guard.check();writes.add(packet);
            if(packet[0]==0x60)return status;
            if(cancelAt==2)mode.forget(IP);
            if(ack==null)throw new IOException("No ACK");return ack;
        }
        public void close(){closes++;}
        void run(String ip,String selection)throws IOException{
            CachedModes.Guard guard=mode.requireSelection(ip,selection);
            WeatherSender.send(0xfedcba98L,0x1234,135,76,171,unit,guard,
                fresh->ControlTarget.verify(selected,fresh,"00:11:22:33:44:55","",observed),this);
        }
        void refused(String code,int writesExpected)throws IOException{
            try{run(IP,token);throw new AssertionError("Expected refusal");}
            catch(CachedModes.Failure e){check(e.code.equals(code),e.getMessage());}
            check(opens==1 && closes==1 && writes.size()==writesExpected,"writes/close on refusal");
        }
    }
    // Real ModeSocket frame reader, with a fragmented reply already available after each write.
    static void fragmented(String reply,boolean success)throws Exception{
        int[] writes={0};
        ModeSocket session=new ModeSocket(new java.net.Socket(){
            java.io.ByteArrayInputStream bytes=new java.io.ByteArrayInputStream(new byte[0]);
            @Override public void setSoTimeout(int ms){check(ms>0 && ms<=2500,"read timeout");}
            @Override public java.io.InputStream getInputStream(){return new java.io.InputStream(){
                public int available(){return bytes.available();}
                public int read(){return bytes.read();}
                public int read(byte[] b,int off,int len){return bytes.read(b,off,Math.min(1,len));}
            };}
            @Override public java.io.OutputStream getOutputStream(){return new java.io.OutputStream(){
                public void write(int value){throw new AssertionError();}
                public void write(byte[] p){
                    writes[0]++;check(writes[0]==1?p[0]==0x60:writes[0]==2 && p[0]==(byte)0xb0,"unexpected write");
                    bytes=new java.io.ByteArrayInputStream(writes[0]==1?LONG:hex(reply));
                }
            };}
        });
        CachedModes.Link link=new CachedModes.Link(){
            public void requireLan(){} public CachedModes.Session open(long end){return session;}
        };
        try{WeatherSender.send(1,18,0,0,0,"C",()->{},fw->check(fw.firmware.equals("2.10"),"fw"),link);
            check(success,"Weather ACK prefix must not confirm a longer reply");}
        catch(CachedModes.Failure e){check(!success && e.code.equals("weather_ack_unverified"),e.getMessage());}
        check(writes[0]==2,"single command");
    }
    public static void main(String[] args)throws Exception{
        fragmented("0000b0000d0a",true);fragmented("0000b0000d0a77",false);fragmented("0000b0",false);
        for(String unit:Arrays.asList("F","C")){
            Peer p=new Peer();p.unit=unit;p.run(IP,p.token);
            check(p.opens==1 && p.closes==1 && p.writes.size()==2,"one stream and two exchanges");
            check(Arrays.equals(p.writes.get(0),hex("6001000d0a")),"status only preflight");
            check(Arrays.equals(p.writes.get(1),hex("b0fedcba981234874cab"+(unit.equals("F")?"01":"00")+"000000000d0a")),"retail Weather frame");
        }
        for(String bad:Arrays.asList("00000d0a","0000b0010d0a","000010000d0a","0000b0000d0a00",null)){
            Peer p=new Peer();p.ack=bad==null?null:hex(bad);p.refused("weather_ack_unverified",2);
        }
        for(int pos:new int[]{0,1,2,6}){Peer p=new Peer();p.status[pos]++;p.refused("status_unverified",1);}
        Peer reassigned=new Peer();reassigned.observed="00:11:22:33:44:66";reassigned.refused("status_unverified",1);
        for(int stage:new int[]{0,1,2}){Peer p=new Peer();p.cancelAt=stage;p.refused("selection_changed",stage);}
        Peer p=new Peer();refused(()->p.run("192.168.1.10",p.token));refused(()->p.run(IP,"stale"));
        p.mode.beginProbe();refused(()->p.run(IP,p.token));check(p.opens==0,"wrong IP/token/generation before open");
        System.out.println("Weather sender: guarded status + single Weather frame, strict ACK and no retries");
    }
}
