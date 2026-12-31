package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.Event.*;

import android.content.Context;
import android.net.Network;
import android.os.SystemClock;
import java.io.IOException;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import org.json.*;

/** In-process rendezvous. The intent action only correlates a private Activity;
 * neither its result extras nor a restored saved state can supply a target. */
final class SetupCompletion implements AutoCloseable {
    static final int PROBE_MS=10_000;
    private static final int LAMP_MS=10_000;
    static final int RETURN_MS=20_000;
    private static String owner;
    private static SetupCompletion pending;
    static synchronized String issue(){
        pending=null;owner=UUID.randomUUID().toString();return owner;
    }
    static synchronized boolean publish(String ticket,SmartPolicy.Device device,SmartWifi pin,SetupLog log,boolean recovery){
        if(recovery && log!=SetupLog.AP)return false;
        if(owner==null || !owner.equals(ticket) || pending!=null || device==null || pin==null)return false;
        // A manual value or Android redaction is not proof of the later association.
        if(!SmartPolicy.matches(pin.ssid,pin.radio,pin.ssid,pin.radio,false)){
            log.record(HANDOFF_NETWORK_UNPROVEN);return false;
        }
        if(SystemClock.elapsedRealtime()>=pin.completionLimit()){log.record(HANDOFF_TIMEOUT);return false;}
        pending=new SetupCompletion(device,pin,log,recovery);return true;
    }
    static synchronized SetupCompletion consume(String ticket){
        if(owner==null || !owner.equals(ticket))return null;
        SetupCompletion result=pending;owner=null;pending=null;return result;
    }

    final SetupLog log;
    // Worker-local progress: copied logs contain only fixed codes, never exception text.
    private SetupLog.Event timeoutPhase=SELECT_ROUTE_TIMEOUT;
    void step(SetupLog.Event phase,SetupLog.Event timeout){
        timeoutPhase=timeout;log.record(phase);
    }
    void selectionTimeout(){
        if(timeoutPhase!=null)log.record(timeoutPhase);
        timeoutPhase=null; // A terminal silence is also caught by the outer operation handler.
    }
    CachedModes.Guard routeGuard(CachedModes.Guard route,long end){
        return ()->{
            SetupLog.Event previous=timeoutPhase;
            timeoutPhase=SELECT_ROUTE_TIMEOUT;
            route.check();TittleStatus.remaining(end);
            // A failed check deliberately retains the route phase for the caller.
            timeoutPhase=previous;
        };
    }
    final boolean recovery;
    final SmartPolicy.Device device;
    private final Network network;
    private final Inet4Address local;
    private final int prefix,frequency;
    private final String ssid,radio,iface;
    private final long deadline;
    private final SmartPolicy.Once lamp=new SmartPolicy.Once();
    private volatile SmartWifi current;
    private volatile boolean closed,armed;
    private boolean probeClaimed,lampClaimed,nativeRecoveryLamp;
    private volatile SmartPolicy.Device selected;
    volatile boolean attempted,acknowledged;
    private SetupCompletion(SmartPolicy.Device device,SmartWifi pin,SetupLog log,boolean recovery){
        deadline=Math.min(pin.completionLimit(),SystemClock.elapsedRealtime()+RETURN_MS);
        this.log=log;this.recovery=recovery;
        this.device=device;network=pin.network;local=pin.local;prefix=pin.prefix;frequency=pin.frequency;
        ssid=pin.ssid;radio=pin.radio;iface=pin.iface;
    }
    JSONObject json()throws JSONException {
        return new JSONObject().put("name",device.name).put("ipAddress",device.address)
            .put("macAddress",device.mac).put("firmwareVersionLabel",device.firmware)
            .put("port",9999).put("source","device-info");
    }
    // A setup-bound request cannot be downgraded into an ordinary probe or Lamp.
    // Compare typed fields against the native receipt, never trust the JS copy.
    synchronized void authorize(String op,Object claim,Object address)throws IOException,JSONException {
        // One bridge claim only. A silent selection read can be retried inside that claim.
        if("probe".equals(op) && !probeClaimed && !lampClaimed)probeClaimed=true;
        else if(!recovery && "light".equals(op) && !lampClaimed){
            lampClaimed=true;
            if(!device.matches(selected))throw new IOException();
        }else throw new IOException();
        if(stale() || !armed || !device.address.equals(address) || !(claim instanceof JSONObject))throw new IOException();
        JSONObject expected=json(),given=(JSONObject)claim;
        if(given.length()!=expected.length())throw new IOException();
        Iterator<String> fields=expected.keys();
        while(fields.hasNext()){
            String key=fields.next();
            if(!expected.get(key).equals(given.opt(key)))throw new IOException();
        }
        log.record(lampClaimed?LAMP_CHECK:SELECT_CHECK);
    }
    long remainingMs(){return Math.max(0,deadline-SystemClock.elapsedRealtime());}
    boolean timedOut(){return remainingMs()==0;}
    // Translate the remaining native lifetime into the socket clock once per
    // transaction. A queued worker inherits the deadline, not a fresh budget.
    private static long socketDeadline(long limit,int maxMs){
        long now=System.nanoTime();
        long budget=Math.min(maxMs,Math.max(0,limit-SystemClock.elapsedRealtime()));
        return now+TimeUnit.MILLISECONDS.toNanos(budget);
    }
    long actionDeadline(String op){
        return socketDeadline(deadline,"light".equals(op)?LAMP_MS:PROBE_MS);
    }
    synchronized boolean recoveredSelection(){
        return recovery && armed && !stale() && probeClaimed && !lampClaimed && !attempted && device.matches(selected);
    }
    // Only native verified selection can spend this claim. authorize() always
    // rejects recovery lights, including while the native check is in flight.
    synchronized boolean claimRecoveryLamp(){
        if(!recoveredSelection())return false;
        lampClaimed=true;nativeRecoveryLamp=true;return true;
    }
    boolean stale(){return closed || timedOut();}
    private Socket activeSocket;
    // Only one return step may own a live socket. Publish before binding so
    // cancellation also interrupts connect, blocking reads and a partial write.
    synchronized void track(Socket socket)throws IOException {
        if(stale() || activeSocket!=null && !activeSocket.isClosed())throw new IOException();
        activeSocket=socket;
    }
    synchronized void markLightWrite(long lampEnd)throws IOException {
        TittleStatus.remaining(lampEnd);
        if((recovery && !nativeRecoveryLamp) || stale() || attempted || !lampClaimed || activeSocket==null || activeSocket.isClosed())throw new IOException();
        attempted=true;
    }
    @Override public synchronized void close(){
        closed=true;
        if(activeSocket!=null)try{activeSocket.close();}catch(IOException ignored){}
        if(current!=null){current.close();current=null;}
    }
    // Re-open a per-network observer in the new foreground owner; no Activity,
    // location permission or prior WifiInfo is treated as a transferable lease.
    void prepare(Context context)throws IOException {
        long probeEnd=socketDeadline(deadline,PROBE_MS);
        TittleStatus.remaining(probeEnd);
        log.record(HANDOFF_NETWORK_CHECK);
        SmartWifi wifi=SmartWifi.reopen(context,this::stale,log);
        synchronized(this){
            if(stale() || current!=null){wifi.close();throw new IOException();}
            current=wifi;
        }
        if(!network.equals(wifi.network) || !local.equals(wifi.local) || prefix!=wifi.prefix || frequency!=wifi.frequency ||
           !iface.equals(wifi.iface) || !ssid.equals(wifi.ssid) || !radio.equals(wifi.radio)){
            log.record(HANDOFF_NETWORK_CHANGED);throw new IOException();
        }
        log.record(HANDOFF_NETWORK_VERIFIED);
        log.record(HANDOFF_IDENTITY_CHECK);
        SmartPolicy.Device fresh=identify(wifi,device.address,device.mac,device.name,this::stale,this,probeEnd);
        if(!device.matches(fresh) || stale()){
            if(!device.matches(fresh))log.record(HANDOFF_IDENTITY_MISMATCH);
            throw new IOException();
        }
        TittleStatus.remaining(probeEnd);
        armed=true;log.record(HANDOFF_PROVEN);
    }
    void check(Network active,Inet4Address ip)throws IOException {
        SmartWifi wifi=current;
        if(!armed || stale() || wifi==null || !device.address.equals(ip.getHostAddress()))throw new IOException();
        try{
            if(!network.equals(active))throw new IOException();
            route(wifi,ip,this::stale);
        }catch(IOException|RuntimeException failure){
            if(!stale())log.blocked(lampClaimed?LAMP_NETWORK_FAILED:SELECT_NETWORK_FAILED,SmartWifi.reason(failure));
            throw failure;
        }
    }
    private static void route(SmartWifi wifi,Inet4Address ip,BooleanSupplier cancelled)throws IOException {
        if(cancelled.getAsBoolean())throw new IOException();
        wifi.verify();
        if(NetworkInterface.getByInetAddress(ip)!=null || !wifi.local.equals(WifiPeer.require(wifi.observer.cm,wifi.network,ip)) ||
            cancelled.getAsBoolean())throw new IOException();
    }
    public static SmartPolicy.Device identify(SmartWifi wifi,String address,String mac,String name,BooleanSupplier cancelled)throws IOException {
        return identify(wifi,address,mac,name,cancelled,null,socketDeadline(wifi.completionLimit(),PROBE_MS));
    }
    private static SmartPolicy.Device identify(SmartWifi wifi,String address,String mac,String name,
                                                BooleanSupplier cancelled,SetupCompletion owner,long probeEnd)throws IOException {
        Inet4Address ip=TittleStatus.privateIP(address);
        if(!SmartEncoding.radio(mac) || wifi.radio.equalsIgnoreCase(mac))throw new IOException();
        CachedModes.Guard guard=()->route(wifi,ip,cancelled);
        long end=Math.min(probeEnd,System.nanoTime()+TimeUnit.SECONDS.toNanos(5));
        TittleStatus.remaining(end);guard.check();
        try(Socket socket=new Socket(Proxy.NO_PROXY)){
            if(owner!=null)owner.track(socket);
            wifi.network.bindSocket(socket);socket.bind(new InetSocketAddress(wifi.local,0));
            guard.check();socket.connect(new InetSocketAddress(ip,9999),TittleStatus.remaining(end));
            if(!wifi.local.equals(socket.getLocalAddress()) || !ip.equals(socket.getInetAddress()))throw new IOException();
            ModeSocket session=new ModeSocket(socket);
            TittleStatus.Reply status=TittleStatus.parse(session.exchange(TittlePackets.status(),end,guard));
            SmartPolicy.Device fresh=identity(wifi,session,ip,status,end,guard);
            if(!name.equals(fresh.name) || !mac.equals(fresh.mac)){
                if(owner!=null)owner.log.record(HANDOFF_IDENTITY_MISMATCH);
                throw new IOException();
            }
            return fresh;
        }
    }
    private static SmartPolicy.Device identity(SmartWifi wifi,ModeSocket session,Inet4Address ip,TittleStatus.Reply status,
                                               long end,CachedModes.Guard guard)throws IOException {
        return identity(wifi,session,ip,status,end,guard,null);
    }
    private static SmartPolicy.Device identity(SmartWifi wifi,ModeSocket session,Inet4Address ip,TittleStatus.Reply status,
                                               long end,CachedModes.Guard guard,SetupCompletion selection)throws IOException {
        if(!"2.5".equals(status.firmware) && !"2.10".equals(status.firmware))throw new IOException();
        byte[] name=status.name.getBytes(StandardCharsets.UTF_8);
        if(selection!=null)selection.step(SELECT_DEVICE_INFO_READ,SELECT_DEVICE_INFO_TIMEOUT);
        byte[] info=session.deviceInfo(ip,15+name.length,end,guard);
        String mac=DiscoveryScan.requestedMac(info,ip);
        TittleStatus.noteIdentityReply(ip);guard.check();TittleStatus.remaining(end);
        if(!SmartEncoding.radio(mac) || !Arrays.equals(name,Arrays.copyOfRange(info,2,2+name.length)))throw new IOException();
        if(wifi==null)throw new IOException();
        if(selection!=null)selection.step(SELECT_NEIGHBOR_CHECK,SELECT_NEIGHBOR_TIMEOUT);
        wifi.checkNeighbor(ip,mac,end,guard);
        return new SmartPolicy.Device(status.name,mac,ip.getHostAddress(),status.firmware);
    }
    String probe(ModeSocket session,Inet4Address ip,TittleStatus.Reply status,String neighbor,
                 long end,CachedModes.Guard guard)throws IOException {
        if(!probeClaimed || stale())throw new IOException();
        // Reject contrary evidence before another read can time out and mask it.
        if(!device.name.equals(status.name) || !device.firmware.equals(status.firmware) ||
           !neighbor.isEmpty() && !device.mac.equalsIgnoreCase(neighbor)){
            log.record(SELECT_IDENTITY_MISMATCH);throw new IOException();
        }
        SmartPolicy.Device fresh=identity(current,session,ip,status,end,guard,this);
        if(!device.matches(fresh)){
            log.record(SELECT_IDENTITY_MISMATCH);throw new IOException();
        }
        log.record(SELECT_IDENTITY_VERIFIED);
        selected=fresh;return fresh.mac;
    }
    byte[] light(ModeSocket session,Inet4Address ip,String expectedMac,byte[] packet,
                 CachedModes.Guard guard,ControlTarget.StatusCheck statusCheck,long lampEnd)throws IOException {
        if((recovery && !nativeRecoveryLamp) || !lampClaimed || stale())throw new IOException();
        if(!device.matches(selected) || !device.mac.equals(expectedMac) ||
           !Arrays.equals(packet,TittlePackets.light(0,255,0,32)))throw new IOException();
        log.record(LAMP_IDENTITY_CHECK);
        long end=Math.min(lampEnd,System.nanoTime()+TimeUnit.SECONDS.toNanos(5));
        TittleStatus.Reply status=TittleStatus.parse(session.exchange(TittlePackets.status(),end,guard));
        SmartPolicy.Device fresh=identity(current,session,ip,status,end,guard);
        if(!lamp.take(selected,fresh,!closed,SystemClock.elapsedRealtime(),deadline)){
            if(!device.matches(fresh))log.record(LAMP_IDENTITY_MISMATCH);
            throw new IOException();
        }
        log.record(LAMP_IDENTITY_VERIFIED);
        // Preserve ordinary same-stream status/ACK checks, with the pinned network
        // and the exact device-info reply on that very connection as extra proof.
        long controlEnd=Math.min(lampEnd,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(3500));
        byte[] ack=ControlTarget.light(session,packet,guard,latest->{
            statusCheck.accept(latest);
            SmartWifi current=this.current;
            if(current==null)throw new IOException();
            current.checkNeighbor(ip,device.mac,Math.min(end,controlEnd),guard);
        },controlEnd);
        log.record(LAMP_NETWORK_RECHECK);
        guard.check();TittleStatus.remaining(controlEnd);
        acknowledged=true;log.record(LAMP_NATIVE_ACK);return ack;
    }
}