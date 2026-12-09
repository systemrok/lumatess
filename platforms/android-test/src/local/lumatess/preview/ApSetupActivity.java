package local.lumatess.preview;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.content.Intent;
import android.net.*;
import android.os.*;
import android.provider.Settings;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import java.util.*;

/** Standalone, non-exported. The browser can neither see the form nor authorize its writes. */
public final class ApSetupActivity extends Activity {
    private LinearLayout panel;private ScrollView scroll;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private volatile boolean visible;private volatile int epoch;
    private ApProvision job;private String home,receipt;private boolean watch,scanning,checkingOrForm;private long homeDeadline;
    private final Runnable poll=this::findHome;
    @Override public void onCreate(Bundle state){super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        scroll=new ScrollView(this);scroll.setFillViewport(true);scroll.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        panel=new LinearLayout(this);panel.setOrientation(LinearLayout.VERTICAL);int p=(int)(20*getResources().getDisplayMetrics().density);
        panel.setPadding(p,p,p,p);scroll.addView(panel);setContentView(scroll);
        if(Build.VERSION.SDK_INT>=35)scroll.setOnApplyWindowInsetsListener((v,i)->{android.graphics.Insets b=i.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());v.setPadding(b.left,b.top,b.right,b.bottom);return i;});intro(null);
    }
    private void title(String s){panel.removeAllViews();scroll.scrollTo(0,0);TextView h=text(s);h.setTextSize(24);h.setAccessibilityHeading(true);}
    private TextView text(String s){TextView v=new TextView(this);v.setText(s);v.setTextSize(16);panel.addView(v);return v;}
    private Button button(String s,Runnable action){Button v=new Button(this);v.setAllCaps(false);v.setText(s);v.setOnClickListener(x->action.run());panel.addView(v);return v;}
    private void wifiSettings(){startActivity(new Intent(Settings.ACTION_WIFI_SETTINGS));}
    private void intro(String why){title("AP setup");
        text("Start with the Tittle you want to set up powered on nearby. Hold its power button for 5 seconds until it blinks white, release, then hold for 3 seconds until it blinks yellow. Join Tittle-AP in Android Wi-Fi settings. Stay connected even though it has no internet.");
        text("Check Wi-Fi reads the connected network name and route. Android requires precise location permission for the Wi-Fi name. No coordinates are read and nothing is sent by this check.");if(why!=null){text(why);
            button("App permissions",()->startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,android.net.Uri.fromParts("package",getPackageName(),null))));
            button("Location settings",()->startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)));}
        button("Open Wi-Fi settings",this::wifiSettings);button("Check Wi-Fi",()->{if(checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED)requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION},17);else check();});button("Close",this::finish);
    }
    @Override public void onRequestPermissionsResult(int id,String[] names,int[] result){super.onRequestPermissionsResult(id,names,result);if(id==17){if(checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED)check();else intro(checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED?"Approximate location is not enough to verify the Wi-Fi name. Choose precise location in App permissions. Nothing sent.":"Location permission was not granted. Allow precise location while using the app to check Wi-Fi. Nothing sent.");}}
    private boolean stale(int generation){return !visible||epoch!=generation||isFinishing()||isDestroyed();}
    private void check(){
        if(!visible||isFinishing()||isDestroyed()){if(!isFinishing()&&!isDestroyed())intro("Return to this screen and tap Check Wi-Fi. Nothing sent.");return;}
        int gen=++epoch;checkingOrForm=true;title("Checking Wi-Fi…");text("Waiting for Android to report the connected Wi-Fi and its route. Nothing is sent.");
        button("Cancel",()->{epoch++;checkingOrForm=false;intro(null);});
        new Thread(()->{
            try{ApWifiLink link=ApWifiLink.check(this,()->stale(gen));runOnUiThread(()->{if(!stale(gen))form(link);});}
            catch(ApNetworkCheck.Failure e){runOnUiThread(()->{if(!stale(gen)){checkingOrForm=false;intro(e.reason.message+" Nothing sent.");}});}
        },"android-ap-check").start();
    }
    private EditText input(String label,boolean password){EditText e=new EditText(this);e.setHint(label);e.setSingleLine();e.setSaveEnabled(false);e.setInputType(InputType.TYPE_CLASS_TEXT|(password?InputType.TYPE_TEXT_VARIATION_PASSWORD:InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS));panel.addView(e);return e;}
    private void form(ApWifiLink link){title("Send home Wi-Fi details");text("Enter your home 2.4 GHz network, not Tittle-AP. This device protocol sends the password without encryption. The hotspot name does not authenticate its owner. Send only if you trust the setup network.");EditText name=input("Home Wi-Fi name",false),secret=input("Home Wi-Fi password",true);
        button("Send Wi-Fi credentials",()->{if(job!=null||isFinishing())return;final String ssid=name.getText().toString(),pass=secret.getText().toString();if(!ApProvision.valid(ssid,32,false)||ssid.equals("Tittle-AP")){name.setError("Enter a home network name of up to 32 UTF-8 bytes.");return;}if(!ApProvision.valid(pass,64,true)){secret.setError("Password is not supported.");return;}
            checkingOrForm=false;secret.setText("");home=ssid;final ApProvision run=new ApProvision(link);job=run;
            title("Checking Tittle-AP and sending once…");text("Stay on Tittle-AP with this screen open. A home Wi-Fi join can take time. The app listens for up to two minutes after sending; do not send again.");button("Cancel",this::finish);
            new Thread(()->{String result=run.send(ssid,pass,()->runOnUiThread(()->{if(job!=run||isFinishing()||!run.awaitingPurple())return;title("Is the device blinking purple?");text(run.firstReplyStatus()+" No home Wi-Fi join has been reported yet. If the Tittle is blinking blue, choose Not yet and stay on Tittle-AP. Only confirm blinking purple. The app is still listening for a device report.");button("Yes, finish setup",()->{run.purple();title("Waiting for the finish reply…");});button("Not yet",()->Toast.makeText(this,"Still waiting; no finish sent by this choice.",Toast.LENGTH_SHORT).show());button("Cancel",this::finish);}));
                runOnUiThread(()->{if(job!=run||isFinishing()||isDestroyed())return;job=null;result(result,run);});},"android-ap-submit").start();
        });button("Close",this::finish);
    }
    private void result(String outcome,ApProvision run){title("AP setup result");
        receipt=run.receipt(outcome);if(run.linkIssue()!=null)receipt+=" "+run.linkIssue();
        text(receipt);
        if(run.mayHandoff(outcome)){
            text("When you return to the home Wi-Fi you entered, this screen checks which devices are visible. It does not select a Tittle or repeat setup.");
            button("Open Wi-Fi settings",this::wifiSettings);watchHome();
        }
        button("Done",this::finish);
    }
    private boolean stillHome(ApWifiObservation obs,ApWifiObservation.Radio initial){
        try{ApWifiObservation.Radio now=obs.current(home,true);return initial.net.equals(now.net)&&initial.bssid.equals(now.bssid);}catch(Exception e){return false;}
    }
    private void watchHome(){watch=true;homeDeadline=SystemClock.elapsedRealtime()+120000;handler.removeCallbacks(poll);handler.post(poll);}
    private void findHome(){
        if(!visible||!watch||scanning||isFinishing())return;scanning=true;int gen=epoch;
        new Thread(()->{
            Map<String,String[]> rows=new HashMap<>();String message;boolean confirmed=false;
            try(ApWifiObservation obs=new ApWifiObservation(this)){
                ApWifiObservation.Radio net=ApNetworkCheck.await(()->obs.current(home,true),()->stale(gen),1000);
                confirmed=true;String[] iface=WifiDiscovery.activeInterface(this);
                List<String> found=WifiDiscovery.discover(this,()->stale(gen)||!stillHome(obs,net),iface[1],rows);
                if(!stillHome(obs,net))throw new ApNetworkCheck.Failure(ApNetworkCheck.Reason.CHANGED);
                StringBuilder b=new StringBuilder();for(String ip:found){String[] row=rows.get(ip);if(row!=null)b.append("\n").append(row[0]).append(" · ").append(ip);}
                message=b.length()==0?"No Tittles reported yet.":"Tittles visible on home Wi-Fi (not selected):"+b;
            }catch(ApNetworkCheck.Failure e){message=e.reason.message;}
            catch(Exception e){message="Discovery did not confirm a Tittle.";}
            final boolean joined=confirmed;final String msg=message;
            runOnUiThread(()->{scanning=false;if(isFinishing()||isDestroyed())return;if(!visible||gen!=epoch){if(visible&&watch)handler.post(poll);return;}
                if(!joined&&SystemClock.elapsedRealtime()<homeDeadline){handler.postDelayed(poll,1800);return;}
                watch=false;title(joined?"Home Wi-Fi discovery":"Home Wi-Fi not confirmed");text(receipt);text(msg);
                text(joined?"Use Settings → Discover to remember Tittle, then choose which one to use.":"Join the home Wi-Fi you entered, then search again.");
                button("Search again",this::watchHome);button("Done",this::finish);
            });
        },"android-ap-handoff").start();
    }
    @Override protected void onResume(){super.onResume();visible=true;if(watch)handler.post(poll);}
    @Override protected void onStop(){visible=false;epoch++;handler.removeCallbacks(poll);if(job!=null)job.cancel();if(checkingOrForm){checkingOrForm=false;intro("Check Wi-Fi again after returning to the app. Nothing sent.");}super.onStop();}
    @Override public void finish(){if(job!=null)job.cancel();watch=false;super.finish();}
    @Override protected void onDestroy(){if(job!=null)job.cancel();handler.removeCallbacks(poll);super.onDestroy();}
}
