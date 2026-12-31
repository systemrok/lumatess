package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.SMART;
import static local.lumatess.preview.SetupLog.Event.*;

import android.net.Network;
import android.os.SystemClock;
import local.lumatess.preview.SmartPolicy.Outcome;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** One explicit foreground Send. No preferences, caller-supplied endpoints or repeated setup writes. */
final class SmartProvision {
    private static final long MS=1_000_000L;
    private static final long TOTAL_MS=60_000,TX_MS=45_000;
    private static final AtomicBoolean ACTIVE=new AtomicBoolean();
    private final AtomicBoolean used=new AtomicBoolean();
    private final SmartWifi wifi;
    private final Network network;
    private volatile boolean cancelled;
    private volatile DatagramSocket sender,receiver;
    private volatile Socket peer;
    private boolean attempted,identityVerified,finishAttempted;
    private final SmartPolicy.Once once=new SmartPolicy.Once();
    private final SmartPolicy.Reports reports=new SmartPolicy.Reports();
    private final long deadline;
    private SmartPolicy.Device expected,fresh;
    private volatile SmartPolicy.Device verified;
    private boolean conflict;
    private int marker;
    private String radio;
    private Inet4Address target;
    private String mac;
    private volatile Outcome terminal;

    SmartProvision(SmartWifi wifi){
        this.wifi=wifi;network=wifi.network;
        // Both clocks start at the foreground gesture. Carry the elapsed-time
        // cutoff through publication, including time asleep or queued on the UI.
        wifi.limitCompletion(SystemClock.elapsedRealtime()+TOTAL_MS);
        deadline=System.nanoTime()+TOTAL_MS*MS;
    }
    Outcome terminal(){return terminal;}
    SmartPolicy.Device verified(){return terminal==Outcome.COMPLETE?verified:null;}
    boolean cancelledByUser(){return cancelled;}
    void cancel(){
        final boolean first;
        synchronized(this){first=!cancelled;cancelled=true;}
        DatagramSocket tx=sender,rx=receiver;
        if(tx!=null)tx.close();
        if(rx!=null)rx.close();
        Socket s=peer;
        if(s!=null)try{s.close();}catch(IOException ignored){}
        if(first && System.nanoTime()<deadline)SMART.record(SEND_CANCEL_REQUESTED);
    }
    private void live()throws IOException {
        if(cancelled || System.nanoTime()>=deadline || SystemClock.elapsedRealtime()>=wifi.completionLimit())throw new InterruptedIOException();
    }
    private void verify()throws IOException {
        live();wifi.verify();live();
    }
    Outcome send(String ssid,String bssid,String password,boolean manualCheck,Runnable finishing){
        if(!used.compareAndSet(false,true)){SMART.record(SEND_REUSED);return Outcome.NOT_SENT;}
        if(!ACTIVE.compareAndSet(false,true)){
            SMART.record(SEND_BUSY);
            terminal=Outcome.NOT_SENT;
            return terminal;
        }
        ScheduledExecutorService timer=Executors.newSingleThreadScheduledExecutor();
        try {
            SMART.record(SEND_RECHECK);
            timer.schedule(this::cancel,deadline-System.nanoTime(),TimeUnit.NANOSECONDS);
            if(deadline-System.nanoTime()<=0)throw new InterruptedIOException();
            verify();
            if(!SmartPolicy.matches(wifi.ssid,wifi.radio,ssid,bssid,manualCheck,wifi.frequency)){
                SMART.record(INPUT_NETWORK_INVALID);throw new IOException();
            }
            SMART.record(BROADCAST_BIND);
            try(DatagramSocket rx=new DatagramSocket(null);SmartEncoding code=new SmartEncoding(ssid,bssid,password,wifi.local.getAddress())){
                receiver=rx;marker=code.marker;radio=bssid;
                broadcast(code,rx,timer);
                SMART.record(REPORT_RECEIVED);
                // Stop transmitting immediately. Keep listening across both direct
                // identity reads: an ESPTouch length marker is not a session nonce.
                drainReports(2_000);
                finishing.run();
                SMART.record(VERIFY_FIRST);
                SmartPolicy.Device first=inspect(null);
                SMART.record(VERIFY_SECOND);
                inspect(first);

            }
        } catch(IOException|RuntimeException stopped){
            ApNetworkCheck.Reason reason=SmartWifi.reason(stopped);
            if(reason!=null)SMART.blocked(WIFI_BLOCKED,reason);
            else if(System.nanoTime()>=deadline || stopped instanceof SocketTimeoutException)SMART.record(SEND_TIMEOUT);
            else SMART.record(cancelled?SEND_CANCELLED:SEND_FAILED);
        }
        finally {
            if(terminal==null)terminal=finishAttempted?Outcome.UNCONFIRMED:
                conflict?Outcome.MULTIPLE:identityVerified?Outcome.VERIFIED_NOT_SENT:target!=null?Outcome.REPORTED:
                attempted?Outcome.NO_REPORT:Outcome.NOT_SENT;
            receiver=null;marker=0;radio=null;timer.shutdownNow();ACTIVE.set(false);
            switch(terminal){
                case COMPLETE:SMART.record(RECEIPT_COMPLETE);break;
                case UNCONFIRMED:SMART.record(RECEIPT_UNCONFIRMED);break;
                case MULTIPLE:SMART.record(RECEIPT_MULTIPLE);break;
                case VERIFIED_NOT_SENT:SMART.record(RECEIPT_VERIFIED_NOT_SENT);break;
                case REPORTED:SMART.record(RECEIPT_REPORTED);break;
                case NO_REPORT:SMART.record(RECEIPT_NO_REPORT);break;
                case NOT_SENT:SMART.record(RECEIPT_NOT_SENT);break;
            }
        }
        return terminal;
    }
    private void broadcast(SmartEncoding code,DatagramSocket rx,ScheduledExecutorService timer)throws IOException {
        try(MulticastSocket tx=new MulticastSocket(null)){
            sender=tx;
            verify();
            rx.setReuseAddress(false);network.bindSocket(rx);
            rx.bind(new InetSocketAddress(wifi.local,18266));
            network.bindSocket(tx);tx.bind(new InetSocketAddress(wifi.local,0));
            NetworkInterface iface=NetworkInterface.getByInetAddress(wifi.local);
            if(iface==null || !wifi.iface.equals(iface.getName()))throw new IOException();
            tx.setNetworkInterface(iface);tx.setTimeToLive(1);tx.setLoopbackMode(true);
            byte[] bytes=new byte[515];Arrays.fill(bytes,(byte)0x31);
            DatagramPacket reply=new DatagramPacket(new byte[12],12);
            SMART.record(BROADCAST_START);
            long start=System.nanoTime(),stop=Math.min(deadline,start+TX_MS*MS),until=start+2000*MS,next=start;
            timer.schedule(tx::close,stop-System.nanoTime(),TimeUnit.NANOSECONDS);
            boolean guide=true,armed=false;
            int pos=0,index=0,group=0;
            long checkAt=start;
            while(true){
                live();long now=System.nanoTime();
                if(now>=checkAt){verify();checkAt=System.nanoTime()+100*MS;}
                now=System.nanoTime();
                if(now>=next && now<stop){
                    byte n=(byte)(1+group%100);
                    int length=guide?SmartEncoding.GUIDE[pos]:code.data[index+pos];
                    InetAddress dest=InetAddress.getByAddress(new byte[]{(byte)234,n,n,n});
                    DatagramPacket packet=new DatagramPacket(bytes,length,dest,7001);
                    wifi.checkRadio();
                    live();if(System.nanoTime()>=stop)continue;
                    attempted=true;
                    tx.send(packet);
                    // Never catch up with a burst after a stall. Change phase at a group boundary.
                    next=System.nanoTime()+10*MS;
                    if(++pos==(guide?4:3)){
                        pos=0;group++;
                        if(!guide){index=(index+3)%code.data.length;if(index==0)armed=true;}
                        if(next>=until){guide=!guide;until=next+(guide?2000:4000)*MS;}
                    }
                }
                long wait=System.nanoTime()>=stop?100*MS:next-System.nanoTime();
                rx.setSoTimeout((int)Math.max(1,Math.min(100,(wait+MS-1)/MS)));
                reply.setLength(12); // Oversized or truncated frames must not look like 11-byte reports.
                try{rx.receive(reply);}catch(SocketTimeoutException timeout){continue;}
                if(candidate(reply,armed))return;
            }
        } finally {sender=null;}
    }
    private void drainReports(int waitMs)throws IOException {
        DatagramPacket reply=new DatagramPacket(new byte[12],12);
        long until=Math.min(deadline,System.nanoTime()+waitMs*MS);
        for(int i=0;i<128;i++){
            live();
            receiver.setSoTimeout((int)Math.max(1,Math.min(100,(until-System.nanoTime())/MS)));
            reply.setLength(12);
            try{receiver.receive(reply);candidate(reply,true);}
            catch(SocketTimeoutException quiet){
                if(System.nanoTime()>=until && reports.unique()){live();return;}
            }
        }
        SMART.record(REPORT_FLOOD);
        throw new IOException(); // No quiet boundary; never pick the first of a flood.
    }
    private boolean candidate(DatagramPacket p,boolean armed)throws IOException {
        byte[] bytes=p.getData();
        if(p.getLength()!=11 || (bytes[0]&255)!=marker)return false;
        Inet4Address ip=(Inet4Address)InetAddress.getByAddress(Arrays.copyOfRange(bytes,7,11));
        if(!ip.equals(p.getAddress()) || !TittleStatus.peer(wifi.local,wifi.prefix,ip))return false;
        StringBuilder id=new StringBuilder();
        for(int i=1;i<=6;i++){
            if(i>1)id.append(':');
            id.append(String.format(Locale.ROOT,"%02x",bytes[i]&255));
        }
        if(!SmartEncoding.radio(id.toString()) || radio.equalsIgnoreCase(id.toString()) ||
            wifi.radio.equalsIgnoreCase(id.toString()))return false;
        if(!reports.record(id.toString(),ip.getHostAddress(),armed)){
            conflict=target!=null;SMART.record(conflict?REPORT_CONFLICT:REPORT_EARLY);throw new IOException();
        }
        target=ip;mac=id.toString();return true;
    }
    private void checkPeer()throws IOException {
        verify();
        if(NetworkInterface.getByInetAddress(target)!=null ||
            !wifi.local.equals(WifiPeer.require(wifi.observer.cm,network,target)))throw new IOException();
        live();
    }
    private void checkNeighbor(long end)throws IOException {
        wifi.checkNeighbor(target,mac,end,this::checkPeer);
    }
    private synchronized void markFinishWrite()throws IOException {
        live();
        if(!once.take(expected,fresh,identityVerified && reports.unique() && !cancelled,
                      System.nanoTime(),deadline))throw new IOException();
        finishAttempted=true;
    }
    private static boolean transientConnect(IOException error){
        if(error instanceof SocketTimeoutException)return true;
        if(!(error.getCause() instanceof android.system.ErrnoException))return false;
        int code=((android.system.ErrnoException)error.getCause()).errno;
        return code==android.system.OsConstants.ETIMEDOUT || code==android.system.OsConstants.EHOSTUNREACH ||
               code==android.system.OsConstants.ECONNREFUSED;
    }
    private Socket connectPeer(SmartPolicy.Verification window)throws IOException {
        for(;;){
            checkPeer();
            Socket socket=new Socket(Proxy.NO_PROXY);
            boolean connected=false;
            try{
                peer=socket;
                live(); // Cancellation before publication could not close this socket.
                network.bindSocket(socket);socket.bind(new InetSocketAddress(wifi.local,0));
                live(); // Later cancellation closes the published socket, including during connect.
                int timeout=window.initial?window.connectMs(System.nanoTime()):TittleStatus.remaining(window.end);
                if(timeout<=0)throw new SocketTimeoutException();
                try{
                    socket.connect(new InetSocketAddress(target,TittleStatus.PORT),timeout);
                    connected=true;
                    return socket;
                }catch(IOException error){
                    live();
                    if(socket.isConnected() || !window.retry(System.nanoTime(),transientConnect(error)))throw error;
                }
            }finally{
                if(!connected)socket.close();
            }
            SMART.record(VERIFY_RECONNECT);
            checkPeer();drainReports(500);checkPeer();
            TittleStatus.remaining(window.end);
        }
    }
    private SmartPolicy.Device inspect(SmartPolicy.Device first)throws IOException {
        SmartPolicy.Verification window=new SmartPolicy.Verification(first==null,System.nanoTime(),deadline);
        long end=window.end;
        try(Socket socket=connectPeer(window)){
            if(!wifi.local.equals(socket.getLocalAddress()) || !target.equals(socket.getInetAddress()))throw new IOException();
            checkPeer();TittleStatus.remaining(end);
            ModeSocket wire=new ModeSocket(socket);
            TittleStatus.Reply status=TittleStatus.parse(wire.exchange(TittlePackets.status(),end,this::checkPeer));
            if(!"2.5".equals(status.firmware) && !"2.10".equals(status.firmware)){SMART.record(VERIFY_UNSUPPORTED);throw new IOException();}
            byte[] name=status.name.getBytes(StandardCharsets.UTF_8);
            byte[] info=wire.deviceInfo(target,15+name.length,end,this::checkPeer);
            if(!mac.equals(DiscoveryScan.requestedMac(info,target)) ||
                !Arrays.equals(name,Arrays.copyOfRange(info,2,2+name.length))){SMART.record(VERIFY_MISMATCH);throw new IOException();}
            TittleStatus.noteIdentityReply(target);
            checkNeighbor(end);
            identityVerified=true;
            SmartPolicy.Device current=new SmartPolicy.Device(status.name,mac,target.getHostAddress(),status.firmware);
            if(first==null)return current;
            if(!first.matches(current)){SMART.record(VERIFY_MISMATCH);throw new IOException();}
            SMART.record(FINISH_CHECK);
            expected=first;fresh=current;
            TittleStatus.awaitStatus(target,end);
            byte[] ip=wifi.local.getAddress();
            byte[] finish={0x70,3,ip[0],ip[1],ip[2],ip[3],13,10};
            byte[] reply=wire.exchangeExact(finish,info.length,end,()->{checkNeighbor(end);drainReports(1);},this::markFinishWrite);
            checkPeer();TittleStatus.remaining(end);
            if(!Arrays.equals(reply,info)){
                SMART.record(FINISH_REPLY_MISMATCH);
                if(reply.length==info.length)SMART.record(SetupLog.Event.valueOf(SmartPolicy.mismatchField(info,reply)));
                throw new IOException();
            }
            synchronized(this){live();wifi.startReceipt();terminal=Outcome.COMPLETE;}
            drainReports(1); // Late conflict never erases a matching finish receipt.
            checkPeer();live();verified=current;
            return current;
        } finally {peer=null;}
    }
}
