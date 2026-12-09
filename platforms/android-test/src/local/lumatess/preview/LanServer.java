package local.lumatess.preview;

import android.net.*;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.*;
import java.net.*;
import java.util.concurrent.*;
import org.json.*;

/** HTTP-only bridge in a packaged page. No device access, arbitrary URLs, request
 * headers, model APIs, provisioning or redirect support. All other HTTP loads blocked. */
public final class LanServer {
    private final StudioActivity host;private final WebView view;private final URI base;
    private final ThreadPoolExecutor pool=new ThreadPoolExecutor(0,4,1,TimeUnit.SECONDS,new SynchronousQueue<Runnable>());
    private Network bound;private Inet4Address pinned;private volatile boolean closed;
    LanServer(StudioActivity host, WebView view,String base){this.host=host;this.view=view;this.base=URI.create(base);}
    synchronized void close(){closed=true;pool.shutdownNow();}
    private Socket connection(Network net,Inet4Address address,int port)throws IOException{
        synchronized(this){if(closed || !net.equals(bound) || !address.equals(pinned) || !net.equals(host.getSystemService(ConnectivityManager.class).getActiveNetwork()))throw new IOException("Wi-Fi changed. Reconnect to the server.");}
        Socket s=new Socket(java.net.Proxy.NO_PROXY);try{net.bindSocket(s);s.connect(new InetSocketAddress(address,port),3500);if(closed || !net.equals(host.getSystemService(ConnectivityManager.class).getActiveNetwork()))throw new IOException("Wi-Fi changed. Reconnect to the server.");return s;}catch(IOException|RuntimeException e){s.close();throw e;}
    }
    private PinnedHttp.Result send(String method,String route,String body)throws Exception{
        if(!PinnedHttp.allowed(method,route))throw new IOException("Use HTTPS for that operation.");
        ConnectivityManager cm=host.getSystemService(ConnectivityManager.class);Network net=cm==null?null:cm.getActiveNetwork();
        NetworkCapabilities caps=net==null?null:cm.getNetworkCapabilities(net);
        if(caps==null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN))throw new IOException("Private HTTP requires Wi-Fi without a VPN.");
        Inet4Address ip=ServerBase.pin(ServerBase.homeName(base.getHost())?net.getAllByName(base.getHost()):new InetAddress[]{TittleStatus.privateIP(base.getHost())});
        // Accept a direct Wi-Fi peer or an explicitly routed RFC1918 server through
        // a private LAN gateway. Never fall back to the default network or proxy.
        LinkProperties link=cm.getLinkProperties(net);if(link==null || link.getInterfaceName()==null)throw new IOException("No Wi-Fi route.");
        TittleStatus.RouteChoice choice=new TittleStatus.RouteChoice();boolean privateSource=false;
        for(LinkAddress src:link.getLinkAddresses())if(src.getAddress() instanceof Inet4Address && src.getAddress().isSiteLocalAddress())privateSource=true;
        for(RouteInfo r:link.getRoutes())if(r.matches(ip)){
            InetAddress gateway=r.getGateway();boolean permitted=link.getInterfaceName().equals(r.getInterface()) && (gateway==null || gateway.isAnyLocalAddress() || (gateway instanceof Inet4Address && gateway.isSiteLocalAddress()));
            if(android.os.Build.VERSION.SDK_INT>=33)permitted &= r.getType()==RouteInfo.RTN_UNICAST;
            choice.add(r.getDestination().getPrefixLength()+1,permitted);
        }
        if(!privateSource || !choice.onLink())throw new IOException("No private Wi-Fi route to the server.");
        synchronized(this){if(closed || !net.equals(cm.getActiveNetwork()) || (bound!=null && (!net.equals(bound)||!ip.equals(pinned))))throw new IOException("Server address or Wi-Fi changed. Confirm the server again.");bound=net;pinned=ip;}
        return PinnedHttp.send(base,ip,(addr,port)->connection(net,addr,port),method,route,body);
    }
    @JavascriptInterface public String authority(){return base.getRawAuthority();}
    @JavascriptInterface public void request(int id,String method,String route,String body){
        if(closed)return;
        try{pool.execute(()->{try{PinnedHttp.Result r=send(method,route,body);reply(id,r.status,new JSONObject(r.body));}catch(Exception e){failed(id,e.getMessage());}});}catch(RejectedExecutionException e){failed(id,"Another server request is pending.");}
    }
    private void failed(int id,String why){try{reply(id,502,new JSONObject().put("ok",false).put("error",why==null?"Lumatess server request not confirmed.":why));}catch(JSONException ignored){}}
    private void reply(int id,int status,JSONObject result){host.runOnUiThread(()->{if(!closed)view.evaluateJavascript("window.lumatessLanReply("+id+","+status+",JSON.parse("+JSONObject.quote(result.toString())+"))",null);});}
}
