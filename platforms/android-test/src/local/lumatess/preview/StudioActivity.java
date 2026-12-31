package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.Event.*;

import android.app.Activity;
import android.app.AlertDialog;
import android.net.Uri;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import local.lumatess.preview.SetupLog.Diagnostics;
import android.os.Bundle;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Packaged Studio on a synthetic origin, or on an explicitly confirmed server origin.
 * Only packaged scripts execute. Only the offline WebView has a device bridge. */
public final class StudioActivity extends Activity {
    private static final int NATIVE_SETUP=41;
    private boolean awaitingSetup;
    private static final String RETURN_URL=ServerBase.OFFLINE+"studio.html?setupReturn=1";
    private String ticket;
    private SetupCompletion completion;
    private boolean resumed,documentStarted,documentReady,preparing,returnFocused;
    private ScrollView cover;
    private LinearLayout card;
    private LinearLayout layout;
    private WebView web;
    private LocalStudio local;
    private LanServer lan;
    private JSONObject media;
    private String currentBase;
    private boolean replyCapture;
    boolean replyCaptureEnabled(){return replyCapture;}
    @Override public void onCreate(Bundle state){super.onCreate(state);
        
        layout=new LinearLayout(this);layout.setOrientation(LinearLayout.VERTICAL);
        if(android.os.Build.VERSION.SDK_INT>=35)layout.setOnApplyWindowInsetsListener((v,i)->{android.graphics.Insets a=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());v.setPadding(a.left,a.top,a.right,a.bottom);return i;});
        setContentView(layout);
        try{media=new JSONObject(new String(asset("studio/media-map.json",512*1024),StandardCharsets.UTF_8));}
        catch(Exception e){throw new IllegalStateException("Invalid packaged Lumatess media",e);}
        awaitingSetup=state!=null && state.getBoolean("awaitingSetup");
        if(!awaitingSetup){
            if(state!=null && state.getBoolean("confirmedSetup"))showReceipt(null,"stale");
            else open(ServerBase.OFFLINE);
        }
    }
    byte[] asset(String path,int max)throws IOException {
        try(InputStream in=getAssets().open(path);ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[8192];int n;while((n=in.read(b))!=-1){if(out.size()+n>max)throw new IOException("Asset exceeds limit.");out.write(b,0,n);}return out.toByteArray();}
    }
    void confirmServer(LocalStudio sender,String value){runOnUiThread(()->{
        if(local!=sender || cover!=null || isFinishing())return;
        try{final String base=ServerBase.parse(value);
            new AlertDialog.Builder(this).setTitle("Use private Lumatess server?").setMessage(base+"\n\nDiscovery, settings and device actions will use this server. Standalone devices stay on this phone."+(base.startsWith("http:")?" HTTP is not encrypted. The server address must resolve to a private IPv4 address on Wi-Fi. Model settings require HTTPS.":""))
                .setNegativeButton("Cancel",null).setPositiveButton("Connect",(d,n)->{if(local==sender){getSharedPreferences("studio-connection",MODE_PRIVATE).edit().putString("base",base).apply();open(base);}}).show();
        }catch(IllegalArgumentException e){Toast.makeText(this,e.getMessage(),Toast.LENGTH_LONG).show();}
    });}
    void openApSetup(LocalStudio sender){openSetup(sender,ApSetupActivity.class);}
    void openSmartSetup(LocalStudio sender){openSetup(sender,SmartSetupActivity.class);}
    private void openSetup(LocalStudio sender,Class<? extends SetupScreen> screen){
        if(local!=sender || cover!=null || awaitingSetup || !hasWindowFocus() || isFinishing() || isDestroyed()){
            (screen==SmartSetupActivity.class?SetupLog.SMART:SetupLog.AP).record(ENTRY_BLOCKED);
            if(local==sender)publishSetupLog();
            return;
        }
        ticket=SetupCompletion.issue();
        startActivityForResult(new android.content.Intent(this,screen).setAction(ticket),NATIVE_SETUP);
        awaitingSetup=true;
        dispose(); // invalidate the pre-setup WebView, probe generation, network and selection tokens
    }
    @Override protected void onSaveInstanceState(Bundle state){
        super.onSaveInstanceState(state);state.putBoolean("awaitingSetup",awaitingSetup);state.putBoolean("confirmedSetup",cover!=null);
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,android.content.Intent data){
        super.onActivityResult(requestCode,resultCode,data);
        if(requestCode==NATIVE_SETUP && web==null && awaitingSetup && !isFinishing()){
            awaitingSetup=false;
            SetupCompletion result=SetupCompletion.consume(ticket);ticket=null;
            if(resultCode==RESULT_OK){
                if(result==null){showReceipt(null,"stale");return;}
                completion=result;documentStarted=documentReady=preparing=returnFocused=false;
                if(result.timedOut()){stopCompletion();return;}
                showReceipt(result,null);
                layout.postDelayed(()->{if(completion==result)stopCompletion();},result.remainingMs());
            }
            open(ServerBase.OFFLINE);
            if(completion!=null){
                web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
                web.setFocusable(false);
            }
        }
    }
    @Override protected void onResume(){super.onResume();resumed=true;beginCompletion();publishDiagnostics();}
    @Override protected void onPause(){resumed=false;stopCompletion();publishDiagnostics();super.onPause();}
    @Override public void onWindowFocusChanged(boolean focused){
        super.onWindowFocusChanged(focused);
        if(focused)beginCompletion();else if(returnFocused)stopCompletion();
    }
    private boolean live(SetupCompletion run){
        return run!=null && completion==run && !run.stale() && resumed && hasWindowFocus() &&
            !isFinishing() && !isDestroyed() && web!=null && RETURN_URL.equals(web.getUrl()) &&
            local!=null && local.completion==run && ServerBase.OFFLINE.equals(currentBase);
    }
    private void beginCompletion(){
        SetupCompletion run=completion;
        // A return can be resumed before it first gains focus. Once focused,
        // losing it revokes even a still-loading document, not just a busy one.
        if(run!=null && resumed && hasWindowFocus())returnFocused=true;
        if(!documentReady || preparing || !live(run))return;
        preparing=true;poll(run,false);
    }
    private void poll(SetupCompletion run,boolean dispatched){
        if(completion!=run)return;
        if(!live(run)){stopCompletion();return;}
        web.evaluateJavascript("window.lumatessAndroidSetup?.()",result->{
            if(completion!=run)return;
            if(!live(run)){stopCompletion();return;}
            if(!dispatched && "\"ready\"".equals(result)){
                new Thread(()->{
                    try{
                        run.prepare(getApplicationContext());
                        String json=JSONObject.quote(run.json().toString());
                        runOnUiThread(()->{
                            if(completion!=run)return;
                            if(!live(run)){stopCompletion();return;}
                            run.log.record(SAVE_CHECK);
                            // Exactly one invocation; Promise status reads never resubmit.
                            web.evaluateJavascript("window.lumatessAndroidSetup(JSON.parse("+json+"),"+run.recovery+")",ignored->poll(run,true));
                        });
                    }catch(Exception e){
                        run.log.blocked(HANDOFF_PROOF_FAILED,SmartWifi.reason(e));
                        runOnUiThread(()->{if(completion==run)stopCompletion();});
                    }
                },"setup-return-proof").start();
            }else if((!dispatched && "\"loading\"".equals(result)) || (dispatched && "\"pending\"".equals(result))){
                layout.postDelayed(()->poll(run,dispatched),120);
            }else{
                String status="stale";
                if(dispatched)for(String code:new String[]{"ok","save-failed","select-failed","lamp-not-sent","lamp-unconfirmed","recovered"}){
                    if(JSONObject.quote(code).equals(result))status=code;
                }
                if("recovered".equals(status) && (!run.recoveredSelection() || !local.recoveryTarget(run)))status="stale";
                if(run.recovery && !("recovered".equals(status) || "save-failed".equals(status) ||
                                    "select-failed".equals(status)))status="stale";
                if("ok".equals(status) && !run.acknowledged)status="stale";
                if("stale".equals(status)){stopCompletion();return;}
                recoveryReceipt="recovered".equals(status);
                if(!recoveryReceipt){completion=null;run.close();local.completion=null;}
                // The shared completion policy advances only after readback,
                // then fresh selection. A stale result proves neither step.
                if("save-failed".equals(status))run.log.record(SAVE_FAILED);
                else {
                    run.log.record(SAVE_VERIFIED);
                    if("select-failed".equals(status))run.log.record(SELECT_FAILED);
                    else {
                        run.log.record(SELECT_VERIFIED);
                        if(!run.recovery)run.log.record("ok".equals(status)?LAMP_ACKNOWLEDGED:
                                       "lamp-not-sent".equals(status)?LAMP_NOT_SENT:LAMP_UNCONFIRMED);
                    }
                }
                if(recoveryReceipt)startRecoveryLamp(run);
                else showReceipt(run,status);
            }
        });
    }
    private void cancelCompletion(){
        if(completion!=null)completion.log.record(HANDOFF_CANCELLED);
        stopCompletion();
    }
    // Losing the document discards the bridge. A failed Lamp check must
    // not discard the independently verified selection.
    private void abandonDocument(){
        stopCompletion();
        if(web!=null)dispose();
    }
    private void stopCompletion(){
        SetupCompletion run=completion;if(run==null)return;
        if(recoveryReceipt){
            if(run.timedOut())run.log.record(HANDOFF_TIMEOUT);
            finishRecovery(run,false,null);
            return;
        }
        completion=null;run.close();dispose();
        run.log.record(run.timedOut()?HANDOFF_TIMEOUT:HANDOFF_STALE);
        if(!run.recovery && !run.acknowledged)run.log.record(run.attempted?LAMP_UNCONFIRMED:LAMP_NOT_SENT);
        showReceipt(run,run.attempted?"lamp-unconfirmed":"stale");
    }
    private static final int MINT=0xff9cebd9,INK=0xff10171c,PAPER=0xff172025,
        MUTED=0xffa6b8bb,FG=0xffedf2f0,LINE=0xff354449;
    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private TextView label(String message,int size){
        TextView v=new TextView(this);v.setText(message);v.setTextSize(size);v.setTextColor(FG);
        v.setGravity(Gravity.CENTER);v.setLineSpacing(0,1.12f);v.setPadding(0,dp(8),0,dp(8));
        card.addView(v);return v;
    }
    private android.graphics.drawable.GradientDrawable surface(int color){
        android.graphics.drawable.GradientDrawable shape=new android.graphics.drawable.GradientDrawable();
        shape.setColor(color);shape.setCornerRadius(dp(14));
        if(color==PAPER)shape.setStroke(dp(1),LINE);
        return shape;
    }
    private void detail(LinearLayout details,String key,String value,boolean name){
        LinearLayout row=new LinearLayout(this);row.setScreenReaderFocusable(true);
        TextView caption=new TextView(this);caption.setText(key);caption.setTextSize(14);caption.setTextColor(MUTED);
        TextView data=new TextView(this);data.setText(value);data.setTextColor(FG);data.setTextSize(name?20:16);
        if(name)data.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        else data.setTextDirection(View.TEXT_DIRECTION_LTR);
        // Stack rather than squeeze the MAC into a narrow column at large text sizes.
        android.content.res.Configuration config=getResources().getConfiguration();
        if(name || config.screenWidthDp<360 || config.fontScale>1.15f){
            row.setOrientation(LinearLayout.VERTICAL);row.addView(caption);row.addView(data);
        }else{
            row.setGravity(Gravity.CENTER_VERTICAL);data.setGravity(Gravity.END);
            data.setPaddingRelative(dp(12),0,0,0);
            row.addView(caption);row.addView(data,new LinearLayout.LayoutParams(0,-2,1));
        }
        if(!name)row.setPadding(0,dp(8),0,0);
        details.addView(row);
    }
    // Keep the original deadline and pinned selection only while this native
    // receipt owns the screen. Closing it never starts or repeats a command.
    private boolean recoveryReceipt,checkingLamp;
    private void releaseRecovery(SetupCompletion run){
        recoveryReceipt=checkingLamp=false;completion=null;run.close();
        if(local!=null && local.completion==run)local.completion=null;
    }
    // Read-only, once per verified native Lamp. No persistent setup history or new bridge method.
    private void publishLampReads(JSONObject replies){
        try{
            if(!replyCaptureEnabled() || web==null || local==null || !ServerBase.OFFLINE.equals(currentBase) ||
               !RETURN_URL.equals(web.getUrl()))return;
            web.evaluateJavascript("if(location.href==="+JSONObject.quote(RETURN_URL)+")"+
                "window.dispatchEvent(new CustomEvent('lumatess-verified-lamp',{detail:JSON.parse("+
                JSONObject.quote(replies.toString())+")}));",null);
        }catch(RuntimeException ignored){/* Diagnostics never change the verified result. */}
    }
    private void finishRecovery(SetupCompletion run,boolean verified,JSONObject replies){
        if(!recoveryReceipt || completion!=run)return;
        boolean requested=checkingLamp;
        releaseRecovery(run); // close and synchronize with the last possible write before classifying it
        boolean acknowledged=verified && run.acknowledged;
        if(acknowledged && requested && replies!=null)publishLampReads(replies);
        if(!requested)run.log.record(RECOVERY_LAMP_SKIPPED);
        else run.log.record(acknowledged?LAMP_ACKNOWLEDGED:run.attempted?LAMP_UNCONFIRMED:LAMP_NOT_SENT);
        showReceipt(run,acknowledged?"ok":run.attempted?"lamp-unconfirmed":"lamp-not-sent");
    }
    private void startRecoveryLamp(SetupCompletion run){
        if(completion!=run || !recoveryReceipt || checkingLamp)return;
        if(!live(run) || !local.recoveryTarget(run) || !run.claimRecoveryLamp()){stopCompletion();return;}
        checkingLamp=true;run.log.record(RECOVERY_LAMP_REQUESTED);
        final LocalStudio owner=local;
        final long end=run.actionDeadline("light");
        showReceipt(run,null);
        new Thread(()->{
            JSONObject captured=null;
            try{captured=owner.checkRecoveryLamp(run,end);}
            catch(Exception failure){
                if(!run.attempted)run.log.record(System.nanoTime()>=end?LAMP_TIMEOUT:LAMP_REJECTED);
            }
            final JSONObject replies=captured;
            runOnUiThread(()->{
                if(completion!=run)return;
                finishRecovery(run,live(run) && owner==local && owner.recoveryTarget(run),replies);
            });
        },"android-recovery-lamp").start();
    }
    private void showReceipt(SetupCompletion run,String status){
        if(cover==null){
            cover=new ScrollView(this);cover.setBackgroundColor(INK);cover.setFillViewport(true);cover.setClickable(true);
            card=new LinearLayout(this);card.setOrientation(LinearLayout.VERTICAL);card.setGravity(Gravity.CENTER_VERTICAL);
            int pad=dp(22);card.setPadding(pad,pad,pad,pad);
            // This overlay is a sibling of layout, not a child of its inset padding.
            if(android.os.Build.VERSION.SDK_INT>=35)cover.setOnApplyWindowInsetsListener((v,i)->{
                android.graphics.Insets b=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
                v.setPadding(b.left,b.top,b.right,b.bottom);return i;
            });
            cover.addView(card);addContentView(cover,new ViewGroup.LayoutParams(-1,-1));
        }
        card.removeAllViews();cover.scrollTo(0,0);
        // A saved setup can still have a selection or Lamp warning. Only a
        // matching first-light ACK earns the checkmark and expected glow.
        if(run!=null){
            TextView phase=label(run.log==SetupLog.SMART?"Smart setup · 5 of 5":"AP setup · 6 of 6",14);
            phase.setTextColor(MINT);
        }
        boolean success=run!=null && "ok".equals(status) && run.acknowledged;
        boolean saved=success || (run!=null && ("select-failed".equals(status) ||
            "lamp-not-sent".equals(status) || "lamp-unconfirmed".equals(status)));
        if(saved){
            ImageView image=new ImageView(this);
            image.setImageBitmap(WaterfallView.receiptImage(success));
            image.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            image.setScaleType(ImageView.ScaleType.FIT_CENTER);
            card.addView(image,new LinearLayout.LayoutParams(-1,dp(130)));
        }
        if(success){
            TextView check=label("✓",42);check.setTextColor(MINT);
            check.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        }
        String title=status==null?"Finishing setup…":success?"Setup complete":"Setup confirmed";
        if(run==null)title="Check your Tittle";
        else if(run.recovery)title=status==null?"Verifying your Tittle…":success?"Tittle connected and ready":"Check your Tittle";
        if(checkingLamp)title="Checking the Lamp…";
        TextView heading=label(title,26);heading.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        heading.setAccessibilityHeading(true);heading.setFocusableInTouchMode(true);heading.requestFocus();
        cover.setAccessibilityPaneTitle(title);
        if(status==null){
            ProgressBar progress=new ProgressBar(this,null,android.R.attr.progressBarStyleHorizontal);
            progress.setIndeterminate(true);progress.setContentDescription(title);
            progress.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(MINT));
            card.addView(progress,new LinearLayout.LayoutParams(-1,-2));
        }
        if(run!=null){
            SmartPolicy.Device d=run.device;
            LinearLayout details=new LinearLayout(this);details.setOrientation(LinearLayout.VERTICAL);
            details.setBackground(surface(PAPER));details.setPadding(dp(14),dp(14),dp(14),dp(14));
            detail(details,"Tittle name",d.name,true);
            detail(details,"IP address",d.address,false);
            detail(details,"MAC address",d.mac.toUpperCase(Locale.ROOT),false);
            detail(details,"Firmware",d.firmware,false);
            LinearLayout.LayoutParams box=new LinearLayout.LayoutParams(-1,-2);
            box.setMargins(0,dp(8),0,dp(8));card.addView(details,box);
        }
        String message;
        if(checkingLamp)message="Checking the selected Tittle…";
        else if(run!=null && run.recovery && status==null)message="Checking your Tittle on your home Wi-Fi. Please wait.";
        else if(status==null)message="Your Tittle confirmed setup. Please wait.";
        else if(success)message="Your Tittle should now glow green.";
        else switch(status){
            case "save-failed":message="We couldn’t save your Tittle. Use Discover in Settings to add it. Don’t repeat setup.";break;
            case "select-failed":message="Your Tittle is saved but couldn’t be selected. No Lamp command was sent. Use Probe and select in Settings.";break;
            case "lamp-not-sent":message="Your Tittle is selected, but the connection changed before the Lamp command was sent.";break;
            case "lamp-unconfirmed":message="The Lamp command wasn’t confirmed. Check your Tittle. Nothing was resent.";break;
            default:message="The connection check didn’t finish. Check your Tittle in Settings. Don’t repeat setup.";
        }
        TextView note=label("",16);note.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        if(status!=null && !success){
            note.setBackground(surface(PAPER));note.setPadding(dp(14),dp(12),dp(14),dp(12));
            note.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);note.setGravity(Gravity.START);
        }else note.setTextColor(success?MINT:MUTED);
        note.setText(message);
        Button action=new Button(this);action.setText(status==null?"Cancel":"Done");action.setAllCaps(false);
        action.setFilterTouchesWhenObscured(true);action.setTextSize(16);action.setMinHeight(dp(50));
        action.setTextColor(status==null?MINT:INK);
        action.setBackground(new android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(status==null?0x409cebd9:0x4010171c),
            surface(status==null?PAPER:MINT),null));
        action.setOnClickListener(v->{if(action.getParent()==card){if(status==null)cancelCompletion();else done();}});
        LinearLayout.LayoutParams button=new LinearLayout.LayoutParams(-1,-2);button.topMargin=dp(12);
        card.addView(action,button);
    }
    // Passive diagnostics: no callbacks, route changes, or dependencies on setup or control decisions.
    // The history owns only bounded, projected strings. View numbers are main-thread local.
    private static final Diagnostics observations=new Diagnostics();
    private static int standaloneViews;
    private int viewNumber;
    private JSONObject lastDiagnostics;

    private static Diagnostics.Transport transport(NetworkCapabilities caps){
        if(caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN))return Diagnostics.Transport.vpn;
        if(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))return Diagnostics.Transport.wifi;
        if(caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR))return Diagnostics.Transport.cellular;
        if(caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))return Diagnostics.Transport.ethernet;
        if(caps.hasTransport(NetworkCapabilities.TRANSPORT_BLUETOOTH))return Diagnostics.Transport.bluetooth;
        return Diagnostics.Transport.other;
    }
    @SuppressWarnings("deprecation")
    static String sampleNetwork(Context context){
        Diagnostics.Link link=new Diagnostics.Link();
        WifiManager wifi=null;
        try{
            wifi=context.getApplicationContext().getSystemService(WifiManager.class);
            link.enabled=wifi.isWifiEnabled();
        }catch(RuntimeException ignored){}
        try{
            ConnectivityManager cm=context.getSystemService(ConnectivityManager.class);
            Network active=cm.getActiveNetwork();
            NetworkCapabilities direct=active==null?null:cm.getNetworkCapabilities(active);
            if(active==null)link.transport=Diagnostics.Transport.none;
            if(direct!=null){
                link.transport=transport(direct);
                link.validated=direct.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
            }
            // The default can be cellular or a VPN while a local-only hotspot is connected.
            boolean unknown=active!=null && direct==null;
            boolean vpn=link.transport==Diagnostics.Transport.vpn;
            Network selected=null;
            NetworkCapabilities radio=null;
            int count=0;
            for(Network n:cm.getAllNetworks()){
                NetworkCapabilities caps=n.equals(active)?direct:cm.getNetworkCapabilities(n);
                if(caps==null){unknown=true;continue;}
                if(caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)){vpn=true;continue;}
                if(!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_WIFI_P2P))continue;
                android.net.NetworkInfo state=cm.getNetworkInfo(n);
                if(state==null){unknown=true;continue;}
                if(!state.isConnected())continue;
                count++;
                if(selected==null || n.equals(active)){selected=n;radio=caps;}
            }
            if(vpn || !unknown)link.vpn=vpn;
            if(count>0 || !unknown)link.connected=count>0;
            // Never mix measurements from different associations. Prefer the default,
            // otherwise use only a single observed Wi-Fi link.
            if(selected!=null && (selected.equals(active) || count==1 && !unknown)){
                link.wifiValidated=radio.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                LinkProperties properties=cm.getLinkProperties(selected);
                if(properties!=null)for(LinkAddress address:properties.getLinkAddresses()){
                    if(address.getAddress() instanceof java.net.Inet4Address){link.prefix=address.getPrefixLength();break;}
                }
                try{
                    Object info=Build.VERSION.SDK_INT>=29?radio.getTransportInfo():null;
                    if(!(info instanceof WifiInfo) && wifi!=null && count==1 && !unknown)info=wifi.getConnectionInfo();
                    if(info instanceof WifiInfo){
                        link.frequency=((WifiInfo)info).getFrequency();
                        link.rssi=((WifiInfo)info).getRssi();
                    }
                }catch(RuntimeException ignored){}
            }
            if(!unknown && java.util.Objects.equals(active,cm.getActiveNetwork()))
                observations.observe(link,System.currentTimeMillis());
        }catch(RuntimeException ignored){} // Partial observations never imply a disconnect.
        return link.text();
    }

    private static void field(JSONObject out,String key,java.util.function.Supplier<String> read){
        try{
            String value=Diagnostics.clean(read.get());
            if(!value.isEmpty())out.put(key,value);
        }catch(Exception ignored){} // Optional OS data can be unavailable independently.
    }
    private String permission(String name){
        return checkSelfPermission(name)==android.content.pm.PackageManager.PERMISSION_GRANTED?"yes":"no";
    }
    private String flag(java.util.function.BooleanSupplier read){
        try{return read.getAsBoolean()?"yes":"no";}catch(RuntimeException ignored){return "?";}
    }
    @SuppressWarnings("deprecation")
    private JSONObject diagnostics()throws org.json.JSONException {
        JSONObject out=new JSONObject();
        field(out,"Device",()->Build.MANUFACTURER+" "+Build.MODEL);
        field(out,"OS",()->"Android "+Build.VERSION.RELEASE+" (API "+Build.VERSION.SDK_INT+")");
        field(out,"OS build",()->Build.ID);
        field(out,"Security",()->Build.VERSION.SECURITY_PATCH);
        field(out,"Architecture",()->String.join(", ",Build.SUPPORTED_ABIS));
        field(out,"Runtime",()->{
            android.content.pm.PackageInfo provider=WebView.getCurrentWebViewPackage();
            return provider==null?null:"WebView "+provider.packageName+" "+provider.versionName;
        });
        field(out,"Display",()->{
            Display.Mode mode=getWindowManager().getDefaultDisplay().getMode();
            android.util.DisplayMetrics metrics=getResources().getDisplayMetrics();
            return mode.getPhysicalWidth()+"x"+mode.getPhysicalHeight()+" px, "+metrics.densityDpi+" dpi, "+metrics.density+"x";
        });
        field(out,"Permissions",()->"precise="+permission(android.Manifest.permission.ACCESS_FINE_LOCATION)+
            " coarse="+permission(android.Manifest.permission.ACCESS_COARSE_LOCATION)+
            " location services="+flag(()->getSystemService(android.location.LocationManager.class).isLocationEnabled())+
            " nearby Wi-Fi="+(Build.VERSION.SDK_INT>=33?permission(android.Manifest.permission.NEARBY_WIFI_DEVICES):"n/a")+
            " network state="+permission(android.Manifest.permission.ACCESS_NETWORK_STATE)+
            " Wi-Fi state="+permission(android.Manifest.permission.ACCESS_WIFI_STATE));
        field(out,"Power",()->"battery saver="+flag(()->getSystemService(android.os.PowerManager.class).isPowerSaveMode())+
            " background restricted="+flag(()->getSystemService(android.app.ActivityManager.class).isBackgroundRestricted())+
            " battery optimization exempt="+flag(()->getSystemService(android.os.PowerManager.class).isIgnoringBatteryOptimizations(getPackageName())));
        field(out,"Capabilities",()->"Wi-Fi hardware="+flag(()->getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_WIFI)));
        field(out,"Network",()->sampleNetwork(this));
        org.json.JSONArray changes=new org.json.JSONArray();
        for(Diagnostics.Change row:observations.history())
            changes.put(new JSONObject().put("time",row.time).put("value",row.value));
        return out.put("changes",changes);
    }
    private void publishDiagnostics(){
        try{
            if(web==null || local==null || !ServerBase.OFFLINE.equals(currentBase))return;
            if(!logDocument(ServerBase.OFFLINE,web.getUrl()))return;
            // On pause update just the lifecycle label, without querying anything in background.
            if(resumed)lastDiagnostics=diagnostics();
            JSONObject out=lastDiagnostics;
            if(out==null)return;
            field(out,"Session",()->Diagnostics.session(viewNumber,resumed));
            web.evaluateJavascript(Diagnostics.script(ServerBase.OFFLINE+"studio.html",RETURN_URL,out.toString()),null);
        }catch(Exception ignored){}
    }

    // The original WebView was destroyed at setup entry. Push a read-only
    // snapshot to the replacement, never a new callable bridge or URL.
    private void publishSetupLog(){
        if(web==null || local==null || !ServerBase.OFFLINE.equals(currentBase))return;
        try{
            String url=web.getUrl();
            if(url==null || !url.startsWith(ServerBase.OFFLINE+"studio.html"))return;
            String snapshot=JSONObject.quote(SetupLog.snapshot());
            web.evaluateJavascript("window.lumatessSetupLog="+snapshot+";window.dispatchEvent(new Event('lumatess-setup-log'))",null);
            // Let the existing document-ready and handoff callbacks finish first.
            WebView owner=web;
            owner.post(()->{if(web==owner)publishDiagnostics();});
        }catch(RuntimeException ignored){}
    }
    private void done(){
        if(recoveryReceipt){completion.log.record(RECOVERY_LAMP_SKIPPED);releaseRecovery(completion);}
        ((ViewGroup)cover.getParent()).removeView(cover);cover=null;card=null;
        if(web==null)open(ServerBase.OFFLINE);
        else{
            web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
            // setFocusable(false) also clears touch-mode focus. Restore both
            // without opening the keyboard until the user taps an input.
            web.setFocusableInTouchMode(true);
            publishSetupLog();
            // Retire the one-time query before ordinary fragment navigation.
            web.evaluateJavascript("history.replaceState(null,'','/studio.html#lamp')",null);
        }
    }
    private boolean logDocument(String shell,String url){
        if(url==null)return false;
        String path=url.split("#",2)[0];
        return path.equals(shell+"studio.html") || (ServerBase.OFFLINE.equals(shell) && path.equals(RETURN_URL));
    }

    private void open(final String base){
        dispose();currentBase=base;final String shell=ServerBase.shell(base);final boolean offline=ServerBase.OFFLINE.equals(base);
        if(!offline){Button leave=new Button(this);leave.setAllCaps(false);leave.setText("Server: "+Uri.parse(base).getAuthority()+" · Return to standalone");leave.setOnClickListener(v->open(ServerBase.OFFLINE));layout.addView(leave);}
        final WebView view=new WebView(this);web=view;layout.addView(view,new LinearLayout.LayoutParams(-1,0,1));
        WebSettings s=view.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);s.setSaveFormData(false);view.setSaveEnabled(false);s.setAllowFileAccess(false);s.setAllowContentAccess(false);s.setAllowUniversalAccessFromFileURLs(false);s.setAllowFileAccessFromFileURLs(false);s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);s.setGeolocationEnabled(false);s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        // shouldInterceptRequest handles the synthetic HTTPS origin; reject every miss.
        // setBlockNetworkLoads(true) also blocks intercepted HTTPS on some WebViews.
        WebView.setWebContentsDebuggingEnabled(false);view.setWebChromeClient(new WebChromeClient());
        if(offline){local=new LocalStudio(this,view);view.addJavascriptInterface(local,"AndroidStudio");}
        if(offline)local.completion=completion;
        lastDiagnostics=null;
        if(offline)viewNumber=++standaloneViews;
        if(base.startsWith("http:")){lan=new LanServer(this,view,base);view.addJavascriptInterface(lan,"LumatessLanServer");}
        view.setWebViewClient(new WebViewClient(){
            @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail){
                if(web!=v)return true;
                if(cover==null)return false; // Preserve the normal shell's platform handling.
                // No calls into the lost renderer and no reload/replay of the handoff.
                web=null;
                if(completion!=null)stopCompletion();
                if(local!=null || lan!=null)dispose();
                v.destroy();return true;
            }
            @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){
                if(web!=v || completion==null)return;
                if(documentStarted || !RETURN_URL.equals(url)){abandonDocument();return;}
                documentStarted=true;
            }
            @Override public void onPageFinished(WebView v,String url){
                
                if(offline && web==v)publishSetupLog();
                if(web!=v || completion==null)return;
                if(!documentStarted || !RETURN_URL.equals(url)){abandonDocument();return;}
                documentReady=true;beginCompletion();
            }
            @Override public void doUpdateVisitedHistory(WebView v,String url,boolean reload){
                if(web==v && completion!=null && (reload || !RETURN_URL.equals(url)))abandonDocument();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){
                if(web==v && completion!=null){abandonDocument();return true;}
                String u=r.getUrl().toString();return !(r.isForMainFrame() && u.startsWith(shell+"studio.html#"));}
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                String url=r.getUrl().toString();if(!url.startsWith(shell))return denied();
                String tail=url.substring(shell.length()).split("\\?",2)[0];
                if(!tail.matches("[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*"))return denied();
                boolean rename=url.equals(shell+"api/rename") && r.getMethod().equals("POST");
                if(!offline && !r.isForMainFrame() && (rename || tail.matches("api/(?:interfaces|scan|probe|saved-tittles|light|off|studio/(?:modes(?:/start)?|device/play|settings|model/(?:test|list)))"))){
                    if(tail.equals("api/saved-tittles") && !r.getMethod().matches("GET|POST|DELETE"))return denied();
                    if(base.startsWith("http:"))return denied(); // Only the pinned JSON adapter may contact HTTP servers.
                    return null; // Real same-origin request: browser Origin, server policy, no native privileges.
                }
                if(!r.getMethod().equals("GET") || (r.isForMainFrame() && !tail.equals("studio.html")))return denied();
                String path=media.optString(tail,"studio/"+tail);
                try{InputStream in=getAssets().open(path);String ext=tail.substring(tail.lastIndexOf('.')+1);
                    String mime=ext.equals("js")?"text/javascript":ext.equals("css")?"text/css":ext.equals("svg")?"image/svg+xml":ext.equals("json")?"application/json":ext.equals("webp")?"image/webp":ext.equals("png")?"image/png":"text/html";
                    return new WebResourceResponse(mime,ext.equals("webp") || ext.equals("png")?null:"UTF-8",200,"OK",java.util.Collections.singletonMap("Cache-Control","no-store"),in);
                }catch(IOException e){return denied();}
            }
        });
        view.loadUrl(offline && completion!=null?RETURN_URL:shell+"studio.html");
    }
    private static WebResourceResponse denied(){return new WebResourceResponse("application/json","UTF-8",403,"Forbidden",null,new ByteArrayInputStream("{\"ok\":false,\"error\":\"Unavailable in this app at this address.\"}".getBytes(StandardCharsets.UTF_8)));}
    private void dispose(){if(lan!=null){lan.close();lan=null;}if(local!=null){local.close();local=null;}layout.removeAllViews();if(web!=null){web.removeJavascriptInterface("AndroidStudio");web.removeJavascriptInterface("LumatessLanServer");web.stopLoading();web.destroy();web=null;}}
    @Override protected void onDestroy(){
        SetupCompletion.consume(ticket);
        if(completion!=null){completion.close();completion=null;}
        dispose();super.onDestroy();
    }
    @Override public void onBackPressed(){
        if(cover!=null){if(completion!=null)cancelCompletion();else done();return;}
        final WebView v=web;if(v==null){super.onBackPressed();return;}
        v.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){const b=[...d.querySelectorAll('button')].find(x=>x.textContent==='Close');if(b)b.click();else d.close();return true;}if(location.hash && location.hash!=='#lamp'){location.hash='lamp';return true;}return false;})()",r->{if(web!=v || "true".equals(r))return;if(!ServerBase.OFFLINE.equals(currentBase))open(ServerBase.OFFLINE);else finish();});}
}