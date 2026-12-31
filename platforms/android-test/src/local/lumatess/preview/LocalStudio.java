package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.Event.*;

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
    volatile SetupCompletion completion; // Set by the host before first navigation, never by JS.
    private final WeatherData weather;
    // A closing bridge can still own a device operation when its replacement opens.
    private static final AtomicBoolean busy=new AtomicBoolean();
    // Directory searches must still work while a vendor preview is waiting. Only reads can queue.
    private final ThreadPoolExecutor weatherReads=new ThreadPoolExecutor(2,2,0,TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(4),r->new Thread(r,"studio-weather-read"));
    private static final class WeatherAction {
        final int id;volatile boolean cancelled;
        WeatherAction(int id){this.id=id;}
    }
    private volatile WeatherAction activeWeather;
    private volatile CommandReceipt activeOriginal;
    private volatile CachedModes.Intent activeMode;
    @JavascriptInterface public void cancelMode(int id){
        CachedModes.Intent intent=activeMode;if(intent!=null)intent.cancel(id);
    }
    private void cancelOriginal(int id){
        CommandReceipt request=activeOriginal;if(request!=null && request.id==id)request.cancelled=true;
    }
    @JavascriptInterface public void cancelWeather(int id){
        WeatherAction action=activeWeather;if(action!=null && action.id==id)action.cancelled=true;
    }
    private volatile boolean closed; private volatile int discoveryEpoch;
    private Inet4Address selected;private TittleStatus.Reply selectedStatus;private Network network;
    private Inet4Address modeSource;private String modeInterface;
    private String controlToken,selectedMac;private long controlGeneration,expires;
    // Never populated from the WebView, persisted, or inherited across probes.
    private String originalProbeMac="";
    LocalStudio(StudioActivity host,WebView view){this.host=host;this.view=view;this.modes=new CachedModes(host::asset,20000,SystemClock::elapsedRealtimeNanos);this.weather=new WeatherData(host.getAssets()::open);}
    void close(){closed=true;catalogWorker.interrupt();discoveryEpoch++;modes.beginProbe();weatherReads.shutdownNow();}
    // Offline bridge can open the native screen, never submit a credential or finish request.
    @JavascriptInterface public void openApSetup(){host.runOnUiThread(()->host.openApSetup(this));}
    @JavascriptInterface public void openSmartSetup(){host.runOnUiThread(()->host.openSmartSetup(this));}
    // One bounded pass over the fixed bundled records. No socket, permission,
    // command executor, or UI-thread wait. Notifications never carry catalog data.
    private volatile String catalogJson;
    private final AtomicBoolean catalogStarted=new AtomicBoolean();
    private final Thread catalogWorker=new Thread(this::verifyCatalog,"lumatess-catalog");
    private void verifyCatalog(){
        if(closed)return;
        try{catalogJson=new JSONArray(modes.verifiedSlugs()).toString();}
        catch(RuntimeException failure){catalogJson="[]";}
        if(!closed)host.runOnUiThread(()->{
            if(!closed)view.evaluateJavascript("window.dispatchEvent(new Event('lumatess-catalog-ready'))",null);
        });
    }
    @JavascriptInterface public String modeCatalog(){
        if(closed)return "[]";
        if(catalogStarted.compareAndSet(false,true)){
            catalogWorker.setPriority(Thread.MIN_PRIORITY);
            catalogWorker.start();
        }
        return catalogJson;
    }
    @JavascriptInterface public void forget(String ip){modes.forget(ip);}
    @JavascriptInterface public void leaveSettings(){discoveryEpoch++;}
    @JavascriptInterface public String serverBase(){return host.getSharedPreferences("studio-connection",0).getString("base","");}
    @JavascriptInterface public void connect(String value){if(!closed && !busy.get())host.confirmServer(this,value);}
    @JavascriptInterface public String legacy(){
        SavedDevices old=new SavedDevices(host.getSharedPreferences("saved-devices-v1",0).getAll());
        try{return new JSONObject().put("names",new JSONObject(old.names())).put("preferred",old.preferred()).toString();}catch(JSONException e){throw new IllegalStateException(e);}
    }
    private static JSONObject error(String message){try{return new JSONObject().put("ok",false).put("error",message==null?"Operation not confirmed.":message);}catch(JSONException e){throw new AssertionError(e);}}
    // Same per-action caps as receivedReplyRow. Only ordinary Tittle sockets report here;
    // vendor HTTP, provisioning, requests and errors are not sources of reply bytes.
    private static final class ReceivedReplies implements ModeSocket.ReadObserver,DiscoveryScan.Observer {
        private final JSONArray records=new JSONArray();
        private int remaining=64*1024;
        private long omittedBytes;
        public void read(byte[] bytes,int offset,int count){record(false,bytes,offset,count);}
        public void validated(boolean datagram,byte[] bytes,int count){record(datagram,bytes,0,count);}
        private int reserve(int count){
            int keep=records.length()>=512?0:Math.min(remaining,count);
            omittedBytes+=count-keep;
            remaining-=keep;
            return keep;
        }
        private void record(boolean datagram,byte[] bytes,int offset,int count){
            int keep=reserve(count);
            if(keep==0)return;
            StringBuilder text=new StringBuilder(2*keep);
            for(int i=offset;i<offset+keep;i++){
                text.append(Character.forDigit((bytes[i]&255)>>>4,16)).append(Character.forDigit(bytes[i]&15,16));
            }
            add(datagram?"UDP":"TCP",text.toString());
        }
        void frame(String hex){
            int keep=reserve(hex.length()/2);
            if(keep>0)add("TCP",hex.substring(0,keep*2));
        }
        private void add(String protocol,String hex){
            try{records.put(new JSONObject().put("protocol",protocol).put("hex",hex));}
            catch(JSONException ignored){omittedBytes+=hex.length()/2;}
        }
        JSONObject attach(JSONObject info){
            if(records.length()==0 && omittedBytes==0)return info;
            try{
                JSONObject replies=new JSONObject().put("records",records).put("omittedBytes",omittedBytes);
                return (info==null?new JSONObject():info).put("receivedReplies",replies);
            }catch(JSONException ignored){return info;}
        }
    }
    // Per request, including early selection/binding failures. A status write never advances this receipt.
    static final class CommandReceipt implements OriginalPlayer.Progress {
        private final String operation;
        private ReceivedReplies replies;
        // A post-verification control is not ordinary capture. No thread observer:
        // only the selected control socket can stage status/Lamp reads. Publish them
        // after the entire action passes identity, route and freshness checks.
        ReceivedReplies pendingControls;
        void stageControls(boolean enabled){
            if(enabled && ("probe".equals(operation) || "light".equals(operation)))pendingControls=new ReceivedReplies();
        }
        void completeControls(boolean verified){
            if(verified)replies=pendingControls;
            pendingControls=null;
        }
        void beginCapture(boolean enabled){
            // Scan has a separate post-validation observer, never a raw socket observer.
            if(!enabled)return;
            if("scan".equals(operation)){replies=new ReceivedReplies();return;}
            if(Arrays.asList("probe","light","off","rename","studio/modes/start","studio/device/play","studio/weather/start").contains(operation)){
                replies=new ReceivedReplies();
                ModeSocket.observe(replies);
            }
        }
        DiscoveryScan.Observer discovery(){return replies;}
        void endCapture(){if(replies!=null)ModeSocket.stopObserving();}
        JSONObject metadata(){
            JSONObject info=weatherLog!=null?weatherLog:logPlayback();
            return replies==null?info:replies.attach(info);
        }

        private String playbackKind,confirmedSlug;
        private long playbackId;
        private int playbackVersion;
        public void assigned(int id,int version){playbackKind="Animation";playbackId=id;playbackVersion=version;}
        void observed(CurrentMode.Snapshot snapshot){
            // The optional mode read runs on a different worker. Use only its exact validated frame.
            if(replies!=null && snapshot!=null && snapshot.replyHex!=null)replies.frame(snapshot.replyHex);
            if(snapshot==null || snapshot.presetId<0)return;
            playbackKind=snapshot.label;playbackId=snapshot.presetId;playbackVersion=snapshot.presetVersion;
        }
        JSONObject logPlayback(){
            if(playbackKind==null)return null;
            try{
                JSONObject info=new JSONObject().put("kind",playbackKind).put("id",playbackId).put("version",playbackVersion);
                if(confirmedSlug!=null)info.put("originalSlug",confirmedSlug);
                return info;
            }
            catch(JSONException ignored){return null;} // Diagnostics cannot change the operation result.
        }
        private final String key;private final boolean weatherStart;
        private String phase="not-sent";private int id;private volatile boolean cancelled;
        final CachedModes.Intent mode;
        final JSONObject weatherLog;
        CommandReceipt(String op,int id){
            operation=op;
            mode="studio/modes/start".equals(op)?new CachedModes.Intent(id):null;
            weatherStart="studio/weather/start".equals(op);
            weatherLog=weatherStart || "studio/weather/current".equals(op)?new JSONObject():null;
            key="studio/device/play".equals(op)?"factoryOutcome":("light".equals(op)||"off".equals(op))?"lightOutcome":null;
        }
        public void accept(String next){phase=next;}
        JSONObject originalSuccess(String slug,OriginalPlayer.Result result)throws JSONException{
            JSONObject response=new JSONObject().put("ok",true).put("originalSlug",slug).put("kind","scene").put("outcome",result.outcome)
                .put("uploadPackets",result.uploadPackets).put("uploadBytes",result.uploadBytes);
            if(result.cacheUnverified)response.put("cacheUnverified",true);
            if(result.brightnessKey!=null)response.put("brightnessKey",result.brightnessKey);
            if(result.activeVerified)response.put("activeVerified",true);
            if(result.darkVerified)response.put("darkVerified",true);
            if(result.resumeTicket!=null)response.put("resumeTicket",result.resumeTicket);
            return response;
        }
        JSONObject originalFailure(OriginalPlayer.Failure e){
            JSONObject result=coded(failure(e.getMessage()),e.code,e.status);
            if(e.originalReason!=null)try{result.put("originalReason",e.originalReason.name());}catch(JSONException ignored){}
            return result;
        }
        JSONObject failure(String message){
            JSONObject result=error(message);
            try{if(mode!=null)result.put("modeOutcome",mode.outcome());if(key!=null)result.put(key,phase);if(weatherStart)result.put("weatherAckVerified",false);return result;}
            catch(JSONException impossible){throw new AssertionError(impossible);}
        }
    }
    private static JSONObject coded(JSONObject result,String code,int status){
        try{return result.put("code",code).put("status",status);}catch(JSONException impossible){throw new AssertionError(impossible);}
    }
    private void reply(int id,JSONObject result){reply(id,result,null);}
    private void reply(int id,JSONObject result,JSONObject metadata){
        host.runOnUiThread(()->{
            if(!closed)view.evaluateJavascript("window.androidReply("+id+",JSON.parse("+JSONObject.quote(result.toString())+"),JSON.parse("+JSONObject.quote(String.valueOf(metadata))+"))",null);
        });
    }
    @JavascriptInterface public void request(int id,String op,String raw){
        if(closed)return;
        if("cancel-setup".equals(op)){
            SetupCompletion run=completion;
            if(run!=null && "{}".equals(raw)){
                run.close();
                run.log.record(HANDOFF_REVOKED);
            }
            return; // Only revocation. No authority or reply.
        }
        if("cancel-original".equals(op)){if("{}".equals(raw))cancelOriginal(id);return;} // No I/O, queue or callback.
        final CommandReceipt receipt=new CommandReceipt(op,id);
        final long attempt="probe".equals(op)?modes.beginProbe():0;
        final boolean readOnly="studio/weather/cities".equals(op) || "studio/weather/current".equals(op);
        if(raw==null || raw.length()>2048 || (!readOnly && !busy.compareAndSet(false,true))){reply(id,receipt.failure("Operation refused or another operation is pending. Nothing sent."));return;}
        final int epoch=discoveryEpoch;
        final WeatherAction action=receipt.weatherStart?new WeatherAction(id):null;
        if(receipt.mode!=null)activeMode=receipt.mode;
        if(!readOnly)activeWeather=action;
        if("studio/device/play".equals(op)){receipt.id=id;activeOriginal=receipt;}
        final SetupCompletion setup=completion;
        final long setupEnd=setup==null?0:setup.actionDeadline(op);
        Runnable work=()->{
            JSONObject result;
            try{
                JSONObject body=new JSONObject(raw);
                receipt.beginCapture(setup==null && !body.has("setupDevice") && host.replyCaptureEnabled());
                result=handle(op,body,epoch,attempt,receipt,action,setup,setupEnd);
            }
            catch(OriginalPlayer.Failure e){result=receipt.originalFailure(e);}
            catch(WeatherData.Failure e){result=coded(receipt.failure(e.getMessage()),e.code,e.status);}
            catch(CachedModes.Failure e){
                result=receipt.failure(e.getMessage());
                try{
                    result.put("code",e.code);
                    if(receipt.mode!=null && e.idleReason!=null)result.put("idleReason",e.idleReason.name());
                    if(action==null)result.put("modeAckVerified",false);
                }catch(JSONException impossible){throw new IllegalStateException(impossible);}
            }catch(Exception e){
                if(setup!=null && ("probe".equals(op) || "light".equals(op))){
                    boolean probe="probe".equals(op);
                    if(e instanceof SocketTimeoutException || e.getCause() instanceof SocketTimeoutException ||
                        setup.timedOut() || System.nanoTime()>=setupEnd){
                        if(probe)setup.selectionTimeout();
                        setup.log.record(probe?SELECT_TIMEOUT:LAMP_TIMEOUT);
                    }
                    else setup.log.blocked(probe?SELECT_REJECTED:setup.attempted?LAMP_UNCONFIRMED:LAMP_REJECTED,SmartWifi.reason(e));
                    result=receipt.failure(probe?"Tittle selection not verified.":
                        setup.attempted?"Lamp command not confirmed.":"No Lamp command was sent.");
                }else result=receipt.failure(receipt.weatherLog!=null ? "Weather operation not confirmed." :
                    "rename".equals(op) && !(e instanceof IOException) ? "Rename unconfirmed. Check the Tittle." : e.getMessage());
            }
            finally{receipt.endCapture();if(receipt.mode!=null && activeMode==receipt.mode)activeMode=null;if(activeOriginal==receipt)activeOriginal=null;if(!readOnly){activeWeather=null;busy.set(false);}}
            if(setup!=null)receipt.completeControls(setup==completion && !closed && !setup.stale() &&
                ("probe".equals(op) && result.optBoolean("setupVerified") ||
                 "light".equals(op) && setup.acknowledged && "acknowledged".equals(result.optString("lightOutcome"))));
            reply(id,result,receipt.metadata());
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
    private JSONObject startWeather(JSONObject b,int epoch,WeatherAction action,Inet4Address ip,ConnectivityManager cm,CommandReceipt receipt)throws Exception{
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
        JSONObject observation=weather.current(cityId,receipt.weatherLog); // Never accept UI-supplied or previously displayed weather.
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
    // Use live native evidence only. No discovery, stored address or retry.
    private static String modeIdentity(ConnectivityManager cm,Network bound,Inet4Address ip,TittleStatus.Reply status,
                                       CachedModes.Session session,long end,CachedModes.Guard current)throws IOException{
        current.check();
        String iface=WifiPeer.link(cm,bound).getInterfaceName();
        return OriginalIdentity.mode(ip,iface,status,android.os.Build.VERSION.SDK_INT,end,
            (proc,limit)->{current.check();return OriginalIdentity.kernel(ip.getHostAddress(),proc,limit);},
            session,current,limit->{current.check();return boundSocket(cm,bound,ip,limit);});
    }
    private static ModeSocket openBound(ConnectivityManager cm,Network bound,Inet4Address ip,long deadline)throws IOException{
        return new ModeSocket(boundSocket(cm,bound,ip,deadline));
    }
    private static Socket boundSocket(ConnectivityManager cm,Network bound,Inet4Address ip,long deadline)throws IOException{
        Socket socket=new Socket(java.net.Proxy.NO_PROXY);
        try{connectBound(socket,cm,bound,ip,deadline);return socket;}
        catch(IOException|RuntimeException e){socket.close();throw e;}
    }
    // The adapter adds the opaque selection token. No user-supplied endpoint, packet or retry policy.
    static JSONObject rename(JSONObject b,Inet4Address selected,String controlToken,String priorMac,
                             TittleStatus.Reply prior,CachedModes.Guard guard,TittleRename.Open open,
                             java.util.function.Consumer<TittleStatus.Reply> confirmed)throws IOException,JSONException {
        keys(b,"ip","selection","expectedMac","name");
        if(selected==null || !selected.getHostAddress().equals(b.opt("ip")) || controlToken==null ||
            !controlToken.equals(b.opt("selection")) || !(b.opt("expectedMac") instanceof String) ||
            !(b.opt("name") instanceof String))throw new IOException("Check the Tittle selection and name. Rename not sent.");
        String mac=b.getString("expectedMac");
        if(!priorMac.isEmpty() && !mac.equalsIgnoreCase(priorMac))throw new IOException("Tittle identity changed. Rename not sent.");
        TittleRename.Result result=TittleRename.send(selected,mac,b.getString("name"),prior,guard,open);
        TittleStatus.Reply verified=result.device;
        confirmed.accept(verified);
        JSONObject device=new JSONObject().put("ipAddress",selected.getHostAddress()).put("macAddress",mac)
            .put("name",verified.name).put("firmwareVersionLabel",verified.firmware);
        return new JSONObject().put("ok",true).put("verified",true).put("renameAck",result.ack).put("device",device);
    }
    // Published only after the recovery probe installed this native selection.
    // A subsequent probe (including a refused one) or Forget invalidates it.
    private int recoveryEpoch;
    private volatile String recoveryToken;
    boolean recoveryTarget(SetupCompletion setup){
        SmartPolicy.Device d=setup.device;
        return setup.recovery && setup==completion && !setup.stale() && !closed &&
            recoveryToken!=null && recoveryEpoch==discoveryEpoch && recoveryToken.equals(controlToken) && modes.currentAttempt(controlGeneration) &&
            SystemClock.elapsedRealtime()<expires && network!=null && selected!=null && selectedStatus!=null &&
            d.address.equals(selected.getHostAddress()) && d.name.equals(selectedStatus.name) &&
            d.firmware.equals(selectedStatus.firmware) && d.mac.equals(selectedMac);
    }
    // Native only. Take no request data from the page and never queue a write.
    JSONObject checkRecoveryLamp(SetupCompletion setup,long end)throws IOException {
        if(!busy.compareAndSet(false,true))throw new IOException();
        try{
            if(!recoveryTarget(setup))throw new IOException();
            final Network bound=network;final Inet4Address ip=selected;
            ConnectivityManager cm=host.getSystemService(ConnectivityManager.class);
            CachedModes.Guard guard=()->{
                if(!recoveryTarget(setup))throw new IOException();
                setup.check(bound,ip);TittleStatus.remaining(end);
                if(!recoveryTarget(setup))throw new IOException();
            };
            setup.log.record(LAMP_NETWORK_CHECK);guard.check();
            try(Socket socket=new Socket(java.net.Proxy.NO_PROXY)){
                setup.track(socket);
                connectBound(socket,cm,bound,ip,Math.min(end,deadline(3500)));
                guard.check();setup.log.record(LAMP_NETWORK_VERIFIED);
                ModeSocket session=new ModeSocket(socket,null,()->{
                    if(!recoveryTarget(setup))throw new IOException();
                    setup.markLightWrite(end);
                });
                ReceivedReplies staged=host.replyCaptureEnabled()?new ReceivedReplies():null;
                session.stageControlReads(staged);
                setup.light(session,ip,setup.device.mac,TittlePackets.light(0,255,0,32),guard,
                    latest->ControlTarget.verify(selectedStatus,latest,selectedMac,setup.device.mac,neighbor(cm,bound,ip)),end);
                return staged==null?null:staged.attach(null);
            }
        }finally{busy.set(false);}
    }
    private JSONObject handle(String op,JSONObject b,int epoch,long attempt,CommandReceipt receipt,WeatherAction action,SetupCompletion setup,long setupEnd)throws Exception{
        if(closed)throw new IOException("Session closed.");JSONObject out=new JSONObject();
        if(setup!=completion)throw new IOException("Session changed.");
        if(b.has("setupDevice") || setup!=null && !"interfaces".equals(op)){
            if(setup==null || !("probe".equals(op) || "light".equals(op)))throw new IOException("Setup unavailable.");
            setup.authorize(op,b.remove("setupDevice"),b.opt("ip"));
            TittleStatus.remaining(setupEnd);
            if("probe".equals(op)){
                keys(b,"ip","timeoutMs");
                if(!Integer.valueOf(SetupCompletion.PROBE_MS).equals(b.opt("timeoutMs")))throw new IOException();
            }else if(!setup.device.mac.equals(b.opt("expectedMac")) || controlToken==null ||
                     !controlToken.equals(b.opt("selection")))throw new IOException();
            receipt.stageControls(host.replyCaptureEnabled());
        }
        if(op.equals("studio/weather/cities")){
            keys(b,"q","start");String q=b.has("q")?weatherString(b,"q"):"";
            long start=b.has("start")?weatherInteger(b,"start",0,9007199254740991L):0;
            return weather.cities(q,(int)Math.min(start,Integer.MAX_VALUE));
        }
        if(op.equals("studio/weather/current")){
            keys(b,"id");return weather.current(weatherInteger(b,"id",1,0xffffffffL),receipt.weatherLog);
        }
        if(op.equals("interfaces")){keys(b);JSONArray list=new JSONArray();String[] nic=WifiDiscovery.activeInterface(host);list.put(new JSONObject().put("kind","Wi-Fi").put("interface",nic[0]).put("address",nic[1]));return out.put("interfaces",list);}
        if(op.equals("scan")){
            keys(b,"localIp","timeoutMs");Map<String,String[]> details=new HashMap<>();JSONArray rows=new JSONArray();
            Map<String,TittleStatus.Reply> versions=new HashMap<>();
            for(String ip:WifiDiscovery.discover(host,()->closed||epoch!=discoveryEpoch,b.getString("localIp"),details,versions,null,receipt.discovery())){
                String[] d=details.get(ip);JSONObject row=new JSONObject().put("source","device-info").put("ipAddress",ip).put("name",d[0]).put("macAddress",d[1]).put("port",9999);
                TittleStatus.Reply status=versions.get(ip);
                if(status!=null)row.put("firmwareVersionLabel",status.firmware).put("firmwareSource","device-status")
                    .put("storageUsedTenthsMiB",status.storageUsedTenthsMiB);
                rows.put(row);
            }
            if(closed || epoch!=discoveryEpoch)throw new IOException("Discovery cancelled.");
            return out.put("devices",rows);
        }
        Inet4Address ip=TittleStatus.privateIP(b.getString("ip"));ConnectivityManager cm=host.getSystemService(ConnectivityManager.class);
        if(op.equals("rename")){
            final Network bound=network;final long generation=controlGeneration;
            CachedModes.Guard guard=()->{
                if(closed || epoch!=discoveryEpoch || !ip.equals(selected) || !modes.currentAttempt(generation) ||
                    !modes.matchesRename(generation,ip.getHostAddress(),b.optString("expectedMac")) ||
                    SystemClock.elapsedRealtime()>=expires || !modeSource.equals(WifiPeer.require(cm,bound,ip)) ||
                    !modeInterface.equals(WifiPeer.link(cm,bound).getInterfaceName()))throw new IOException("Selection changed.");
            };
            return rename(b,selected,controlToken,selectedMac,selectedStatus,guard,end->openBound(cm,bound,ip,end),verified->{
                selectedStatus=verified;selectedMac=b.optString("expectedMac");
                modes.renamed(generation,ip.getHostAddress(),verified.name);
            });
        }
        if(op.equals("studio/weather/start"))return startWeather(b,epoch,action,ip,cm,receipt);
        if(op.equals("probe")){
            keys(b,"ip","timeoutMs","includeCurrentMode","includeProbeReply");
            CurrentMode.captureRequested(b.opt("includeCurrentMode"),b.opt("includeProbeReply")); // Validate older adapters.
            boolean capture=receipt.replies!=null;
            selected=null;
            if(setup!=null)setup.log.record(SELECT_NETWORK_CHECK);
            final Network active=WifiPeer.select(cm);
            if(setup!=null)setup.check(active,ip);
            final Inet4Address probeSource=WifiPeer.require(cm,active,ip);
            final String probeInterface=WifiPeer.link(cm,active).getInterfaceName();
            CachedModes.Guard checkProbeRoute=()->{
                if(setup!=null){
                    if(setup!=completion)throw new IOException("Selection cancelled.");
                    setup.check(active,ip);
                }
                if(closed || epoch!=discoveryEpoch || !modes.currentAttempt(attempt) ||
                    !probeSource.equals(WifiPeer.require(cm,active,ip)) ||
                    !probeInterface.equals(WifiPeer.link(cm,active).getInterfaceName()))throw new IOException("Probe cancelled.");
                if(setup!=null)TittleStatus.remaining(setupEnd);
            };
            final CachedModes.Guard probeGuard=setup==null?checkProbeRoute:setup.routeGuard(checkProbeRoute,setupEnd);
            TittleStatus.Reply status;
            String inventoryMac;
            String modeMac="";
            SelectionWindow window=setup==null?null:new SelectionWindow(setupEnd);
            java.util.function.BooleanSupplier revoked=()->closed || epoch!=discoveryEpoch || setup!=completion ||
                !modes.currentAttempt(attempt) || setup!=null && setup.stale();
            if(setup!=null)setup.step(SELECT_SETTLE,SELECT_SETTLE_TIMEOUT);
            long statusEnd=window==null?deadline(3500):window.begin(revoked);
            if(window!=null)probeGuard.check();
            for(;;){
                if(setup!=null)setup.step(SELECT_CONNECT,SELECT_CONNECT_TIMEOUT);
                try(Socket socket=new Socket(java.net.Proxy.NO_PROXY)){
                    if(setup!=null)setup.track(socket);
                    connectBound(socket,cm,active,ip,statusEnd);
                    if(setup!=null){
                        setup.log.record(SELECT_NETWORK_VERIFIED);
                        setup.log.record(SELECT_IDENTITY_CHECK);
                        setup.step(SELECT_STATUS_READ,SELECT_STATUS_TIMEOUT);
                    }
                    ModeSocket session=new ModeSocket(socket);
                    if(setup!=null)session.stageControlReads(receipt.pendingControls);
                    CachedModes.Guard readGuard=setup==null?probeGuard:setup.routeGuard(checkProbeRoute,statusEnd);
                    status=TittleStatus.parse(session.exchange(TittlePackets.status(),statusEnd,readGuard));
                    readGuard.check();
                    // Keep inventory separate: probe evidence never grants Lamp, Weather or rename authority.
                    if(setup!=null)setup.step(SELECT_NEIGHBOR_CHECK,SELECT_NEIGHBOR_TIMEOUT);
                    inventoryMac=neighbor(cm,active,ip);
                    if(setup!=null){
                        TittleStatus.remaining(statusEnd);
                        inventoryMac=setup.probe(session,ip,status,inventoryMac,statusEnd,readGuard);
                        setup.step(SELECT_NETWORK_RECHECK,SELECT_ROUTE_TIMEOUT);
                        modeMac=inventoryMac;
                    }else try{
                        String observed=modeIdentity(cm,active,ip,status,session,deadline(1200),probeGuard);
                        if(inventoryMac.isEmpty() || inventoryMac.equalsIgnoreCase(observed))modeMac=observed;
                    }catch(IOException unavailable){/* No idle renewal without a pin; ordinary status remains usable. */}
                    break;
                }catch(ModeSocket.NoReply silence){
                    // Only a silent read on this selection socket. The socket has already
                    // closed. Never repeat the bridge claim, save, or a Lamp operation.
                    if(window==null || !silence.emptyRead || silence.getSuppressed().length!=0)throw silence;
                    setup.selectionTimeout();
                    // Recheck with the original budget, not the expired first socket's slice.
                    probeGuard.check();
                    if(!window.retryAfterSilence(revoked))throw silence;
                    probeGuard.check();
                    setup.step(SELECT_RETRY,SELECT_ROUTE_TIMEOUT);
                    statusEnd=window.end();
                }
            }
            probeGuard.check();
            CurrentMode.Snapshot snapshot=CurrentMode.query(b.opt("includeCurrentMode"),capture,(socket,end)->connectBound(socket,cm,active,ip,end));
            if(setup!=null)probeGuard.check();
            if(!probeSource.equals(WifiPeer.require(cm,active,ip)) || !probeInterface.equals(WifiPeer.link(cm,active).getInterfaceName()))modeMac="";
            if(closed || epoch!=discoveryEpoch)throw new IOException("Probe cancelled.");
            if(!modes.currentAttempt(attempt))throw new IOException("Probe cancelled.");
            if(setup!=null)TittleStatus.remaining(setupEnd);
            selected=ip;selectedStatus=status;network=active;selectedMac=inventoryMac;originalProbeMac=modeMac;
            modeSource=probeSource;modeInterface=probeInterface;
            controlToken=UUID.randomUUID().toString();controlGeneration=attempt;expires=SystemClock.elapsedRealtime()+30*60_000;
            String token=modes.issue(attempt,ip.getHostAddress(),status,modeMac);
            if(setup!=null){
                probeGuard.check();
                if(token==null || token.isEmpty())throw new IOException("Selection not verified.");
                if(setup.recovery){recoveryEpoch=epoch;recoveryToken=controlToken;}
                out.put("setupVerified",true);
            }
            receipt.observed(snapshot);
            if(snapshot!=null && "Animation".equals(snapshot.label) && !modeMac.isEmpty()){
                try{
                    File root=host.getNoBackupFilesDir();
                    if(root!=null)receipt.confirmedSlug=new OriginalSlots(root).confirmedSlug(ip.getHostAddress(),modeMac,
                        snapshot.presetId,snapshot.presetVersion,OriginalCatalog::matchesPin);
                }catch(IOException|RuntimeException ignored){/* Unresolved: keep only the reported numeric key. */}
            }
            String currentMode=snapshot==null?null:snapshot.label;
            return out.put("controlSelection",controlToken).put("device",new JSONObject().put("macAddress",inventoryMac).put("currentMode",currentMode==null?JSONObject.NULL:currentMode).put("modeSelection",token==null?JSONObject.NULL:token).put("source","device-status").put("ipAddress",ip.getHostAddress()).put("port",9999).put("name",status.name).put("firmwareVersionLabel",status.firmware)
                // Display-only pin; never substitute for inventory or control identity.
                .put("storageMacAddress",modeMac)
                .put("storageUsedTenthsMiB",status.storageUsedTenthsMiB));
        }
        if(op.equals("studio/modes/start")){
            final boolean cacheOnly=takeCacheOnly(b);
            final boolean renew=CachedModes.renewOption(b.remove("reverifyOnExpiry"),cacheOnly);
            final Object verifyActiveMusic=b.remove("verifyActiveMusic");
            final String slug=b.getString("preset");byte[] packet;
            AnalogClockTrace trace="analog".equals(slug) ? new AnalogClockTrace() : null;
            try{
                if(CachedModes.clockFace(slug)){
                    keys(b,"ip","selection","preset","brightness","local");JSONObject t=b.getJSONObject("local");keys(t,"year","month","day","hour","minute","second");
                    packet=CachedModes.clock(slug,number(b,"brightness",255),number(t,"year",2255),number(t,"month",12),number(t,"day",31),number(t,"hour",23),number(t,"minute",59),number(t,"second",59));
                }else{
                    keys(b,"ip","selection","preset","intensity","sensitivity");packet=CachedModes.music(slug,number(b,"intensity",255),number(b,"sensitivity",100));
                }
                // CachedModes checks the exact IP and current token; Lamp/Factory identity is separate.
                final Network bound=network;
                final Inet4Address source=modeSource;final String iface=modeInterface;
                CachedModes.Result result=modes.start(ip.getHostAddress(),b.optString("selection",""),slug,packet,verifyActiveMusic,new CachedModes.Link(){
                    public void requireLan()throws IOException{if(closed || bound==null)throw new IOException("Session closed.");WifiPeer.require(cm,bound,ip);}
                    public void requireRenewalLan()throws IOException{
                        if(closed || bound==null || source==null || !source.equals(WifiPeer.require(cm,bound,ip)) ||
                                !iface.equals(WifiPeer.link(cm,bound).getInterfaceName()))throw new IOException("Selected Wi-Fi changed.");
                    }
                    public String identity(CachedModes.Session session,TittleStatus.Reply status,long end,CachedModes.Guard current)throws IOException{
                        return modeIdentity(cm,bound,ip,status,session,end,current);
                    }
                    public CachedModes.Session open(long deadline)throws IOException{
                        return openBound(cm,bound,ip,deadline);
                    }
                },cacheOnly,trace,renew,receipt.mode);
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
        if(setup!=null)setup.log.record(LAMP_NETWORK_CHECK);
        CachedModes.Guard current=()->{
            if(setup!=null)setup.check(bound,ip);
            if(closed || !ip.equals(selected) || !b.optString("selection","").equals(controlToken) || !modes.currentAttempt(generation) || SystemClock.elapsedRealtime()>=expires)
                throw new IOException("Selection expired or changed. Probe again.");
            WifiPeer.require(cm,bound,ip);
            if(setup!=null)TittleStatus.remaining(setupEnd);
        };
        current.check();
        if(op.equals("studio/device/play") && b.has("originalSlug")){
            OriginalRequest request=OriginalRequest.parse(b);
            final TittleStatus.Reply prior=selectedStatus;
            final Inet4Address source=modeSource;
            final String iface=modeInterface;
            CachedModes.Guard guard=()->{
                if(receipt.cancelled || epoch!=discoveryEpoch)throw new OriginalPlayer.Failure("selection_changed",409,"Original selection cancelled. No retry.");
                current.check();
                if(!source.equals(WifiPeer.require(cm,bound,ip)) || !iface.equals(WifiPeer.link(cm,bound).getInterfaceName()))
                    throw new OriginalPlayer.Failure("selection_changed",409,"Selected Wi-Fi link changed. No retry.");
            };
            OriginalPlayer.Connector connect=end->{guard.check();return boundSocket(cm,bound,ip,end);};
            File root=host.getNoBackupFilesDir();if(root==null)throw new OriginalPlayer.Failure("receipt_unavailable",503,"Cannot open Original receipts. Nothing sent.");
            guard.check();
            OriginalPlayer.Result result=OriginalPlayer.play(host::asset,new OriginalSlots(root),ip.getHostAddress(),
                OriginalIdentity.selectionMac(prior,selectedMac,originalProbeMac),request.expectedMac,
                prior,request.slug,request.brightness,request.cacheOnly,request.brightnessKey,request.resumeTicket,guard,
                OriginalIdentity.playback(ip,iface,prior,android.os.Build.VERSION.SDK_INT,
                    (proc,limit)->{guard.check();return OriginalIdentity.kernel(ip.getHostAddress(),proc,limit);},connect),
                connect,receipt);
            return receipt.originalSuccess(request.slug,result);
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
            if(setup!=null)setup.track(socket);
            long connectEnd=setup==null?deadline(3500):Math.min(setupEnd,deadline(3500));
            connectBound(socket,cm,bound,ip,connectEnd);
            if(setup!=null)setup.log.record(LAMP_NETWORK_VERIFIED);
            byte[] ack=setup==null?ControlTarget.light(new ModeSocket(socket,receipt),packet,current,check):
                setup.light(new ModeSocket(socket,receipt,()->setup.markLightWrite(setupEnd))
                    .stageControlReads(receipt.pendingControls),
                    ip,b.optString("expectedMac",""),packet,current,check,setupEnd);
            current.check();return out.put("ok",true).put("lightOutcome","acknowledged").put("lightAckVerified",!TittlePackets.lightAcknowledged(ack,false)).put("responseHex",hex(ack," "));
        }
    }
}