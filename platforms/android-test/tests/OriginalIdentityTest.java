package local.lumatess.preview;
import java.io.*;
import java.net.*;
import java.util.Arrays;

public class OriginalIdentityTest {
    static final Inet4Address IP;
    static {try{IP=TittleStatus.privateIP("192.168.1.44");}catch(Exception e){throw new AssertionError(e);}}
    static final byte[] info={0x70,4,'C','u','b','e',0,2,0x11,0x22,0x33,0x44,0x55,(byte)192,(byte)168,1,44,13,10};
    static final String ARP="192.168.1.44 0x1 0x2 02:11:22:33:44:55 * wlan0\n";
    static String resolve(String arp,String neigh,int api,byte[] frame)throws IOException{
        return OriginalIdentity.resolve(IP,"wlan0","Cube",api,System.nanoTime()+1000000000L,(proc,end)->proc?arp:neigh,end->new Socket(){
            public InetAddress getInetAddress(){return IP;} public int getPort(){return 9999;}
            public void setSoTimeout(int ms){assert ms>0;}
            public InputStream getInputStream(){if(frame==null)throw new AssertionError("Unexpected fallback");return new ByteArrayInputStream(frame){public int read(byte[] b,int off,int len){return super.read(b,off,Math.min(len,2));}};}
            public OutputStream getOutputStream(){throw new AssertionError("Passive proof wrote to network");}
        });
    }
    static TittleStatus.Reply status(int minor)throws IOException{
        byte[] data=new byte[29];data[0]=0x60;data[1]=2;data[2]=(byte)minor;
        System.arraycopy(info,2,data,6,4);data[27]=13;data[28]=10;
        return TittleStatus.parse(data);
    }
    static String modeFrame(int api,byte[] frame)throws IOException{
        return OriginalIdentity.mode(IP,"wlan0",status(9),api,System.nanoTime()+1000000000L,(proc,end)->null,null,()->{},end->new Socket(){
            public InetAddress getInetAddress(){return IP;} public int getPort(){return 9999;}
            public void setSoTimeout(int ms){assert ms>0;}
            public InputStream getInputStream(){return new ByteArrayInputStream(frame){
                public int read(byte[] b,int off,int len){
                    if(available()==0 && frame==info)throw new AssertionError("Required EOF on complete direct report");
                    return super.read(b,off,Math.min(len,2));
                }
            };}
            public OutputStream getOutputStream(){throw new AssertionError("Direct report attempted a command");}
        });
    }
    // A restricted handset has neither neighbor source. This peer never volunteers a report.
    static class RequestedPeer extends Socket {
        final ByteArrayOutputStream sent=new ByteArrayOutputStream();
        final byte[] reply;
        RequestedPeer(byte[] reply){this.reply=reply;}
        public InetAddress getInetAddress(){return IP;}
        public int getPort(){return 9999;}
        public void setSoTimeout(int ms){assert ms>0 && ms<=450;}
        public OutputStream getOutputStream(){return sent;}
        public InputStream getInputStream(){return new ByteArrayInputStream(reply){
            public int available(){return sent.size()==0?0:super.available();}
            public int read(byte[] b,int off,int len){
                assert Arrays.equals(sent.toByteArray(),new byte[]{0x70,3,13,10}):"expected one read-only identity request";
                return super.read(b,off,Math.min(len,2));
            }
        };}
    }
    static String restricted(RequestedPeer peer,OriginalIdentity.Tables tables,CachedModes.Guard guard)throws IOException{
        return OriginalIdentity.mode(IP,"wlan0",status(10),37,System.nanoTime()+1000000000L,
            tables,new ModeSocket(peer),guard,end->{throw new AssertionError("Second connection");});
    }
    static void badReply(byte[] data)throws Exception{
        RequestedPeer peer=new RequestedPeer(data);
        denied(()->restricted(peer,(proc,end)->null,()->{}));
        assert peer.sent.size()==4 : "missing query or retry";
    }
    static void restrictedFailures()throws Exception{
        byte[] requested=info.clone();requested[1]=3;
        assert !DiscoveryScan.valid(requested,requested.length,IP);
        badReply(info); // Unsolicited 70 04 must not satisfy a 70 03 query.
        for(int offset:new int[]{0,2,6,7,13,16,17,18}){
            byte[] bad=requested.clone();bad[offset]^=1;badReply(bad);
        }
        byte[] zero=requested.clone();Arrays.fill(zero,7,13,(byte)0);badReply(zero);
        badReply(Arrays.copyOf(requested,requested.length-1));
        badReply(Arrays.copyOf(requested,requested.length+1));
        RequestedPeer timeout=new RequestedPeer(requested){
            public InputStream getInputStream(){return new InputStream(){
                public int read()throws IOException{throw new SocketTimeoutException();}
            };}
        };
        denied(()->restricted(timeout,(proc,end)->null,()->{}));assert timeout.sent.size()==4;
        RequestedPeer wrongPeer=new RequestedPeer(requested){public int getPort(){return 9998;}};
        denied(()->restricted(wrongPeer,(proc,end)->null,()->{}));assert wrongPeer.sent.size()==0;
        RequestedPeer peer=new RequestedPeer(requested);
        assert restricted(peer,(proc,end)->proc?ARP:null,()->{}).equals("02:11:22:33:44:55");
        denied(()->restricted(peer,(proc,end)->proc?ARP:"192.168.1.44 dev wlan0 lladdr 02:11:22:33:44:66 REACHABLE",()->{}));
        denied(()->restricted(peer,(proc,end)->proc?ARP+ARP:null,()->{}));
        int[] checks={0};
        denied(()->restricted(peer,(proc,end)->null,()->{if(++checks[0]==3)throw new IOException("cancelled");}));
        assert peer.sent.size()==0 : "kernel evidence or cancellation must preclude a query";
    }
    static void restrictedMode()throws Exception{
        byte[] requested=info.clone();requested[1]=3;
        RequestedPeer peer=new RequestedPeer(requested);
        String observed=restricted(peer,(proc,end)->null,()->{});
        assert observed.equals("02:11:22:33:44:55") && peer.sent.size()==4;
    }
    interface Action {void run()throws Exception;}
    static void denied(Action a)throws Exception{try{a.run();}catch(IOException e){return;}throw new AssertionError("Unverified peer accepted");}
    public static void main(String[] args)throws Exception{
        String mac="02:11:22:33:44:55";
        assert mac.equals(resolve(ARP,null,28,null));
        assert mac.equals(resolve(null,"192.168.1.44 dev wlan0 lladdr "+mac+" REACHABLE",35,null));
        TittleStatus.awaitStatus(IP,System.nanoTime()+20_000_000L); // No passive traffic on a kernel hit.
        // A matching last table returned after the read deadline is not usable evidence.
        denied(()->OriginalIdentity.mode(IP,"wlan0",status(10),35,System.nanoTime()+100000000L,(proc,end)->{
            if(proc)return ARP;
            while(System.nanoTime()<end)java.util.concurrent.locks.LockSupport.parkNanos(end-System.nanoTime());
            return null;
        },null,()->{ },end->{throw new AssertionError("Retried after timeout");}));
        denied(()->modeFrame(35,Arrays.copyOf(info,15)));
        byte[] wrongIp=info.clone();wrongIp[16]++;denied(()->modeFrame(35,wrongIp));
        byte[] wrongName=info.clone();wrongName[2]='B';denied(()->modeFrame(35,wrongName));
        byte[] extra=Arrays.copyOf(info,info.length+1);denied(()->modeFrame(35,extra));

        denied(()->resolve(ARP,"192.168.1.44 dev wlan0 lladdr 02:11:22:33:44:66 REACHABLE",35,null));
        denied(()->resolve(ARP+ARP,null,35,null));denied(()->resolve(ARP.replace("wlan0","eth0"),null,35,null));
        denied(()->resolve(null,"192.168.1.44 dev wlan0 FAILED",35,null));denied(()->resolve(null,null,28,null));
        denied(()->resolve(null,null,35,new byte[0]));denied(()->resolve(null,null,35,Arrays.copyOf(info,15)));
        for(int offset:new int[]{0,1,2,6,7,16,18}){byte[] bad=info.clone();bad[offset]^=1;denied(()->resolve(null,null,35,bad));}
        byte[] doubleReply=Arrays.copyOf(info,info.length*2);System.arraycopy(info,0,doubleReply,info.length,info.length);
        denied(()->resolve(null,null,35,doubleReply));
        // Rejected passive frames should not pace status either.
        TittleStatus.awaitStatus(IP,System.nanoTime()+20_000_000L);
        assert mac.equals(modeFrame(35,info));
        assert mac.equals(modeFrame(28,info)); // Some API 28 tablets also deny both neighbor tables.
        try{TittleStatus.awaitStatus(IP,System.nanoTime()+20_000_000L);throw new AssertionError("Missing passive mode pacing");}
        catch(SocketTimeoutException expected){}
        TittleStatus.awaitStatus(IP,System.nanoTime()+1_000_000_000L);
        assert mac.equals(resolve(null,null,35,info)); // only direct fully validated record, never status or saved MAC
        try{TittleStatus.awaitStatus(IP,System.nanoTime()+20_000_000L);throw new AssertionError("Missing passive Original pacing");}
        catch(SocketTimeoutException expected){}
        restrictedFailures();
        restrictedMode();
        System.out.println("PASS: requested mode identity, passive pacing, kernel hits and rejected identity evidence.");
    }
}
