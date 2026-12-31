package local.lumatess.preview;

import android.app.Activity;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.RouteInfo;
import android.os.Build;
import android.os.SystemClock;
import android.system.ErrnoException;
import android.system.Os;
import android.system.StructPollfd;

import static android.system.OsConstants.*;
import java.io.FileDescriptor;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.function.BooleanSupplier;

/** Explicit worker-thread operation. Inventory alone opts into bounded status enrichment. */
public final class WifiDiscovery {
    private WifiDiscovery() {}
    private static final int BROADCAST_PORT=10000, UDP_CALLBACK_PORT=12345, TCP_CALLBACK_PORT=9999;
    // Android NDK <sys/socket.h>: SOCK_NONBLOCK = O_NONBLOCK, MSG_DONTWAIT = 0x40.
    // OsConstants.SOCK_NONBLOCK is only public since API 29; MSG_DONTWAIT isn't in the SDK.
    private static final int MSG_DONTWAIT=0x40;

    public static List<String> discover(Activity activity, BooleanSupplier cancelled) throws IOException {
        return discover(activity,cancelled,null,new java.util.HashMap<>());
    }
    static String[] activeInterface(Activity activity) throws IOException {
        ConnectivityManager cm=activity.getSystemService(ConnectivityManager.class);
        LinkProperties link=WifiPeer.link(cm,WifiPeer.select(cm));LinkAddress local=WifiPeer.source(link);
        DiscoveryScan.broadcastAddress(local.getAddress(),local.getPrefixLength());
        return new String[]{link.getInterfaceName(), local.getAddress().getHostAddress()};
    }
    static List<String> discover(Activity activity, BooleanSupplier cancelled,String expectedLocal,java.util.Map<String,String[]> details) throws IOException {
        return discover(activity,cancelled,expectedLocal,details,null);
    }
    static List<String> discover(Activity activity,BooleanSupplier cancelled,String expectedLocal,java.util.Map<String,String[]> details,java.util.Map<String,TittleStatus.Reply> versions)throws IOException {
        return discover(activity,cancelled,expectedLocal,details,versions,null);
    }
    // Continue authorizes one complete, pinned AP home scan without an address
    // report. A Finish ACK changes the receipt, not the discovery policy.
    static List<String> discoverForRecovery(Activity activity,BooleanSupplier cancelled,SmartWifi home,
                                            ApHomeMatch rows)throws IOException {
        return discover(activity,cancelled,home.local.getHostAddress(),rows,null,home);
    }
    private static List<String> discover(Activity activity,BooleanSupplier cancelled,String expectedLocal,
                                 java.util.Map<String,String[]> details,java.util.Map<String,TittleStatus.Reply> versions,
                                 SmartWifi home)throws IOException {
        return discover(activity,cancelled,expectedLocal,details,versions,home,null);
    }
    static List<String> discover(Activity activity,BooleanSupplier cancelled,String expectedLocal,
                                 java.util.Map<String,String[]> details,java.util.Map<String,TittleStatus.Reply> versions,
                                 SmartWifi home,DiscoveryScan.Observer observer)throws IOException {
        boolean requireComplete=home!=null;
        if(requireComplete && versions!=null)throw new IOException("Unexpected inventory request.");
        DiscoveryScan.checkCancelled(cancelled);
        long deadline=SystemClock.elapsedRealtime()+DiscoveryScan.BUDGET_MS;
        try {
            ConnectivityManager cm=activity.getSystemService(ConnectivityManager.class);
            Network network=WifiPeer.select(cm);
            LinkProperties link=WifiPeer.link(cm,network);
            Endpoints io=new Endpoints(cm,network,link,WifiPeer.source(link));
            if(versions!=null)io.observer=observer;
            // Check the actual sending link against the verified home snapshot.
            if(home!=null && (!home.network.equals(network) || !home.iface.equals(io.iface) ||
               home.prefix!=io.prefix))throw new IOException("Home Wi-Fi changed.");
            // run owns and closes the transport, including after a partial open inside prepare().
            if(expectedLocal!=null && !expectedLocal.equals(io.local.getHostAddress()))throw new IOException("Wi-Fi interface changed.");
            if(versions!=null)return DiscoveryScan.inventory(io,io.local,io.prefix,cancelled,SystemClock::elapsedRealtime,deadline,details,versions,
                (ip,ms)->TittleLink.exchange(cm,network,ip,TittlePackets.status(),29,System.nanoTime()+java.util.concurrent.TimeUnit.MILLISECONDS.toNanos(ms),
                    ()->{DiscoveryScan.checkCancelled(cancelled);io.verify();WifiPeer.require(cm,network,ip);}));
            List<String> found=DiscoveryScan.run(io,io.local,io.prefix,cancelled,SystemClock::elapsedRealtime,deadline,details,requireComplete);
            if(requireComplete && details.isEmpty() && details instanceof ApHomeMatch && !((ApHomeMatch)details).conflicted()){
                SetupLog.AP.record(io.hadCallbacks?SetupLog.Event.HOME_INVALID_REPLIES:SetupLog.Event.HOME_NO_RESPONSES);
            }
            return found;
        } catch (SecurityException denied) { throw new IOException("Wi-Fi discovery access was denied.",denied); }
    }
    private static final class Endpoints extends DiscoveryScan.Transport {
        final ConnectivityManager cm;
        final Network network;
        final String iface;
        final InetAddress local, broadcast;
        final int prefix;
        LinkProperties link;
        FileDescriptor udp, tcp;
        boolean hadCallbacks;
        Endpoints(ConnectivityManager cm,Network network,LinkProperties link,LinkAddress addr) throws IOException {
            this.cm=cm; this.network=network; this.link=link; iface=link.getInterfaceName();
            local=addr.getAddress(); prefix=addr.getPrefixLength(); broadcast=DiscoveryScan.broadcastAddress(local,prefix);
        }
        @Override void summary(int sends,int callbacks,int rejected,boolean capped) {
            hadCallbacks=callbacks>0;
            SetupLog.AP.scan(sends,callbacks,rejected);
            if(capped)SetupLog.AP.record(SetupLog.Event.HOME_SCAN_LIMIT);
        }
        @Override void verify() throws IOException {
            link=WifiPeer.link(cm,network);
            LinkAddress addr=WifiPeer.source(link);
            if (!local.equals(addr.getAddress()) || prefix!=addr.getPrefixLength() || !iface.equals(link.getInterfaceName()))
                throw new IOException("Wi-Fi link changed during discovery.");
            if (!direct(broadcast)) throw new IOException("No direct Wi-Fi route to the subnet broadcast address.");
        }
        @Override boolean direct(InetAddress addr) {
            TittleStatus.RouteChoice choice=new TittleStatus.RouteChoice();
            for (RouteInfo r:link.getRoutes()) if (r.matches(addr)) {
                InetAddress via=r.getGateway();
                boolean direct=(via==null || via.isAnyLocalAddress()) && iface.equals(r.getInterface());
                if (Build.VERSION.SDK_INT>=33) direct &= r.getType()==RouteInfo.RTN_UNICAST;
                choice.add(r.getDestination().getPrefixLength(),direct);
            }
            return choice.onLink();
        }
        private void bind(FileDescriptor fd,int port) throws IOException, ErrnoException {
            network.bindSocket(fd); // pin even the TCP listening FD; never bind a wildcard ServerSocket
            Os.bind(fd,local,port);

        }
        @Override void prepare() throws IOException {
            try {
                tcp=Os.socket(AF_INET,SOCK_STREAM | O_NONBLOCK,0); bind(tcp,TCP_CALLBACK_PORT); Os.listen(tcp,4);
                udp=Os.socket(AF_INET,SOCK_DGRAM | O_NONBLOCK,0); bind(udp,UDP_CALLBACK_PORT);
                Os.setsockoptInt(udp,SOL_SOCKET,SO_BROADCAST,1);

            } catch (ErrnoException e) { throw new IOException("Could not open Wi-Fi discovery callback ports.",e); }
        }
        @Override void broadcast(byte[] packet) throws IOException {
            // Replies directed to the request's source port also reach the 12345 listener.
            try {
                if (Os.sendto(udp,packet,0,packet.length,MSG_DONTROUTE,broadcast,BROADCAST_PORT)!=packet.length)
                    throw new IOException("Incomplete discovery broadcast.");
            } catch (ErrnoException e) { throw new IOException("Could not send Wi-Fi discovery request.",e); }
        }
        @Override DiscoveryScan.Callback next(int timeout) throws IOException {
            try {
                StructPollfd u=pollIn(udp), t=pollIn(tcp);
                if (Os.poll(new StructPollfd[]{u,t},timeout)==0) return null;
                if (((u.revents|t.revents) & (POLLERR|POLLNVAL|POLLHUP))!=0) throw new IOException("Wi-Fi discovery listener closed.");
                InetSocketAddress peer=new InetSocketAddress(0); // Os fills in the numeric source address
                if ((u.revents & POLLIN)!=0) {
                    byte[] frame=new byte[DiscoveryScan.MAX_FRAME+1];
                    int n=Os.recvfrom(udp,frame,0,frame.length,0,peer);
                    return new DiscoveryScan.Callback(peer.getAddress()) {
                        @Override boolean datagram(){return true;}
                        @Override int read(byte[] b,int at,int wait) {
                            if (at!=0 || n<=0) return -1;
                            System.arraycopy(frame,0,b,0,n); return n;
                        }
                        @Override public void close() {} // shared UDP descriptor is owned by Endpoints
                    };
                }
                if ((t.revents & POLLIN)!=0) {
                    FileDescriptor fd=Os.accept(tcp,peer);
                    return new TcpCallback(fd,peer.getAddress());
                }
                return null;
            } catch (ErrnoException e) {
                if (e.errno==EAGAIN || e.errno==EINTR || e.errno==ECONNABORTED) return null;
                throw new IOException("Wi-Fi callback listener failed.",e);
            }
        }
        @Override public void close() throws IOException { try { closeFd(udp); } finally { closeFd(tcp); } }
    }
    private static StructPollfd pollIn(FileDescriptor fd) {
        StructPollfd p=new StructPollfd(); p.fd=fd; p.events=(short)POLLIN; return p;
    }
    private static void closeFd(FileDescriptor fd) throws IOException {
        if (fd==null) return;
        try { Os.close(fd); } catch (ErrnoException e) { throw new IOException("Discovery socket close failed.",e); }
    }
    private static final class TcpCallback extends DiscoveryScan.Callback {
        final FileDescriptor fd;
        TcpCallback(FileDescriptor fd,InetAddress peer) { super(peer); this.fd=fd; }
        @Override int read(byte[] b,int at,int wait) throws IOException {
            try {
                if (Os.poll(new StructPollfd[]{pollIn(fd)},wait)==0) return 0;
                // An accepted socket does not inherit O_NONBLOCK; never block after a stale readiness edge.
                int n=Os.recvfrom(fd,b,at,b.length-at,MSG_DONTWAIT,null);
                return n==0 ? -1 : n;
            } catch (ErrnoException e) {
                if (e.errno==EAGAIN || e.errno==EINTR) return 0;
                throw new IOException("Discovery TCP callback failed.",e);
            }
        }
        @Override public void close() throws IOException { closeFd(fd); }
    }
}