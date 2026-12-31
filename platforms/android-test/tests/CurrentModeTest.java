package local.lumatess.preview;

import java.io.*;
import java.net.*;
import java.util.Arrays;
import java.util.Objects;
import java.util.concurrent.*;

/** Plain JVM wire fixture. Only the explicitly opened numeric loopback peer is used. */
public final class CurrentModeTest {
    private static void check(boolean ok, String message) { if (!ok) throw new AssertionError(message); }
    private interface Response { void send(Socket peer) throws Exception; }
    private static byte[] frame(int mode, int setting) {
        byte[] b=new byte[mode==16?14:20];b[0]=0x70;b[1]=5;b[2]=(byte)mode;b[3]=(byte)setting;
        Arrays.fill(b,b.length-7,b.length-2,(byte)255);b[b.length-2]=13;b[b.length-1]=10;return b;
    }
    private static void expect(Response response, String expected) throws Exception {
        expect(response,expected,null,true);
    }
    private static void expect(Response response, String expected, String expectedHex, boolean capture) throws Exception {
        expect(response,expected,expectedHex,capture,-1,-1);
    }
    private static void expect(Response response, String expected, String expectedHex, boolean capture, long id, int version) throws Exception {
        InetAddress loop=InetAddress.getByAddress(new byte[]{127,0,0,1});
        try (ServerSocket listener=new ServerSocket(0,1,loop)) {
            listener.setSoTimeout(3000);
            FutureTask<Void> peer=new FutureTask<>(()->{
                try(Socket socket=listener.accept()) {
                    socket.setSoTimeout(3000);
                    byte[] request=new byte[4];new DataInputStream(socket.getInputStream()).readFully(request);
                    check(Arrays.equals(request,new byte[]{0x70,5,13,10}),"expected only current-mode request");
                    response.send(socket);
                    check(socket.getInputStream().read()==-1,"extra command on connection");
                }return null;
            });
            Thread thread=new Thread(peer);thread.setDaemon(true);thread.start();
            int[] opens={0};
            CurrentMode.Snapshot result=CurrentMode.query(true,capture,(socket,deadline)->{
                check(++opens[0]==1,"reconnected"); long remaining=deadline-System.nanoTime();
                check(remaining>0 && remaining<=TimeUnit.MILLISECONDS.toNanos(900),"connection budget");
                socket.connect(new InetSocketAddress(loop,listener.getLocalPort()));
            });
            String actual=result==null?null:result.label;
            check(Objects.equals(expectedHex,result==null?null:result.replyHex),"unexpected probe bytes for "+expected);
            check(Objects.equals(expected,actual),"expected "+expected+", got "+actual);
            if(result!=null){
                long actualId=result.presetId;int actualVersion=result.presetVersion;
                check(actualId==id && actualVersion==version,"expected "+expected+" record "+id+" v"+version+", got "+actualId+" v"+actualVersion);
            }
            check(opens[0]==1,"query count");peer.get(4,TimeUnit.SECONDS);
        }
    }
    public static void main(String[] args) throws Exception {
        check(!CurrentMode.captureRequested(true,null),"default must not capture");
        check(CurrentMode.captureRequested(true,true),"typed opt-in must capture");
        for (Object[] invalid:new Object[][]{{true,"true"},{true,1},{null,true},{false,true},{"true",true}}) {
            try {CurrentMode.captureRequested(invalid[0],invalid[1]);throw new AssertionError("invalid bridge option");}
            catch(IOException expected){}
        }
        for (Object flag:new Object[]{null,false,"true",1}) {
            check(CurrentMode.query(flag,true,(socket,end)->{throw new AssertionError("unrequested I/O: "+flag);})==null,
                    "absent or non-boolean flag must skip mode lookup");
        }
        int[] modes={0x10,0x10,0x20,0x90,0x30,0x40,0x50,0xff};
        String[] labels={"Lamp (off)","Lamp","Animation","Paint","Clock","Music","Mood lighting",null};
        for(int i=0;i<modes.length;i++) {
            byte[] data=frame(modes[i],i);data[4]=(byte)0xab;
            if(data.length==20){data[6]=(byte)0xfe;data[7]=0x12;data[8]=(byte)0xab;data[9]=0x34;data[10]=(byte)0xfa;}
            boolean record=modes[i]==0x20 || modes[i]==0x30 || modes[i]==0x40;
            long id=record?0xfe12ab34L:-1;int version=record?250:-1;
            StringBuilder hex=new StringBuilder();for(byte b:data)hex.append(String.format("%02x",b&255));
            expect(p->p.getOutputStream().write(data),labels[i],null,false,id,version);
            expect(p->p.getOutputStream().write(data),labels[i],labels[i]==null?null:hex.toString(),true,id,version);
        }
        // CRLF inside the 12-byte binary prefix is payload, even at a TCP boundary.
        byte[] longer=Arrays.copyOf(frame(0x40,0),20);
        longer[4]=13;longer[5]=10;longer[12]=0;longer[18]=13;longer[19]=10;
        expect(p->{p.getOutputStream().write(longer,0,6);Thread.sleep(15);
                   p.getOutputStream().write(longer,6,14);},"Music","700540000d0a00000000000000ffffffffff0d0a",true,0,0);
        byte[] shortReply={0x70,5,0,-1,-1,-1,-1,-1,13,10};
        expect(p->p.getOutputStream().write(shortReply),null,"700500ffffffffff0d0a",true);
        expect(p->{p.getOutputStream().write(shortReply);p.shutdownOutput();},null,null,false);
        for(byte[] extra:new byte[][]{Arrays.copyOf(longer,21),Arrays.copyOf(shortReply,20)}) {
            expect(p->{p.getOutputStream().write(extra);p.shutdownOutput();},extra.length==21?"Music":null);
        }
        byte[] badTail=frame(48,1);badTail[13]=0;byte[] shortClock=frame(16,1);shortClock[2]=48;
        for(byte[] bad:new byte[][]{badTail,shortClock,new byte[0],Arrays.copyOf(longer,6),Arrays.copyOf(longer,19),
                {0x70,5,0x30,0,0,0,0,0,0,0,0,13,10}}) {
            expect(p->{p.getOutputStream().write(bad);p.shutdownOutput();},null);
        }
        for (int i:new int[]{0,1}) {
            byte[] wrong=frame(0x50,0);wrong[i]++;
            expect(p->p.getOutputStream().write(wrong),null);
        }
        // A slow prefix or slow suffix must not restart the original 900ms budget.
        for(int bytes:new int[]{4,13}) expect(p->{
            Thread.sleep(400);p.getOutputStream().write(frame(0x30,1),0,bytes);
            p.setSoTimeout(750); // more than the remaining total budget, less than a new one
            check(p.getInputStream().read()==-1,"query did not close at its original deadline");
        },null);
        check(CurrentMode.query(true,true,(socket,d)->{throw new ConnectException();})==null,"unavailable connection");
        // Platform route lookup is not a timed Socket.connect; it must not hold the selection hostage.
        long start=System.nanoTime();
        check(CurrentMode.query(true,true,(socket,d)->{
            try { Thread.sleep(1600); } catch (InterruptedException stopped) { Thread.currentThread().interrupt(); }
            throw new IOException("no route");
        })==null,"blocked route lookup");
        check(System.nanoTime()-start<TimeUnit.MILLISECONDS.toNanos(1200),"blocked lookup exceeded the query budget");
        System.out.println("PASS: typed opt-in, exact 10/14/20-byte replies only, unchanged mode labels, one read-only wire request within 900ms");
    }
}
