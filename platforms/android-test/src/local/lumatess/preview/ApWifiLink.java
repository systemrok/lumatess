package local.lumatess.preview;

import android.content.Context;
import android.net.*;
import android.os.Build;
import java.io.IOException;
import java.net.*;
import java.util.function.BooleanSupplier;
import static local.lumatess.preview.ApNetworkCheck.*;

/** The form and each write get independent observations of the same pinned link. */
final class ApWifiLink implements ApProvision.Link {
    private final Context ctx;
    private final BooleanSupplier cancelled;
    final Network network;
    final String iface,ssid,radio;
    final Inet4Address local,target;
    final int prefix;
    private static Failure unavailable(){return new Failure(Reason.CHANGED);}
    static ApWifiLink check(Context ctx,BooleanSupplier cancelled)throws Failure {
        return check(ctx,cancelled,true);
    }
    private static ApWifiLink check(Context ctx,BooleanSupplier cancelled,boolean initial)throws Failure {
        try(ApWifiObservation obs=new ApWifiObservation(ctx)){
            return await(()->new ApWifiLink(obs,cancelled),cancelled,3000,initial);
        }catch(SecurityException e){throw new Failure(Reason.NETWORK_ACCESS);}
        catch(RuntimeException e){throw new Failure(Reason.UNAVAILABLE);}
    }
    @SuppressWarnings("deprecation")
    private ApWifiLink(ApWifiObservation obs,BooleanSupplier cancelled)throws Failure {
        this.cancelled=cancelled;ctx=obs.ctx;
        ApWifiObservation.Radio r=obs.current("Tittle-AP",false);network=r.net;ssid=r.ssid;radio=r.bssid;
        try{target=TittleStatus.privateIP("192.168.1.1");}catch(IOException e){throw new AssertionError(e);}
        LinkProperties lp=obs.cm.getLinkProperties(network);
        if(lp==null||lp.getInterfaceName()==null||lp.getInterfaceName().isEmpty())throw new Failure(Reason.PENDING);
        iface=lp.getInterfaceName();LinkAddress source=null;
        for(LinkAddress a:lp.getLinkAddresses())if(a.getAddress() instanceof Inet4Address){
            if(source!=null)throw new Failure(Reason.MULTIPLE_SOURCE);source=a;
        }
        if(source==null)throw new Failure(Reason.SOURCE);
        local=(Inet4Address)source.getAddress();prefix=source.getPrefixLength();
        if(!TittleStatus.peer(local,prefix,target)||!ApLinkProof.subnet(local.getAddress(),prefix))throw new Failure(Reason.SUBNET);
        if(r.legacyIp!=null&&!ApLinkProof.matchesIp(local.getAddress(),r.legacyIp))throw new Failure(Reason.SOURCE_MISMATCH);
        ApLinkProof.Routes routes=new ApLinkProof.Routes(iface,target);
        for(RouteInfo route:lp.getRoutes())if(route.getDestination().getAddress() instanceof Inet4Address){
            routes.add(route.getDestination().getPrefixLength(),route.matches(target),Build.VERSION.SDK_INT<33||route.getType()==RouteInfo.RTN_UNICAST,
                       route.getInterface(),route.getGateway());
        }
        Reason routeIssue=routes.problem();if(routeIssue!=null)throw new Failure(routeIssue);
        for(Network other:obs.cm.getAllNetworks()){if(other.equals(network))continue;LinkProperties ol=obs.cm.getLinkProperties(other);
            if(ol==null)throw new Failure(Reason.PENDING);
            if(ol.getLinkAddresses().stream().anyMatch(a->local.equals(a.getAddress())))throw new Failure(Reason.SOURCE_CONFLICT);}
    }
    public byte[] source(){return local.getAddress();}
    private void same(ApWifiLink now)throws Failure {
        if(!network.equals(now.network)||!iface.equals(now.iface)||!local.equals(now.local)||prefix!=now.prefix||!radio.equals(now.radio))throw unavailable();
    }
    private volatile java.util.function.IntSupplier remaining=()->Integer.MAX_VALUE;
    public void limit(java.util.function.IntSupplier remaining){this.remaining=remaining;}
    private boolean stopped(){return cancelled.getAsBoolean() || remaining.getAsInt()<=0;}
    public void verify()throws IOException {same(check(ctx,this::stopped,false));}
    // Keep a single passive callback while waiting. It never requests or selects a network.
    public ApProvision.Monitor monitor()throws IOException {
        ApWifiObservation obs=new ApWifiObservation(ctx,network);
        return new ApProvision.Monitor(){
            public void check()throws Failure {
                same(await(()->new ApWifiLink(obs,cancelled),ApWifiLink.this::stopped,1000,false));
            }
            public void close(){obs.close();}
        };
    }
    public String radio(){return radio;}
    public Socket connect()throws IOException {
        verify();Socket s=new Socket(java.net.Proxy.NO_PROXY);
        try{
            network.bindSocket(s);s.bind(new InetSocketAddress(local,0));
            int ms=Math.min(2500,remaining.getAsInt());
            if(ms<=0 || cancelled.getAsBoolean())throw new SocketTimeoutException();
            s.connect(new InetSocketAddress(target,9999),ms);
            if(stopped() || !fromAP(s))throw unavailable();
            return s;
        }
        catch(IOException|RuntimeException e){s.close();throw e;}
    }
    public ApProvision.Reports listen()throws IOException {verify();return new ApReportListener(network,local,target);}
    public boolean fromAP(Socket s){return local.equals(s.getLocalAddress())&&target.equals(s.getInetAddress());}
}