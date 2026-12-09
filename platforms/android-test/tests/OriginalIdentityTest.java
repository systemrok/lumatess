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
    interface Action {void run()throws Exception;}
    static void denied(Action a)throws Exception{try{a.run();}catch(IOException e){return;}throw new AssertionError("Unverified peer accepted");}
    public static void main(String[] args)throws Exception{
        String mac="02:11:22:33:44:55";
        assert mac.equals(resolve(ARP,null,28,null));
        assert mac.equals(resolve(null,"192.168.1.44 dev wlan0 lladdr "+mac+" REACHABLE",35,null));
        assert mac.equals(resolve(null,null,35,info)); // only direct fully validated record, never status or saved MAC
        denied(()->resolve(ARP,"192.168.1.44 dev wlan0 lladdr 02:11:22:33:44:66 REACHABLE",35,null));
        denied(()->resolve(ARP+ARP,null,35,null));denied(()->resolve(ARP.replace("wlan0","eth0"),null,35,null));
        denied(()->resolve(null,"192.168.1.44 dev wlan0 FAILED",35,null));denied(()->resolve(null,null,28,null));
        denied(()->resolve(null,null,35,new byte[0]));denied(()->resolve(null,null,35,Arrays.copyOf(info,15)));
        for(int offset:new int[]{0,1,2,6,7,16,18}){byte[] bad=info.clone();bad[offset]^=1;denied(()->resolve(null,null,35,bad));}
        byte[] doubleReply=Arrays.copyOf(info,info.length*2);System.arraycopy(info,0,doubleReply,info.length,info.length);
        denied(()->resolve(null,null,35,doubleReply));
        System.out.println("Positive target-only MAC proof and contradictory/partial/missing evidence cases verified.");
    }
}
