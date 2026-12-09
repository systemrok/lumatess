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

    ApWifiObservation(Context ctx)throws Failure {
        this.ctx=ctx; cm=ctx.getSystemService(ConnectivityManager.class); access();
        modern=Build.VERSION.SDK_INT>=31 ? new Modern() : null;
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
        Modern(){super(FLAG_INCLUDE_LOCATION_INFO);}
        @Override public void onCapabilitiesChanged(Network n,NetworkCapabilities caps){
            Object t=caps.getTransportInfo();seen.info(n,t instanceof WifiInfo?(WifiInfo)t:null);
        }
        @Override public void onBlockedStatusChanged(Network n,boolean value){seen.blocked(n,value);}
        @Override public void onLost(Network n){seen.lost(n);}
    }
    static final class Radio {
        final Network net;final String bssid;final Integer legacyIp;
        Radio(Network n,String b,Integer ip){net=n;bssid=b;legacyIp=ip;}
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
                if(w)wifi.add(n);
            }
            Network active=defaultOnly?cm.getActiveNetwork():null;
            if(defaultOnly&&active==null)throw new Failure(Reason.NOT_DEFAULT);
            Network n=pick(wifi,vpn,defaultOnly?active:null);
            WifiInfo w;Integer ip=null;
            if(modern!=null)w=modern.seen.current(n);
            else {
                WifiManager wm=ctx.getApplicationContext().getSystemService(WifiManager.class);
                w=wm==null?null:wm.getConnectionInfo();if(w!=null)ip=w.getIpAddress();
            }
            if(w==null)throw new Failure(Reason.NO_INFO);
            return new Radio(n,radio(w.getSSID(),expected,w.getBSSID()),ip);
        }catch(SecurityException e){throw new Failure(Reason.NETWORK_ACCESS);}
    }
    public void close(){if(modern!=null)cm.unregisterNetworkCallback(modern);}
}
