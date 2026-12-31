package local.lumatess.preview;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.*;
import android.net.wifi.*;
import android.os.Build;
import java.util.*;
import static local.lumatess.preview.ApNetworkCheck.*;

/** Passive, foreground-only observer. Never joins a network or changes the process route. */
final class ApWifiObservation implements AutoCloseable {
    final Context ctx;
    final ConnectivityManager cm;
    private final Modern modern;

    ApWifiObservation(Context ctx)throws Failure {this(ctx,null);}
    ApWifiObservation(Context ctx,Network watched)throws Failure {
        this.ctx=ctx; cm=ctx.getSystemService(ConnectivityManager.class); access();
        modern=Build.VERSION.SDK_INT>=31 ? new Modern(watched) : null;
        if(modern!=null){
            NetworkRequest request=new NetworkRequest.Builder().clearCapabilities()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build();
            try{cm.registerNetworkCallback(request,modern);}catch(SecurityException e){throw new Failure(Reason.NETWORK_ACCESS);}
            catch(RuntimeException e){throw new Failure(Reason.UNAVAILABLE);}
        }
    }
    private void access()throws Failure {
        if(ctx.checkSelfPermission(Manifest.permission.INTERNET)!=PackageManager.PERMISSION_GRANTED)throw new Failure(Reason.NETWORK_ACCESS);
        if(ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED)throw new Failure(Reason.LOCATION_ACCESS);
        LocationManager loc=ctx.getSystemService(LocationManager.class);
        if(loc==null||cm==null)throw new Failure(Reason.UNAVAILABLE);
        if(!loc.isLocationEnabled())throw new Failure(Reason.LOCATION_OFF);
    }
    private static final class Modern extends ConnectivityManager.NetworkCallback {
        final Observations<Network,WifiInfo> seen=new Observations<>();
        private Network watched;
        Modern(Network watched){super(FLAG_INCLUDE_LOCATION_INFO);this.watched=watched;}
        synchronized void stopWatching(){watched=null;}
        @Override public void onCapabilitiesChanged(Network n,NetworkCapabilities caps){
            Object t=caps.getTransportInfo();seen.info(n,t instanceof WifiInfo?(WifiInfo)t:null);
        }
        @Override public void onBlockedStatusChanged(Network n,boolean value){seen.blocked(n,value);}
        @Override public synchronized void onLost(Network n){
            seen.lost(n);
            // Observation only, not attribution of the disconnect to Android.
            if(n.equals(watched)){
                watched=null;
                SetupLog.AP.record(SetupLog.Event.AP_NETWORK_LOST);
            }
        }
    }
    static final class Radio {
        final Network net;final String ssid,bssid;final Integer legacyIp;
        Radio(Network n,String observed,String b,Integer ip){net=n;ssid=observed.substring(1,observed.length()-1);bssid=b;legacyIp=ip;}
    }
    @SuppressWarnings("deprecation")
    WifiInfo wifiInfo(Network n)throws Failure {
        access();
        if(modern!=null)return modern.seen.current(n);
        WifiManager wm=ctx.getApplicationContext().getSystemService(WifiManager.class);
        WifiInfo info=wm==null?null:wm.getConnectionInfo();
        if(info==null)throw new Failure(Reason.NO_INFO);
        return info;
    }
    // Enumerate visible handles for ambiguity/VPN checks only. Synchronous capabilities
    // do not supply the modern SSID; only the flagged callback for the chosen handle does.
    @SuppressWarnings("deprecation")
    Radio current(String expected,boolean defaultOnly)throws Failure {
        try{
            access();List<Network> wifi=new ArrayList<>();boolean vpn=false;
            for(Network n:cm.getAllNetworks()){
                NetworkCapabilities c=cm.getNetworkCapabilities(n);if(c==null)throw new Failure(Reason.PENDING);
                boolean w=c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                vpn|=c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)||w&&(!c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)||c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR));
                // Ignore only the same positively idle, addressless Wi-Fi Direct
                // placeholder as the control path. Mixed/VPN transports still veto.
                if(w && !n.equals(cm.getActiveNetwork()) && WifiPeer.idleP2p(cm,n,c))continue;
                if(w)wifi.add(n);
            }
            Network active=defaultOnly?cm.getActiveNetwork():null;
            if(defaultOnly&&active==null)throw new Failure(Reason.NOT_DEFAULT);
            Network n=pick(wifi,vpn,defaultOnly?active:null);
            WifiInfo w=wifiInfo(n);
            Integer ip=modern==null?w.getIpAddress():null;
            // Before API 31 WifiInfo is global. Check it against the selected home
            // network on every observation; the non-default AP has its own proof.
            if(defaultOnly && ip!=null){
                byte[] source;
                try{source=WifiPeer.source(WifiPeer.link(cm,n)).getAddress().getAddress();}
                catch(java.io.IOException e){throw new Failure(Reason.SOURCE);}
                if(!ApLinkProof.matchesIp(source,ip))throw new Failure(Reason.SOURCE_MISMATCH);
            }
            String observed=w.getSSID();
            return new Radio(n,observed,radio(observed,expected,w.getBSSID()),ip);
        }catch(SecurityException e){throw new Failure(Reason.NETWORK_ACCESS);}
    }
    public void close(){if(modern!=null){modern.stopWatching();cm.unregisterNetworkCallback(modern);}}
}