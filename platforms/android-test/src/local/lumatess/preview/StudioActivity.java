package local.lumatess.preview;

import android.app.Activity;
import android.app.AlertDialog;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.*;
import android.widget.*;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** Packaged Studio on a synthetic origin, or on an explicitly confirmed server origin.
 * Only packaged scripts execute. Only the offline WebView has a device bridge. */
public final class StudioActivity extends Activity {
    private static final int AP_SETUP=41;
    private boolean awaitingAp;
    private LinearLayout layout;
    private WebView web;
    private LocalStudio local;
    private LanServer lan;
    private JSONObject media;
    private String currentBase;
    @Override public void onCreate(Bundle state){super.onCreate(state);
        layout=new LinearLayout(this);layout.setOrientation(LinearLayout.VERTICAL);
        if(android.os.Build.VERSION.SDK_INT>=35)layout.setOnApplyWindowInsetsListener((v,i)->{android.graphics.Insets a=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());v.setPadding(a.left,a.top,a.right,a.bottom);return i;});
        setContentView(layout);
        try{media=new JSONObject(new String(asset("studio/media-map.json",512*1024),StandardCharsets.UTF_8));}
        catch(Exception e){throw new IllegalStateException("Invalid packaged Lumatess media",e);}
        awaitingAp=state!=null && state.getBoolean("awaitingAp");
        if(!awaitingAp)open(ServerBase.OFFLINE);
    }
    byte[] asset(String path,int max)throws IOException {
        try(InputStream in=getAssets().open(path);ByteArrayOutputStream out=new ByteArrayOutputStream()){
            byte[] b=new byte[8192];int n;while((n=in.read(b))!=-1){if(out.size()+n>max)throw new IOException("Asset exceeds limit.");out.write(b,0,n);}return out.toByteArray();}
    }
    void confirmServer(LocalStudio sender,String value){runOnUiThread(()->{
        if(local!=sender || isFinishing())return;
        try{final String base=ServerBase.parse(value);
            new AlertDialog.Builder(this).setTitle("Use private Lumatess server?").setMessage(base+"\n\nDiscovery, settings and device actions will use this server. Standalone devices stay on this phone."+(base.startsWith("http:")?" HTTP is not encrypted. The server address must resolve to a private IPv4 address on Wi-Fi. Model settings require HTTPS.":""))
                .setNegativeButton("Cancel",null).setPositiveButton("Connect",(d,n)->{if(local==sender){getSharedPreferences("studio-connection",MODE_PRIVATE).edit().putString("base",base).apply();open(base);}}).show();
        }catch(IllegalArgumentException e){Toast.makeText(this,e.getMessage(),Toast.LENGTH_LONG).show();}
    });}
    void openApSetup(LocalStudio sender){
        if(local!=sender || awaitingAp || isFinishing() || isDestroyed())return;
        startActivityForResult(new android.content.Intent(this,ApSetupActivity.class),AP_SETUP);
        awaitingAp=true;
        dispose(); // invalidate the pre-setup WebView, probe generation, network and selection tokens
    }
    @Override protected void onSaveInstanceState(Bundle state){
        super.onSaveInstanceState(state);state.putBoolean("awaitingAp",awaitingAp);
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,android.content.Intent data){
        super.onActivityResult(requestCode,resultCode,data);
        if(requestCode==AP_SETUP && web==null && awaitingAp && !isFinishing()){
            awaitingAp=false;
            // A saved candidate needs a fresh read-only status probe. Do not infer setup success,
            // import the AP peer, replay commands or trust result extras.
            open(ServerBase.OFFLINE);
        }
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
        if(base.startsWith("http:")){lan=new LanServer(this,view,base);view.addJavascriptInterface(lan,"LumatessLanServer");}
        view.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){String u=r.getUrl().toString();return !(r.isForMainFrame() && u.startsWith(shell+"studio.html#"));}
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                String url=r.getUrl().toString();if(!url.startsWith(shell))return denied();
                String tail=url.substring(shell.length()).split("\\?",2)[0];
                if(!tail.matches("[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*"))return denied();
                if(!offline && !r.isForMainFrame() && tail.matches("api/(?:interfaces|scan|probe|saved-tittles|light|off|studio/(?:modes(?:/start)?|device/play|settings|model/(?:test|list)))")){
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
        view.loadUrl(shell+"studio.html");
    }
    private static WebResourceResponse denied(){return new WebResourceResponse("application/json","UTF-8",403,"Forbidden",null,new ByteArrayInputStream("{\"ok\":false,\"error\":\"Unavailable in this app at this address.\"}".getBytes(StandardCharsets.UTF_8)));}
    private void dispose(){if(lan!=null){lan.close();lan=null;}if(local!=null){local.close();local=null;}layout.removeAllViews();if(web!=null){web.removeJavascriptInterface("AndroidStudio");web.removeJavascriptInterface("LumatessLanServer");web.stopLoading();web.destroy();web=null;}}
    @Override protected void onDestroy(){dispose();super.onDestroy();}
    @Override public void onBackPressed(){final WebView v=web;if(v==null){super.onBackPressed();return;}
        v.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){const b=[...d.querySelectorAll('button')].find(x=>x.textContent==='Close');if(b)b.click();else d.close();return true;}if(location.hash && location.hash!=='#lamp'){location.hash='lamp';return true;}return false;})()",r->{if(web!=v || "true".equals(r))return;if(!ServerBase.OFFLINE.equals(currentBase))open(ServerBase.OFFLINE);else finish();});}
}
