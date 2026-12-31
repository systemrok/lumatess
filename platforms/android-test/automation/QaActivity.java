package local.lumatess.preview;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.*;
import android.widget.FrameLayout;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** No launcher, network permission, credentials, radio APIs, deep links or shipping bridge. */
public final class QaActivity extends Activity {
    static final String PAGE=QaSession.PAGE;
    final Handler main=new Handler(Looper.getMainLooper());
    private final ExecutorService queries=Executors.newSingleThreadExecutor();
    private final WeatherData directory=new WeatherData(path->getAssets().open(path));
    private QaSession session;
    WebView view;
    private JSONObject mapping;
    private String modes;
    private boolean hasFocused;
    volatile boolean closing;
    volatile org.json.JSONArray geometry;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        session=QaRunner.active;
        if (state!=null || session==null || !session.live() ||
            !"local.lumatess.automation".equals(getPackageName()) ||
            checkSelfPermission(android.Manifest.permission.INTERNET)==0) { finish(); return; }
        setRequestedOrientation("portrait".equals(QaRunner.orientation)?
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT:ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE);
        try (InputStream in=getAssets().open("studio/media-map.json")) {
            ByteArrayOutputStream out=new ByteArrayOutputStream(); byte[] buf=new byte[8192];
            for (int n;(n=in.read(buf))>0;) out.write(buf,0,n);
            mapping=new JSONObject(out.toString("UTF-8"));
        } catch(Exception e) {session.stop();finish();return;}
        try (InputStream in=getAssets().open("studio/qa-modes.json")) {
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            for(int b;(b=in.read())!=-1;)out.write(b);
            modes=out.toString("UTF-8");
        }catch(Exception e){session.stop();finish();return;}
        FrameLayout root=new FrameLayout(this);
        if(android.os.Build.VERSION.SDK_INT>=35)root.setOnApplyWindowInsetsListener((v,i)->{
            android.graphics.Insets a=i.getInsets(android.view.WindowInsets.Type.systemBars()|
                android.view.WindowInsets.Type.displayCutout()|android.view.WindowInsets.Type.ime());
            v.setPadding(a.left,a.top,a.right,a.bottom);return i;
        });
        setContentView(root);
        view=new WebView(this);root.addView(view);
        view.setKeepScreenOn(true);
        WebSettings cfg=view.getSettings();
        cfg.setAllowFileAccess(false);cfg.setAllowContentAccess(false);
        cfg.setBlockNetworkLoads(true);cfg.setDomStorageEnabled(true);cfg.setJavaScriptEnabled(true);
        view.addJavascriptInterface(new Offline(),"AndroidStudio");
        view.addJavascriptInterface(new Progress(),"QaHost");
        view.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r){
                return !r.getUrl().toString().matches(java.util.regex.Pattern.quote(PAGE)+"(?:#[a-z-]+)?");
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView w, WebResourceRequest req){
                String url=req.getUrl().toString();
                if(!session.live() || !"GET".equals(req.getMethod()))return denied();
                String key=QaSession.assetKey(url,req.isForMainFrame(),session.reload());
                if(key==null)return denied();
                String path=mapping.optString(key,"studio/"+key);
                String ext=key.substring(key.lastIndexOf('.')+1);
                String mime=ext.equals("js")?"text/javascript":ext.equals("css")?"text/css":
                    ext.equals("svg")?"image/svg+xml":ext.equals("json")?"application/json":
                    ext.equals("webp")?"image/webp":ext.equals("png")?"image/png":"text/html";
                try{return new WebResourceResponse(mime,mime.startsWith("image/")?null:"UTF-8",200,
                    "OK",Collections.singletonMap("Cache-Control","no-store"),getAssets().open(path));}
                catch(Exception ex){return denied();}
            }
            @Override public boolean onRenderProcessGone(WebView w,RenderProcessGoneDetail detail){
                session.stop();finish();return true;
            }
        });
        main.postDelayed(()->{if (!closing) {session.stop();finish();}},
            Math.max(1,session.end-android.os.SystemClock.elapsedRealtime()));
        view.loadUrl(PAGE);
    }
    private static WebResourceResponse denied(){
        return new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",null,new ByteArrayInputStream(new byte[0]));
    }
    boolean current(){return !closing && !isFinishing() && view!=null && session.live() &&
        hasWindowFocus() && PAGE.equals(String.valueOf(view.getUrl()).split("#",2)[0]);}
    final class Progress {
        @JavascriptInterface public void layout(String raw){
            try {
                if(!session.live() || !session.stage().equals("tabs") || raw.length()>2048 || geometry!=null)throw new IllegalStateException();
                org.json.JSONArray data=new org.json.JSONArray(raw);
                if(data.length()!=27)throw new IllegalArgumentException();
                for(int i=0;i<data.length();i++)if(!(data.get(i) instanceof Number) ||
                    !Double.isFinite(data.getDouble(i)) || Math.abs(data.getDouble(i))>16384)throw new IllegalArgumentException();
                geometry=data;
            }catch(Exception e){session.stop();}
        }
        @JavascriptInterface public boolean reloaded(){return session.reload();}
        @JavascriptInterface public void check(String id,boolean ok){session.report(id,ok);}
        @JavascriptInterface public void fail(){session.stop();}
    }
    final class Offline {
        @JavascriptInterface public String modeCatalog(){return modes;}
        @JavascriptInterface public String legacy(){return "{\"names\":{},\"preferred\":\"\"}";}
        @JavascriptInterface public String serverBase(){return "";}
        @JavascriptInterface public void leaveSettings(){}
        @JavascriptInterface public void request(int id,String op,String raw){
            if(!session.allow(op) || id<=0 || raw==null || raw.length()>1024){session.stop();return;}
            queries.execute(()->{
                if(!session.allow(op))return;
                try {
                    JSONObject args=new JSONObject(raw);String reply;
                    if(op.equals("interfaces"))reply="{\"interfaces\":[]}";
                    else if(op.equals("studio/weather/cities"))reply=directory.cities(args.getString("q"),args.getInt("start")).toString();
                    else reply="{\"ok\":false,\"error\":\"Offline test\"}";
                    main.post(()->{
                        if(!closing && view!=null && session.allow(op))view.evaluateJavascript(
                            "window.androidReply("+id+",JSON.parse("+JSONObject.quote(reply)+"))",null);
                    });
                }catch(Exception e){session.stop();}
            });
        }
    }
    @Override public void onWindowFocusChanged(boolean focus){
        super.onWindowFocusChanged(focus);
        if(!focus && hasFocused && !closing && session!=null)session.stop();
        hasFocused|=focus;
    }
    @Override protected void onPause(){if(session!=null && !closing)session.stop();super.onPause();}
    @Override protected void onDestroy(){
        closing=true;main.removeCallbacksAndMessages(null);queries.shutdownNow();
        if(view!=null){((FrameLayout)view.getParent()).removeView(view);view.destroy();view=null;}
        super.onDestroy();
    }
}
