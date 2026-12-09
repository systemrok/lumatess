package local.lumatess.preview;

import android.net.*;
import android.os.SystemClock;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.*;

/** Fixed operations, no URL/file/packet input. Created only for the offline WebView. */
public final class LocalStudio {
    private final StudioActivity host;private final WebView view;
    private final CachedModes modes;
    private final WeatherData weather;
    private final AtomicBoolean busy=new AtomicBoolean();
    // Directory searches must still work while a vendor preview is waiting. Only reads can queue.
    private final ThreadPoolExecutor weatherReads=new ThreadPoolExecutor(2,2,0,TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(4),r->new Thread(r,"studio-weather-read"));
    private static final class WeatherAction {
        final int id;volatile boolean cancelled;
        WeatherAction(int id){this.id=id;}
    }
    private volatile WeatherAction activeWeather;
    private volatile CommandReceipt activeOriginal;
    private void cancelOriginal(int id){
        CommandReceipt request=activeOriginal;if(request!=null && request.id==id)request.cancelled=true;
    }
    @JavascriptInterface public void cancelWeather(int id){
        WeatherAction action=activeWeather;if(action!=null && action.id==id)action.cancelled=true;
    }
    private volatile boolean closed; private volatile int discoveryEpoch;
    private Inet4Address selected;private TittleStatus.Reply selectedStatus;private Network network;
    private String controlToken,selectedMac;private long controlGeneration,expires;
    LocalStudio(StudioActivity host,WebView view){this.host=host;this.view=view;this.modes=new CachedModes(host::asset);this.weather=new WeatherData(host.getAssets()::open);}
    void close(){closed=true;discoveryEpoch++;modes.beginProbe();weatherReads.shutdownNow();}
    // Offline bridge can open the native screen, never submit a credential or finish request.
    @JavascriptInterface public void openApSetup(){host.runOnUiThread(()->host.openApSetup(this));}
    @JavascriptInterface public String modeCatalog(){return new JSONArray(modes.verifiedSlugs()).toString();}
    @JavascriptInterface public void forget(String ip){modes.forget(ip);}
    @JavascriptInterface public void leaveSettings(){discoveryEpoch++;}
    @JavascriptInterface public String serverBase(){return host.getSharedPreferences("studio-connection",0).getString("base","");}
    @JavascriptInterface public void connect(String value){if(!closed && !busy.get())host.confirmServer(this,value);}
    @JavascriptInterface public String legacy(){
        SavedDevices old=new SavedDevices(host.getSharedPreferences("saved-devices-v1",0).getAll());
        try{return new JSONObject().put("names",new JSONObject(old.names())).put("preferred",old.preferred()).toString();}catch(JSONException e){throw new IllegalStateException(e);}
    }
    private static JSONObject error(String message){try{return new JSONObject().put("ok",false).put("error",message==null?"Operation not confirmed.":message);}catch(JSONException e){throw new AssertionError(e);}}
    // Per request, including early selection/binding failures. A status write never advances this receipt.
    private static final class CommandReceipt implements java.util.function.Consumer<String> {
        private final String key;private final boolean weatherStart;
        private String phase="not-sent";private int id;private volatile boolean cancelled;
        CommandReceipt(String op){weatherStart="studio/weather/start".equals(op);key="studio/device/play".equals(op)?"factoryOutcome":("light".equals(op)||"off".equals(op))?"lightOutcome":null;}
        public void accept(String next){phase=next;}
        JSONObject failure(String message){
            JSONObject result=error(message);
            try{if(key!=null)result.put(key,phase);if(weatherStart)result.put("weatherAckVerified",false);return result;}
            catch(JSONException impossible){throw new AssertionError(impossible);}
        }
    }
    private static JSONObject coded(JSONObject result,String code,int status){
        try{return result.put("code",code).put("status",status);}catch(JSONException impossible){throw new AssertionError(impossible);}
    }
    private void reply(int id,JSONObject result){host.runOnUiThread(()->{if(!closed)view.evaluateJavascript("window.androidReply("+id+",JSON.parse("+JSONObject.quote(result.toString())+"))",null);});}
    @JavascriptInterface public void request(int id,String op,String raw){
        if(closed)return;
        if("cancel-original".equals(op)){if("{}".equals(raw))cancelOriginal(id);return;} // No I/O, queue or callback.
        final CommandReceipt receipt=new CommandReceipt(op);
        final long attempt="probe".equals(op)?modes.beginProbe():0;
        final boolean readOnly="studio/weather/cities".equals(op) || "studio/weather/current".equals(op);
        if(raw==null || raw.length()>2048 || (!readOnly && !busy.compareAndSet(false,true))){reply(id,receipt.failure("Operation refused or another operation is pending. Nothing sent."));return;}
        final int epoch=discoveryEpoch;
        final WeatherAction action=receipt.weatherStart?new WeatherAction(id):null;
        if(!readOnly)activeWeather=action;
        if("studio/device/play".equals(op)){receipt.id=id;activeOriginal=receipt;}
        Runnable work=()->{
            JSONObject result;
            try{result=handle(op,new JSONObject(raw),epoch,attempt,receipt,action);}
            catch(OriginalPlayer.Failure e){result=coded(receipt.failure(e.getMessage()),e.code,e.status);}
            catch(WeatherData.Failure e){result=coded(receipt.failure(e.getMessage()),e.code,e.status);}
            catch(CachedModes.Failure e){
                result=receipt.failure(e.getMessage());
                try{
                    result.put("code",e.code);
                    if(action==null)result.put("modeAckVerified",false);
                }catch(JSONException impossible){throw new IllegalStateException(impossible);}
            }catch(Exception e){result=receipt.failure(e.getMessage());}
            finally{if(activeOriginal==receipt)activeOriginal=null;if(!readOnly){activeWeather=null;busy.set(false);}}
            reply(id,result);
        };
        if(readOnly){
            try{weatherReads.execute(work);}
            catch(RejectedExecutionException full){reply(id,receipt.failure("Weather lookup busy. Try again."));}
        }else new Thread(work,"studio-local").start();
    }
    private static void keys(JSONObject b,String... names)throws IOException {
        Set<String> allowed=new HashSet<>(Arrays.asList(names));Iterator<String> i=b.keys();while(i.hasNext())if(!allowed.contains(i.next()))throw new IOException("Unexpected operation field.");
    }
    private static boolean takeCacheOnly(JSONObject b)throws IOException{
        if(!b.has("cacheOnly"))return false;
        if(!Boolean.TRUE.equals(b.remove("cacheOnly")))throw new IOException("Invalid cache-only option.");
        return true;
    }
    private static int number(JSONObject b,String key,int max)throws Exception{
        Object v=b.get(key);if(!(v instanceof Integer) || (Integer)v<0 || (Integer)v>max)throw new IOException("Invalid "+key+".");return (Integer)v;
    }
    private static long weatherInteger(JSONObject b,String key,long min,long max)throws Exception{
        Object value=b.get(key);
        if(value instanceof Number){
            Number n=(Number)value;long v=n.longValue();
            if(v>=min && v<=max && n.doubleValue()==(double)v)return v;
        }
        throw new IOException("Invalid Weather "+key+".");
    }
    private static String weatherString(JSONObject b,String key)throws Exception{
        Object v=b.get(key);if(v instanceof String)return (String)v;
        throw new IOException("Invalid Weather "+key+".");
    }
    private static long deadline(int ms){return System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(ms);}
    private static String hex(byte[] bytes,String separator){StringBuilder s=new StringBuilder();for(byte b:bytes){if(s.length()>0)s.append(separator);s.append(String.format(Locale.ROOT,"%02x",b&255));}return s.toString();}
    private String neighbor(ConnectivityManager cm,Network net,Inet4Address ip)throws IOException{
        WifiPeer.require(cm,net,ip);LinkProperties link=cm.getLinkProperties(net);if(link==null||link.getInterfaceName()==null)return "";
        String found=NeighborProof.lookup(ip.getHostAddress(),link.getInterfaceName());WifiPeer.require(cm,net,ip);return found;
    }
    private static void connectBound(Socket socket,ConnectivityManager cm,Network bound,Inet4Address ip,long deadline)throws IOException {
        Inet4Address source=WifiPeer.require(cm,bound,ip);
        bound.bindSocket(socket);socket.bind(new InetSocketAddress(source,0));
        socket.connect(new InetSocketAddress(ip,TittleLink.PORT),TittleLink.remaining(deadline));
        if(!source.equals(WifiPeer.require(cm,bound,ip)))throw new IOException("Wi-Fi address changed. Probe again.");
    }
    // One private record per fixed firmware slot. Persistence must not change a device outcome.
    private void saveAnalogTrace(AnalogClockTrace trace){
        if(trace==null)return;
        try{host.getSharedPreferences("analog-clock-engineering-v1",android.content.Context.MODE_PRIVATE)
            .edit().putString(trace.slot(),trace.summary()).apply();}catch(RuntimeException unavailable){/* Best effort. */}
    }
    private JSONObject startWeather(JSONObject b,int epoch,WeatherAction action,Inet4Address ip,ConnectivityManager cm)throws Exception{
        keys(b,"ip","selection","cityId","brightness","unit");
        String token=weatherString(b,"selection"),unit=weatherString(b,"unit");
        long cityId=weatherInteger(b,"cityId",1,0xffffffffL);
        int brightness=(int)weatherInteger(b,"brightness",0,255);
        if(!("C".equals(unit) || "F".equals(unit)))throw new IOException("Invalid Weather unit.");
        final CachedModes.Guard proof=modes.requireSelection(ip.getHostAddress(),token);
        final Network bound=network;final TittleStatus.Reply prior=selectedStatus;final long generation=controlGeneration;
        final String priorMac=selectedMac;
        CachedModes.Guard current=()->{
            if(closed || action.cancelled || epoch!=discoveryEpoch || !ip.equals(selected) || bound==null || prior==null)
                throw new CachedModes.Failure("selection_changed","Selection changed. No Weather command sent.");
            proof.check();
        };
        current.check();
        JSONObject observation=weather.current(cityId); // Never accept UI-supplied or previously displayed weather.
        current.check();
        if(weatherInteger(observation,"city_id",1,0xffffffffL)!=cityId)throw new IOException("Weather location mismatch. Nothing sent.");
        int icon=(int)weatherInteger(observation,"weather_icon",0,65535),temp=(int)weatherInteger(observation,"temp",0,255);
        int humidity=(int)weatherInteger(observation,"humidity",0,100);
        try{
            WeatherSender.send(cityId,icon,temp,humidity,brightness,unit,current,
                fresh->ControlTarget.verify(prior,fresh,priorMac,"",neighbor(cm,bound,ip)),new CachedModes.Link(){
                    public void requireLan()throws IOException{WifiPeer.require(cm,bound,ip);}
                    public CachedModes.Session open(long end)throws IOException{
                        current.check();return openBound(cm,bound,ip,end);
                    }
                });
        }catch(CachedModes.Failure e){
            if("status_unverified".equals(e.code))synchronized(modes){
                if(modes.currentAttempt(generation))modes.forget(ip.getHostAddress());
            }
            throw e;
        }
        return new JSONObject().put("ok",true).put("weatherAckVerified",true).put("cityId",cityId)
            .put("unit",unit).put("observation",observation);
    }
    private static ModeSocket openBound(ConnectivityManager cm,Network bound,Inet4Address ip,long deadline)throws IOException{
        return new ModeSocket(boundSocket(cm,bound,ip,deadline));
    }
    private static Socket boundSocket(ConnectivityManager cm,Network bound,Inet4Address ip,long deadline)throws IOException{
        Socket socket=new Socket(java.net.Proxy.NO_PROXY);
        try{connectBound(socket,cm,bound,ip,deadline);return socket;}
        catch(IOException|RuntimeException e){socket.close();throw e;}
    }
    private JSONObject handle(String op,JSONObject b,int epoch,long attempt,CommandReceipt receipt,WeatherAction action)throws Exception{
        if(closed)throw new IOException("Session closed.");JSONObject out=new JSONObject();
        if(op.equals("studio/weather/cities")){
            keys(b,"q","start");String q=b.has("q")?weatherString(b,"q"):"";
            long start=b.has("start")?weatherInteger(b,"start",0,9007199254740991L):0;
            return weather.cities(q,(int)Math.min(start,Integer.MAX_VALUE));
        }
        if(op.equals("studio/weather/current")){
            keys(b,"id");return weather.current(weatherInteger(b,"id",1,0xffffffffL));
        }
        if(op.equals("interfaces")){keys(b);JSONArray list=new JSONArray();String[] nic=WifiDiscovery.activeInterface(host);list.put(new JSONObject().put("kind","Wi-Fi").put("interface",nic[0]).put("address",nic[1]));return out.put("interfaces",list);}
        if(op.equals("scan")){
            keys(b,"localIp","timeoutMs");Map<String,String[]> details=new HashMap<>();JSONArray rows=new JSONArray();
            Map<String,String> versions=new HashMap<>();
            for(String ip:WifiDiscovery.discover(host,()->closed||epoch!=discoveryEpoch,b.getString("localIp"),details,versions)){
                String[] d=details.get(ip);JSONObject row=new JSONObject().put("source","device-info").put("ipAddress",ip).put("name",d[0]).put("macAddress",d[1]).put("port",9999);
                if(versions.containsKey(ip))row.put("firmwareVersionLabel",versions.get(ip)).put("firmwareSource","device-status");
                rows.put(row);
            }
            if(closed || epoch!=discoveryEpoch)throw new IOException("Discovery cancelled.");
            return out.put("devices",rows);
        }
        Inet4Address ip=TittleStatus.privateIP(b.getString("ip"));ConnectivityManager cm=host.getSystemService(ConnectivityManager.class);
        if(op.equals("studio/weather/start"))return startWeather(b,epoch,action,ip,cm);
        if(op.equals("probe")){
            keys(b,"ip","timeoutMs","includeCurrentMode");selected=null;
            final Network active=WifiPeer.select(cm);
            TittleStatus.Reply status=TittleStatus.parse(TittleLink.exchange(cm,active,ip,TittlePackets.status(),29,deadline(3500)));
            if(closed || epoch!=discoveryEpoch)throw new IOException("Probe cancelled.");
            String currentMode=CurrentMode.query(b.opt("includeCurrentMode"),(socket,end)->connectBound(socket,cm,active,ip,end));
            // Inventory only: no discovery broadcast or second device connection.
            // Restricted Android neighbor tables simply yield an empty address.
            String inventoryMac=neighbor(cm,active,ip);
            WifiPeer.require(cm,active,ip);
            if(closed || epoch!=discoveryEpoch)throw new IOException("Probe cancelled.");
            if(!modes.currentAttempt(attempt))throw new IOException("Probe cancelled.");
            selected=ip;selectedStatus=status;network=active;selectedMac=inventoryMac;
            controlToken=UUID.randomUUID().toString();controlGeneration=attempt;expires=SystemClock.elapsedRealtime()+30*60_000;
            String token=modes.issue(attempt,ip.getHostAddress(),status);
            return out.put("controlSelection",controlToken).put("device",new JSONObject().put("macAddress",inventoryMac).put("currentMode",currentMode==null?JSONObject.NULL:currentMode).put("modeSelection",token==null?JSONObject.NULL:token).put("source","device-status").put("ipAddress",ip.getHostAddress()).put("port",9999).put("name",status.name).put("firmwareVersionLabel",status.firmware));
        }
        if(op.equals("studio/modes/start")){
            final boolean cacheOnly=takeCacheOnly(b);final String slug=b.getString("preset");byte[] packet;
            AnalogClockTrace trace="analog".equals(slug) ? new AnalogClockTrace() : null;
            try{
                if(CachedModes.clockFace(slug)){
                    keys(b,"ip","selection","preset","brightness","local");JSONObject t=b.getJSONObject("local");keys(t,"year","month","day","hour","minute","second");
                    packet=CachedModes.clock(slug,number(b,"brightness",255),number(t,"year",2255),number(t,"month",12),number(t,"day",31),number(t,"hour",23),number(t,"minute",59),number(t,"second",59));
                }else{
                    keys(b,"ip","selection","preset","intensity","sensitivity");packet=CachedModes.music(slug,number(b,"intensity",255),number(b,"sensitivity",100));
                }
                // CachedModes checks the exact IP and current token; Lamp/Factory identity is separate.
                if(closed || network==null || !network.equals(WifiPeer.select(cm)))throw new CachedModes.Failure("selection_changed","Wi-Fi or device changed. Probe again.");
                final Network bound=network;
                CachedModes.Result result=modes.start(ip.getHostAddress(),b.optString("selection",""),slug,packet,new CachedModes.Link(){
                    public void requireLan()throws IOException{if(closed)throw new IOException("Session closed.");WifiPeer.require(cm,bound,ip);}
                    public CachedModes.Session open(long deadline)throws IOException{
                        return openBound(cm,bound,ip,deadline);
                    }
                },cacheOnly,trace);
                out.put("ok",true).put("preset",slug).put("modeAckVerified",result.modeAckVerified);
                if(result.uploadAckVerified)out.put("uploadAckVerified",true).put("uploadPackets",result.uploadPackets).put("uploadBytes",result.uploadBytes);
                return out;
            }catch(CachedModes.Failure e){
                if(trace!=null && trace.outcome.equals("unverified"))trace.outcome=e.code;
                throw e;
            }finally{saveAnalogTrace(trace);}
        }
        if(!Arrays.asList("light","off","studio/device/play").contains(op))throw new IOException("Standalone operation not available.");
        final Network bound=network;final long generation=controlGeneration;
        CachedModes.Guard current=()->{
            if(closed || !ip.equals(selected) || !b.optString("selection","").equals(controlToken) || !modes.currentAttempt(generation) || SystemClock.elapsedRealtime()>=expires)
                throw new IOException("Selection expired or changed. Probe again.");
            WifiPeer.require(cm,bound,ip);
        };
        current.check();
        if(op.equals("studio/device/play") && b.has("originalSlug")){
            OriginalRequest request=OriginalRequest.parse(b);
            final TittleStatus.Reply prior=selectedStatus;
            final Inet4Address source=WifiPeer.require(cm,bound,ip);
            final String iface=WifiPeer.link(cm,bound).getInterfaceName();
            CachedModes.Guard guard=()->{
                if(receipt.cancelled || epoch!=discoveryEpoch)throw new OriginalPlayer.Failure("selection_changed",409,"Original selection cancelled. No retry.");
                current.check();
                if(!source.equals(WifiPeer.require(cm,bound,ip)) || !iface.equals(WifiPeer.link(cm,bound).getInterfaceName()))
                    throw new OriginalPlayer.Failure("selection_changed",409,"Selected Wi-Fi link changed. No retry.");
            };
            OriginalPlayer.Connector connect=end->{guard.check();return boundSocket(cm,bound,ip,end);};
            File root=host.getNoBackupFilesDir();if(root==null)throw new OriginalPlayer.Failure("receipt_unavailable",503,"Cannot open Original receipts. Nothing sent.");
            OriginalPlayer.Result result=OriginalPlayer.play(host::asset,new OriginalSlots(root),ip.getHostAddress(),selectedMac,request.expectedMac,
                prior,request.slug,request.brightness,request.cacheOnly,guard,end->{
                    guard.check();String mac=OriginalIdentity.resolve(ip,iface,prior.name,android.os.Build.VERSION.SDK_INT,end,
                        (proc,limit)->OriginalIdentity.kernel(ip.getHostAddress(),proc,limit),connect);guard.check();return mac;
                },connect,receipt);
            return out.put("ok",true).put("originalSlug",request.slug).put("kind","scene").put("outcome",result.outcome)
                .put("uploadPackets",result.uploadPackets).put("uploadBytes",result.uploadBytes);
        }
        ControlTarget.StatusCheck check=status->{
            String observed=neighbor(cm,bound,ip);
            try{ControlTarget.verify(selectedStatus,status,selectedMac,b.optString("expectedMac",""),observed);}
            catch(IOException conflict){selected=null;throw conflict;}
            if(!observed.isEmpty())selectedMac=observed;
            current.check();
        };
        if(op.equals("studio/device/play")){
            final boolean cacheOnly=takeCacheOnly(b);keys(b,"ip","id","brightness","expectedMac","selection");int id=number(b,"id",Integer.MAX_VALUE);
            final int brightness=b.has("brightness")?number(b,"brightness",255):180;
            String raw=new String(host.asset("gallery/catalog.js",4*1024*1024),StandardCharsets.US_ASCII);
            JSONArray rows=new JSONObject(raw.substring("window.LUMATESS_CATALOG=".length(),raw.lastIndexOf(';'))).getJSONArray("factory");
            for(int i=0;i<rows.length();i++){JSONObject row=rows.getJSONObject(i);if(row.getInt("animationId")!=id)continue;
                byte[] data=host.asset("gallery/"+row.getString("binary"),65536);if(!hex(MessageDigest.getInstance("SHA-256").digest(data),"").equals(row.getString("sha256")))throw new IOException("Animation digest mismatch.");
                if(row.optBoolean("frames"))data=TittleLink.encodeFrames(data,row.getInt("frameCount"));
                boolean cached=TittleLink.play(cm,bound,ip,row,data,brightness,current,check,cacheOnly,receipt);
                out.put("ok",true).put("id",id).put("outcome",cached?"selected-cached":"uploaded");
                if(cached)out.put("uploadPackets",0);return out;
            }throw new IOException("Unknown Factory entry.");
        }
        byte[] packet;
        if(op.equals("off")){keys(b,"ip","expectedMac","selection");packet=TittlePackets.light(0,0,0,0);}
        else {keys(b,"ip","red","green","blue","intensity","expectedMac","selection");packet=TittlePackets.light(number(b,"red",255),number(b,"green",255),number(b,"blue",255),number(b,"intensity",255));}
        try(Socket socket=new Socket(java.net.Proxy.NO_PROXY)){
            connectBound(socket,cm,bound,ip,deadline(3500));
            byte[] ack=ControlTarget.light(new ModeSocket(socket,receipt),packet,current,check);
            current.check();return out.put("ok",true).put("lightOutcome","acknowledged").put("lightAckVerified",!TittlePackets.lightAcknowledged(ack,false)).put("responseHex",hex(ack," "));
        }
    }
}
