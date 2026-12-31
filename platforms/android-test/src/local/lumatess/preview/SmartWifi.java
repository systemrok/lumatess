package local.lumatess.preview;

import android.content.Context;
import android.net.*;
import android.net.wifi.WifiInfo;
import android.os.Build;
import java.io.IOException;
import java.net.Inet4Address;
import java.util.function.BooleanSupplier;
import static local.lumatess.preview.ApNetworkCheck.*;

/** Pin the sender independently of the editable SSID/BSSID. No scans or route changes. */
final class SmartWifi implements AutoCloseable {
    final ApWifiObservation observer;
    final Network network;
    final Inet4Address local;
    final int prefix;
    final String iface,ssid,radio;
    final int frequency;
    // The initiating operation may only shorten the lifetime of this pin.
    // Use elapsedRealtime milliseconds, never socket-clock nanoseconds.
    private long completionLimit=Long.MAX_VALUE;
    void limitCompletion(long until){completionLimit=Math.min(completionLimit,until);}
    long completionLimit(){return completionLimit;}
    // Posting the verified result to a different Activity never restarts the clock.
    void startReceipt(){limitCompletion(android.os.SystemClock.elapsedRealtime()+SetupCompletion.RETURN_MS);}

    static Reason reason(Exception e){
        if(e instanceof Failure)return ((Failure)e).reason;
        if(e instanceof WifiPeer.Failure)return ((WifiPeer.Failure)e).reason;
        return e instanceof SecurityException?Reason.NETWORK_ACCESS:null;
    }
    private enum Purpose { AP, SMART_ENTRY, SMART_RETURN }
    static SmartWifi open(Context context,BooleanSupplier cancelled)throws IOException {
        return open(context,cancelled,Purpose.AP);
    }
    static SmartWifi openSmart(Context context,BooleanSupplier cancelled)throws IOException {
        return open(context,cancelled,Purpose.SMART_ENTRY);
    }
    static SmartWifi reopen(Context context,BooleanSupplier cancelled,SetupLog log)throws IOException {
        return open(context,cancelled,log==SetupLog.SMART?Purpose.SMART_RETURN:Purpose.AP);
    }
    private static SmartWifi open(Context context,BooleanSupplier cancelled,Purpose purpose)throws IOException {
        ApWifiObservation obs=new ApWifiObservation(context);
        try {
            Network net=WifiPeer.select(obs.cm);
            WifiInfo info=await(()->obs.wifiInfo(net),cancelled,3000);
            return new SmartWifi(obs,net,info,purpose);
        } catch(IOException|RuntimeException e){obs.close();throw e;}
    }
    private static SmartPolicy.Observed observe(WifiInfo info)throws Failure {
        SmartPolicy.Observed seen=SmartPolicy.observe(info.getSSID(),info.getBSSID());
        if(seen==null)throw new Failure(Reason.UNSUPPORTED_IDENTITY);
        return seen;
    }
    private SmartWifi(ApWifiObservation obs,Network net,WifiInfo w,Purpose purpose)throws IOException {
        observer=obs;network=net;
        LinkProperties link=WifiPeer.link(obs.cm,net);
        LinkAddress addr=WifiPeer.source(link);
        local=(Inet4Address)addr.getAddress();prefix=addr.getPrefixLength();iface=link.getInterfaceName();
        SmartPolicy.Observed seen=observe(w);
        ssid=seen.ssid;radio=seen.radio;frequency=w.getFrequency();
        if(purpose==Purpose.SMART_ENTRY)SetupLog.SMART.observed(ssid,radio,frequency);
        if(purpose==Purpose.AP){
            // Home verification is on the LAN, not the Tittle's 2.4 GHz join.
            if(!SmartPolicy.homeReturn(ssid,radio,frequency))throw new Failure(Reason.HOME_BAND);
        }else{
            if("Tittle-AP".equals(ssid))throw new Failure(Reason.SETUP_HOTSPOT);
            if(SmartPolicy.band(frequency)==SmartPolicy.Band.UNKNOWN)throw new Failure(Reason.UNKNOWN_BAND);
            if(SmartPolicy.crossBand(frequency) && !SmartPolicy.matches(ssid,radio,ssid,radio,false))
                throw new Failure(Reason.CROSS_IDENTITY);
        }
        int first=local.getAddress()[0]&255;
        if(!local.isSiteLocalAddress() || prefix<(first==10?8:first==172?12:16) || prefix>30)
            throw new Failure(Reason.SOURCE);
        int mask=-1>>>prefix,host=java.nio.ByteBuffer.wrap(local.getAddress()).getInt()&mask;
        if(host==0 || host==mask)throw new Failure(Reason.SOURCE);
        verify();
    }
    void verify()throws IOException {
        LinkProperties link=WifiPeer.link(observer.cm,network);
        LinkAddress addr=WifiPeer.source(link);
        if(!iface.equals(link.getInterfaceName()) || !local.equals(addr.getAddress()) || prefix!=addr.getPrefixLength())
            throw new Failure(Reason.CHANGED);
        checkRadio();
    }
    @SuppressWarnings("deprecation")
    void checkRadio()throws IOException {
        WifiInfo info=observer.wifiInfo(network);
        SmartPolicy.Observed seen=observe(info);
        if(!network.equals(observer.cm.getActiveNetwork()) || frequency!=info.getFrequency() || !ssid.equals(seen.ssid) || !radio.equals(seen.radio) ||
           (Build.VERSION.SDK_INT<31 && !ApLinkProof.matchesIp(local.getAddress(),info.getIpAddress())))
            throw new Failure(Reason.CHANGED);
    }
    // An inaccessible table is not proof. Never ignore an actual conflicting row.
    void checkNeighbor(Inet4Address target,String mac,long end,CachedModes.Guard guard)throws IOException {
        String address=target.getHostAddress();
        for(boolean proc:new boolean[]{true,false}){
            guard.check();TittleStatus.remaining(end);
            String rows=OriginalIdentity.kernel(address,proc,end);
            if(rows==null)continue;
            for(String row:rows.split("\n")){
                if(!address.equals(row.trim().split("\\s+",2)[0]))continue;
                if(!mac.equals(NeighborProof.parse(rows,address,iface,proc)))throw new IOException();
                break;
            }
        }
        guard.check();TittleStatus.remaining(end);
    }
    @Override public void close(){observer.close();}
}
