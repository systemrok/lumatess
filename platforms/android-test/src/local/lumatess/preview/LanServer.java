package local.lumatess.preview;

import android.net.*;
import android.util.JsonReader;
import android.util.JsonToken;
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
    private PinnedHttp.Result send(String method,String route,String body,String probeReply)throws Exception{
        if(!PinnedHttp.allowed(method,route))throw new IOException("Use HTTPS for that operation.");
        if("POST".equals(method) && ("probe".equals(route) || "light".equals(route))){
            try{
                if(body==null || body.length()>16384 || new JSONObject(body).has("setupDevice"))
                    throw new IOException("Unsupported device request.");
            }catch(JSONException invalid){throw new IOException("Invalid device request.");}
        }
        // The packaged adapter can request one fixed header on the existing probe only.
        boolean capture="1".equals(probeReply);
        if(!"".equals(probeReply)){
            if(!capture || !"POST".equals(method) || !"probe".equals(route) || body==null || body.length()>16384)
                throw new IOException("Invalid probe reply option.");
            try{
                if(!Boolean.TRUE.equals(new JSONObject(body).opt("includeCurrentMode")))throw new IOException("Invalid probe reply option.");
            }catch(JSONException malformed){throw new IOException("Invalid probe body.");}
        }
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
        return PinnedHttp.send(base,ip,(addr,port)->connection(net,addr,port),method,route,body,capture && host.replyCaptureEnabled());
    }
    @JavascriptInterface public String authority(){return base.getRawAuthority();}
    @JavascriptInterface public void request(int id,String method,String route,String body,String probeReply){
        if(closed)return;
        try{pool.execute(()->{
            try{reply(replyScript(id,route,send(method,route,body,probeReply)));}
            catch(Exception e){failed(id,e.getMessage());}
        });}catch(RejectedExecutionException e){failed(id,"Another server request is pending.");}
    }
    // Only the closed playback projection crosses into the packaged page. This
    // header is optional even on errors; malformed metadata never loses a result.
    private static JSONObject playback(String route,PinnedHttp.Result response){
        if(response.playbackHeader==null)return null;
        try(JsonReader reader=new JsonReader(new StringReader(response.playbackHeader))){
            JSONObject info=new JSONObject();
            reader.beginObject();
            while(reader.hasNext()){
                String key=reader.nextName();
                if(info.has(key))return null;
                switch(key){
                    case "id": case "version":
                        if(reader.peek()!=JsonToken.NUMBER)return null;
                        long n=Long.parseLong(reader.nextString());
                        if(key.equals("id") ? n<1 || n>0xffffffffL : n<0 || n>255)return null;
                        info.put(key,n);break;
                    case "probe":
                        if(reader.peek()!=JsonToken.BOOLEAN || !reader.nextBoolean())return null;
                        info.put(key,true);break;
                    case "kind": case "originalSlug": case "outcome":
                        if(reader.peek()!=JsonToken.STRING)return null;
                        info.put(key,reader.nextString());break;
                    default:reader.skipValue();
                }
            }
            reader.endObject();
            if(reader.peek()!=JsonToken.END_DOCUMENT || !info.has("id") || !info.has("version"))return null;
            String kind=info.getString("kind");
            boolean animation="Animation".equals(kind),probe="probe".equals(route);
            if(!animation && !"Music".equals(kind) && !"Clock".equals(kind))return null;
            if(probe!=info.has("probe") || (probe && response.status>=300))return null;
            if(!probe && !route.equals(animation?"studio/device/play":"studio/modes/start"))return null;
            if(info.has("originalSlug") && (!animation || info.getInt("version")==0 || !OriginalCatalog.hasSlug(info.getString("originalSlug")))){
                if(!probe)return null;
                info.remove("originalSlug");
            }
            String outcome=info.optString("outcome");
            if(probe || response.status>=300 || !("uploaded".equals(outcome) || (animation?"selected-cached":"mode-ack").equals(outcome)))
                info.remove("outcome");
            return info;
        }catch(IOException|JSONException|RuntimeException invalid){return null;}
    }
    static String replyScript(int id,String route,PinnedHttp.Result r)throws JSONException{
        return callback(id,r.status,new JSONObject(r.body),playback(route,r));
    }
    private static String callback(int id,int status,JSONObject result,JSONObject playback){
        return "window.lumatessLanReply("+id+","+status+",JSON.parse("+JSONObject.quote(result.toString())+"),"+playback+")";
    }
    private void failed(int id,String why){try{reply(callback(id,502,new JSONObject().put("ok",false).put("error",why==null?"Lumatess server request not confirmed.":why),null));}catch(JSONException ignored){}}
    private void reply(String script){host.runOnUiThread(()->{if(!closed)view.evaluateJavascript(script,null);});}
}