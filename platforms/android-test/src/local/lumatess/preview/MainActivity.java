package local.lumatess.preview;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.*;
import android.widget.*;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.nio.charset.StandardCharsets;

public final class MainActivity extends Activity {
    private static final String INDEX="file:///android_asset/gallery/index.html";
    private static final String PREFS="saved-devices-v1";
    private static final int PAPER=0xff10171c, FG=0xffeef6f4, MUTED=0xffa8bcb9, ACCENT=0xff84edc8;
    private static final int CONTROL=0, LIBRARY=1, DEVICE=2;
    private WebView gallery; private View device, control; private Button libTab, deviceTab, controlTab;
    private int tab=CONTROL; private volatile boolean playing;
    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private Button tabButton(String label){Button b=new Button(this, null,android.R.attr.borderlessButtonStyle);b.setAllCaps(false);b.setText(label);b.setTextSize(15);b.setMinWidth(dp(68));return b;}
    @Override public void onCreate(Bundle state){super.onCreate(state);
        LinearLayout layout=new LinearLayout(this);layout.setOrientation(LinearLayout.VERTICAL);layout.setBackgroundColor(PAPER);
        if(android.os.Build.VERSION.SDK_INT>=35){layout.setOnApplyWindowInsetsListener((v,i)->{android.graphics.Insets a=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());v.setPadding(a.left,a.top,a.right,a.bottom);return i;});}
        setContentView(layout);LinearLayout bar=new LinearLayout(this);bar.setGravity(Gravity.CENTER_VERTICAL);bar.setPadding(dp(12),0,dp(4),0);layout.addView(bar,-1,dp(58));
        ImageView mark=new ImageView(this);mark.setImageResource(getApplicationInfo().icon);bar.addView(mark,dp(32),dp(32));TextView title=new TextView(this);title.setPadding(dp(6),0,0,0);title.setText("Lumatess");title.setTextSize(21);title.setTypeface(Typeface.DEFAULT,Typeface.BOLD);title.setTextColor(FG);bar.addView(title,new LinearLayout.LayoutParams(0,-2,1));
        controlTab=tabButton("Control");bar.addView(controlTab);
        libTab=tabButton("Library");bar.addView(libTab);
        deviceTab=tabButton("Device");bar.addView(deviceTab);
        FrameLayout body=new FrameLayout(this);layout.addView(body,new LinearLayout.LayoutParams(-1,0,1));gallery=new WebView(this);gallery.setBackgroundColor(PAPER);
        WebSettings w=gallery.getSettings();w.setJavaScriptEnabled(true);w.setAllowFileAccess(false);w.setAllowContentAccess(false);w.setAllowFileAccessFromFileURLs(false);w.setAllowUniversalAccessFromFileURLs(false);w.setBlockNetworkLoads(true);w.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);w.setGeolocationEnabled(false);w.setDomStorageEnabled(false);WebView.setWebContentsDebuggingEnabled(false);
        gallery.addJavascriptInterface(new Bridge(),"LumatessAndroid");
        gallery.setWebViewClient(new WebViewClient(){@Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest r){return true;}@Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){String u=r.getUrl().toString();if(!u.startsWith("file:///android_asset/gallery/")||u.contains("..")||u.contains("%"))return new WebResourceResponse("text/plain","utf-8",new java.io.ByteArrayInputStream(new byte[0]));return null;}});
        body.addView(gallery);device=DevicePanel.create(this);body.addView(device);control=ControlPanel.create(this);body.addView(control);
        controlTab.setOnClickListener(v->select(CONTROL));libTab.setOnClickListener(v->select(LIBRARY));deviceTab.setOnClickListener(v->select(DEVICE));
        select(CONTROL);gallery.loadUrl(INDEX);
    }
    private void select(int next){
        if(tab==LIBRARY && next!=LIBRARY)gallery.evaluateJavascript("window.closeGalleryDetail && window.closeGalleryDetail()",null);
        tab=next;gallery.setVisibility(next==LIBRARY?View.VISIBLE:View.GONE);device.setVisibility(next==DEVICE?View.VISIBLE:View.GONE);control.setVisibility(next==CONTROL?View.VISIBLE:View.GONE);
        Button[] tabs={controlTab,libTab,deviceTab};for(int i=0;i<tabs.length;i++){tabs[i].setSelected(i==next);tabs[i].setTextColor(i==next?ACCENT:MUTED);}}
    void openLibrary(){ select(LIBRARY); }
    @Override public void onBackPressed(){
        if(tab==CONTROL){finish();return;}
        if(tab==DEVICE){select(CONTROL);return;}
        gallery.evaluateJavascript("Boolean(window.closeGalleryDetail && window.closeGalleryDetail())",result->{
            if(tab==LIBRARY && !"true".equals(result))select(CONTROL);
        });
    }
    @Override protected void onDestroy(){((android.view.ViewGroup)gallery.getParent()).removeView(gallery);gallery.destroy();super.onDestroy();}

    private final class Bridge {
        @JavascriptInterface public void play(String kind, String key) { runOnUiThread(() -> startPlay(kind, key)); }
    }

    private void startPlay(String kind, String key) {
        if (playing) { report(key, false, "Another animation is still being sent."); return; }
        if (!"factory".equals(kind) && !"originals".equals(kind)) { report(key, false, "Unknown library."); return; }
        String host = getSharedPreferences(PREFS, MODE_PRIVATE).getString("preferred", null);
        if (host == null) { report(key, false, "Select and verify a device in the Device tab first."); select(DEVICE); return; }
        final Inet4Address target;
        try { target = TittleStatus.privateIP(host); }
        catch (IOException invalid) { report(key, false, "The saved device address is invalid."); return; }
        final JSONObject row;
        final byte[] payload;
        try {
            row = catalogRow(kind, key);
            if (!row.has("animationId")) throw new IOException("This entry is preview-only; Originals need slot approval in Lumatess.");
            byte[] data = readAsset("gallery/" + row.getString("binary"), 64 * 1024);
            if (row.optBoolean("frames", false)) data = TittleLink.encodeFrames(data, row.getInt("frameCount"));
            payload = data;
        } catch (Exception error) {
            report(key, false, error.getMessage() == null ? "The animation could not be read." : error.getMessage());
            return;
        }
        playing = true;
        report(key, true, "Sending…");
        new Thread(() -> {
            boolean ok = true;
            String message;
            try { message = TittleLink.play(MainActivity.this, target, row, payload); }
            catch (Exception error) { ok = false; message = "Not sent: " + (error.getMessage() == null ? "device error." : error.getMessage()); }
            final boolean success = ok;
            final String result = message;
            runOnUiThread(() -> { playing = false; report(key, success, result); });
        }, "tittle-play").start();
    }

    private JSONObject catalogRow(String kind, String key) throws Exception {
        String text = new String(readAsset("gallery/catalog.js", 4 * 1024 * 1024), StandardCharsets.UTF_8);
        String prefix = "window.LUMATESS_CATALOG=";
        int end = text.lastIndexOf(';');
        if (!text.startsWith(prefix) || end < prefix.length()) throw new IOException("The library catalog is unreadable.");
        JSONArray rows = new JSONObject(text.substring(prefix.length(), end)).getJSONArray(kind);
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            if (key.equals(row.optString("key"))) return row;
        }
        throw new IOException("Unknown animation.");
    }

    private byte[] readAsset(String path, int max) throws IOException {
        InputStream input = getAssets().open(path);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int total = 0, read;
            while ((read = input.read(buffer)) > 0) {
                total += read;
                if (total > max) throw new IOException("Asset is too large.");
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        } finally { input.close(); }
    }

    private void report(String key, boolean ok, String message) {
        gallery.evaluateJavascript("window.lumatessPlayResult && window.lumatessPlayResult(" + JSONObject.quote(key) + "," + ok + "," + JSONObject.quote(message) + ")", null);
        if (!ok) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }
}
