package local.lumatess.preview;

import java.io.IOException;
import java.net.Inet4Address;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;
import static local.lumatess.preview.TittleRenameTest.*;

/** Actual mode selector + request-driven TCP fixtures. No network or Android runtime. */
public final class ModeIdentityTest {
    static final byte[] QUERY={0x70,3,13,10};
    static final Inet4Address target;
    static {try{target=TittleStatus.privateIP(IP);}catch(IOException e){throw new AssertionError(e);}}
    static final class Wire extends Peer {
        Wire(int minor){firmware(minor);}
        public Inet4Address getInetAddress(){return target;}
        public int getPort(){return 9999;}
        void verify(int count){
            check(sent.size()==count && closes==1,"unexpected number of requests or closes");
            check(Arrays.equals(sent.get(0),TittlePackets.status()),"missing status");
            check(Arrays.equals(sent.get(1),QUERY),"missing explicit identity read");
        }
    }
    static String identify(CachedModes.Session session,TittleStatus.Reply status,long end,CachedModes.Guard guard)throws IOException{
        return OriginalIdentity.mode(target,"wlan0",status,37,end,(proc,deadline)->null,session,guard,
            deadline->{throw new AssertionError("reconnect or passive retry");});
    }
    static void exercise(String slug,int minor,boolean changed)throws Exception{
        Wire initial=new Wire(minor),renewal=new Wire(minor);
        long[] now={0};CachedModes modes=new CachedModes(CachedModesTest::asset,20000,()->now[0]);
        long attempt=modes.beginProbe();String token;
        try(ModeSocket socket=new ModeSocket(initial)){
            long end=System.nanoTime()+TimeUnit.SECONDS.toNanos(2);
            TittleStatus.Reply status=TittleStatus.parse(socket.exchange(TittlePackets.status(),end,()->{}));
            String pin=identify(socket,status,end,()->{});
            check(pin.equals(MAC),"wrong pin, including binary CRLF");
            token=modes.issue(attempt,IP,status,pin);
        }
        initial.verify(2);
        now[0]=IdleModeTest.TTL;
        if(changed)renewal.replies[1][renewal.replies[1].length-7]^=1;
        CachedModes.Link link=new CachedModes.Link(){
            public void requireLan(){}
            public CachedModes.Session open(long end){check(renewal.opens++==0,"retry");return new ModeSocket(renewal);}
            public String identity(CachedModes.Session session,TittleStatus.Reply fresh,long end,CachedModes.Guard guard)throws IOException{
                return identify(session,fresh,end,guard);
            }
        };
        byte[] command=CachedModes.clockFace(slug)?CachedModes.clock(slug,44,2028,2,29,23,58,59):CachedModes.music(slug,44,53);
        CachedModes.Intent intent=new CachedModes.Intent(17);
        if(changed){
            IdleModeTest.denied(()->modes.start(IP,token,slug,command,link,false,null,true,intent),"idle_unverified",false);
            renewal.verify(2);return;
        }
        check(modes.start(IP,token,slug,command,link,false,null,true,intent).modeAckVerified,"mode not acknowledged");
        renewal.verify(3);
        check(Arrays.equals(renewal.sent.get(2),command),"wrong mode command");
        check(renewal.gap>=250_000_000L,"mode sent before the post-identity quiet interval");
        IdleModeTest.denied(()->modes.requireSelection(IP,token),"selection_changed",false);
    }
    public static void main(String[] args)throws Exception{
        for(int minor:new int[]{5,10})for(String slug:new String[]{"digital","glow"}){
            exercise(slug,minor,false);exercise(slug,minor,true);
        }
        System.out.println("PASS: denied neighbor access, exact initial and renewed identity, changed MAC refused, no replay");
    }
}
