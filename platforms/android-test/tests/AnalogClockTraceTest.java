package local.lumatess.preview;

import java.io.*;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.*;

/** Production CachedModes + ModeSocket; streams only, no connections or Android runtime. */
public final class AnalogClockTraceTest {
    static void check(boolean ok,String why){if(!ok)throw new AssertionError(why);}
    static class Wire extends Socket {
        final int minor; final String fault; final byte[] reply;
        int statusWrites,attempts,offset; boolean statusPending;
        Wire(int minor,String fault,byte[] reply){this.minor=minor;this.fault=fault;this.reply=reply;}
        @Override public void setSoTimeout(int unused){}
        @Override public OutputStream getOutputStream(){return new OutputStream(){
            public void write(int b){throw new AssertionError();}
            public void write(byte[] p)throws IOException{
                if(p[0]==0x60){check(++statusWrites==1,"repeated preflight");statusPending=true;return;}
                check(p[0]==0x34 && ++attempts==1,"retry or upload");
                if(fault.equals("write"))throw new IOException("do not expose");
            }
            public void flush()throws IOException{if(attempts>0 && fault.equals("flush"))throw new IOException();}
        };}
        @Override public InputStream getInputStream(){return new InputStream(){
            public int read(){throw new AssertionError();}
            public int available(){return statusWrites==1 && !statusPending && fault.equals("queued")?1:0;}
            public int read(byte[] b,int start,int len)throws IOException{
                if(statusPending){
                    statusPending=false;
                    byte[] s=CachedModesTest.status(2,fault.equals("wrong-status")?99:minor);
                    System.arraycopy(s,0,b,start,s.length);return s.length;
                }
                if(offset<reply.length){
                    int chunk=fault.equals("fragment")?1:len;
                    int n=Math.min(chunk,reply.length-offset);
                    System.arraycopy(reply,offset,b,start,n);offset+=n;return n;
                }
                if(fault.equals("timeout"))throw new SocketTimeoutException();
                return -1;
            }
        };}
    }
    static byte[] bytes(String hex){byte[] b=new byte[hex.length()/2];for(int i=0;i<b.length;i++)b[i]=(byte)Integer.parseInt(hex.substring(i*2,i*2+2),16);return b;}
    static void scenario(int minor,String fault,String input,String phase,String outcome,String captured,String code,int writes)throws Exception{
        String ip=CachedModesTest.IP;
        CachedModes modes=new CachedModes(CachedModesTest::asset);
        String token=modes.issue(modes.beginProbe(),ip,TittleStatus.parse(CachedModesTest.status(2,minor)));
        AnalogClockTrace trace=new AnalogClockTrace();Wire wire=new Wire(minor,fault,bytes(input));
        int[] opened={0};
        CachedModes.Link link=new CachedModes.Link(){
            public void requireLan()throws IOException{if(fault.equals("lan"))throw new IOException();}
            public CachedModes.Session open(long end)throws IOException{
                check(++opened[0]==1,"reconnect");
                if(fault.equals("open"))throw new IOException();
                return new ModeSocket(wire);
            }
        };
        try{
            CachedModes.Result r=modes.start(ip,token,"analog",CachedModes.clock("analog",72,2028,1,2,3,4,5),link,true,trace);
            check(code==null && r.modeAckVerified && !r.uploadAckVerified && r.uploadPackets==0,"false success");
        }catch(CachedModes.Failure e){check(e.code.equals(code),fault+" public code: "+e.code);check(e.writeAttempted==(writes!=0),fault+" wrong write receipt");}
        String snapshot=trace.summary();Map<String,String> fields=new HashMap<>();
        for(String pair:snapshot.split(" ")){String[] kv=pair.split("=",2);fields.put(kv[0],kv[1]);}
        check(wire.attempts==writes && wire.statusWrites==(fault.equals("lan")||fault.equals("open")?0:1),"wrong write count");
        check(trace.phase.equals(phase) && trace.outcome.equals(outcome) && fields.get("reply").equals(captured),fault+": "+snapshot);
        boolean fresh=!(phase.equals("status")||phase.equals("open")||phase.equals("lan"));
        check(trace.firmware.equals(fresh?"2."+minor:"unknown") && trace.slot().equals(fresh?trace.firmware:"other"),snapshot);
        long last=-1;
        for(String key:new String[]{"writeUs","flushUs","readUs","firstByteUs","lastByteUs","exchangeEndUs","attemptUs"}){
            long t=Long.parseLong(fields.get(key));if(t<0)continue;check(t>=last,"non-monotonic timing: "+snapshot);last=t;
        }
        check((Long.parseLong(fields.get("writeUs"))>=0)==(writes==1),snapshot);
        check((Long.parseLong(fields.get("flushUs"))>=0)==(phase.equals("flush")||phase.equals("read")),snapshot);
        check((Long.parseLong(fields.get("readUs"))>=0)==phase.equals("read"),snapshot);
        check((Long.parseLong(fields.get("firstByteUs"))>=0)==!captured.isEmpty(),snapshot);
        check((Long.parseLong(fields.get("exchangeEndUs"))>=0)==fresh,snapshot);
    }
    public static void main(String[] args)throws Exception{
        check(new CachedModes((name,max)->{throw new FileNotFoundException();}).verifiedSlugs().isEmpty(),"missing catalog");
        check(new CachedModes((name,max)->new byte[max]).verifiedSlugs().isEmpty(),"unverified catalog");
        if(System.getProperty("fixture.apk")==null && java.nio.file.Files.notExists(java.nio.file.Paths.get("../../app/resources/mode-pack"))){
            System.out.println("PASS: absent and invalid assets not advertised; optional transfer scenarios skipped");return;
        }
        for(int minor:new int[]{5,10}){
            for(String ack:new String[]{"00000d0a","000034000d0a"})scenario(minor,"fragment",ack,"read","ack",ack,null,1);
            for(String end:new String[]{"eof","timeout"})for(String prefix:new String[]{"","000034"})
                scenario(minor,end,prefix,"read",end,prefix,"mode_ack_unverified",1);
            scenario(minor,"wrong-op","000041000d0a","read","mismatch","000041000d0a","mode_ack_unverified",1);
            scenario(minor,"oversized","000034000d0a000000","read","oversized","000034000d0a0000","mode_ack_unverified",1);
            scenario(minor,"malformed","00000000000000","read","malformed","00000000000000","mode_ack_unverified",1);
            scenario(minor,"data","00003401010d0a","read","data-request","00003401010d0a","data_required",1);
            for(String where:new String[]{"write","flush"})scenario(minor,where,"",where,"io-error","","mode_ack_unverified",1);
            scenario(minor,"queued","","before-write","io-error","","preflight_failed",0);
            scenario(minor,"wrong-status","","status","unverified","","status_unverified",0);
            scenario(minor,"open","","open","unverified","","preflight_failed",0);
            scenario(minor,"lan","","lan","unverified","","selection_changed",0);
        }
        System.out.println("PASS: private Analog selection evidence, strict replies, no replay, no status bytes");
    }
}
