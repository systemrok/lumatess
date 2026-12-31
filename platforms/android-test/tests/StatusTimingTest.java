package local.lumatess.preview;

import java.net.InetAddress;
import java.net.SocketTimeoutException;
import static local.lumatess.preview.TittleRenameTest.*;

/** No Android runtime, controller or network. */
public final class StatusTimingTest {
    static final class TimedPeer extends Peer {
        final InetAddress peer;
        long sentAt;
        TimedPeer(String ip) throws Exception {peer=TittleStatus.privateIP(ip);}
        @Override public InetAddress getInetAddress(){return peer;}
    }
    static void status(TimedPeer peer,long budget)throws Exception {
        try(ModeSocket socket=new ModeSocket(peer)){
            socket.exchange(TittlePackets.status(),System.nanoTime()+budget,()->peer.sentAt=System.nanoTime());
        }
    }
    public static void main(String[] args)throws Exception {
        TimedPeer a=new TimedPeer(IP),b=new TimedPeer("10.77.0.92"),quick=new TimedPeer(IP),next=new TimedPeer(IP);
        check(OLD.equals(a.run(MAC,OLD).name) && a.sent.size()==2,"read-only identity");
        status(b,100_000_000L);
        check(b.sent.size()==1,"another Tittle is independent");
        try {status(quick,20_000_000L);throw new AssertionError("status should expire before dispatch");}
        catch(SocketTimeoutException expected){check(quick.sent.isEmpty(),"expired request wrote data");}
        status(next,1_000_000_000L);
        check(next.sentAt-a.identityAt>=250_000_000L && next.sent.size()==1,"status before 250 ms");
        status(new TimedPeer(IP),100_000_000L); // ordinary status does not restart the guard
        // A final selection/link check can itself take time or leave unsolicited data queued.
        TimedPeer late=new TimedPeer(IP);
        try(ModeSocket socket=new ModeSocket(late)){
            long end=System.nanoTime()+50_000_000L;
            socket.exchange(TittlePackets.status(),end,()->{
                while(System.nanoTime()<end)java.util.concurrent.locks.LockSupport.parkNanos(end-System.nanoTime());
            });
            throw new AssertionError("status dispatched after deadline");
        }catch(SocketTimeoutException expected){check(late.sent.isEmpty(),"late status write");}
        TimedPeer queued=new TimedPeer(IP);
        try(ModeSocket socket=new ModeSocket(queued)){
            socket.exchange(TittlePackets.status(),System.nanoTime()+1_000_000_000L,
                ()->queued.pending=new java.io.ByteArrayInputStream(new byte[]{1}));
            throw new AssertionError("status dispatched despite queued data");
        }catch(java.io.IOException expected){check(queued.sent.isEmpty(),"status sent over queued data");}
        System.out.println("PASS: identity to status guard, other peer, deadline, queued data and no retry");
    }
}
