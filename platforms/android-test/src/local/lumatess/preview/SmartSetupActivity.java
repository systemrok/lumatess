package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.SMART;
import static local.lumatess.preview.SetupLog.Event.*;

import android.Manifest;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.WindowManager;
import android.widget.EditText;
import java.io.IOException;

/** Foreground-only. Only a verified peer can pass to the standalone shell. */
public final class SmartSetupActivity extends SetupScreen {
    private static final int PERMISSION=21;
    private volatile int generation;
    private boolean visible,checkOnReturn,submitted,checking;
    private SmartWifi choice;
    private SmartProvision job;
    private SmartPolicy.Outcome outcome;

    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        SMART.record(state==null?ENTRY_OPEN:ENTRY_RESTORED);
        Object retained=getLastNonConfigurationInstance();
        if(retained instanceof SmartPolicy.Outcome)outcome=(SmartPolicy.Outcome)retained;
        else if(state!=null)outcome=SmartPolicy.restore(state.getString("terminal"),state.getBoolean("submitted"));
        submitted=outcome!=null;
        if(submitted)result(outcome,null);
        else {intro(null);checkOnReturn=permitted();}
    }
    @Override public Object onRetainNonConfigurationInstance(){
        return job!=null?job.terminal():outcome;
    }
    @Override protected void onSaveInstanceState(Bundle state){
        super.onSaveInstanceState(state);
        // A finished worker may still have its result queued on the UI thread.
        if(job!=null && job.terminal()!=null)outcome=job.terminal();
        if(outcome!=null)state.putString("terminal",outcome.name());
        else state.putBoolean("submitted",submitted);
    }
    private void intro(String issue){
        step(1);title("Your Wi-Fi");
        text(issue==null?"Check your 2.4 GHz network details before starting setup on your Tittle.":issue+" Nothing sent.");
        button(issue==null?"Check Wi-Fi":"Retry",()->{
            if(permitted())check();
            else {
                SMART.record(PERMISSION_REQUESTED);
                requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION},PERMISSION);
            }
        });
        if(issue!=null){
            if(permitted())button("Wi-Fi settings",()->settings(new Intent(Settings.ACTION_WIFI_SETTINGS)));
            button("App permissions",()->settings(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.fromParts("package",getPackageName(),null))));
            button("Location settings",()->settings(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)));
        }
        button("Cancel",this::finish);
    }
    private void settings(Intent intent){
        try{SMART.record(SETTINGS_OPEN);checkOnReturn=true;startActivity(intent);}catch(ActivityNotFoundException | SecurityException e){checkOnReturn=false;SMART.record(SETTINGS_UNAVAILABLE);intro("Open Android settings manually, then return here.");}
    }
    private boolean permitted(){return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED;}
    private boolean wifiPermission(){
        if(permitted())return true;
        SMART.record(PERMISSION_DENIED);stopWork();clearDraft();
        intro("Allow precise location to check Wi-Fi.");return false;
    }
    @Override public void onRequestPermissionsResult(int id,String[] names,int[] results){
        super.onRequestPermissionsResult(id,names,results);
        if(id!=PERMISSION || submitted || isFinishing())return;
        if(!permitted()){SMART.record(PERMISSION_DENIED);intro("Allow precise location while using the app to check Wi-Fi.");}
        else if(visible)check();else checkOnReturn=true;
    }
    private void check(){
        if(checking || submitted || !visible || isFinishing())return;
        SMART.record(PERMISSION_GRANTED);SMART.record(WIFI_CHECK);
        checking=true;
        final int token=++generation;
        busy("Checking Wi-Fi…");button("Cancel",this::finish);
        new Thread(()->{
            try {
                SmartWifi wifi=SmartWifi.openSmart(this,()->generation!=token);
                runOnUiThread(()->{
                    if(token!=generation || !visible || isFinishing()){wifi.close();return;}
                    checking=false;choice=wifi;
                    form(wifi);
                });
            } catch(IOException|RuntimeException e){
                SMART.blocked(WIFI_BLOCKED,SmartWifi.reason(e));
                String message=e instanceof ApNetworkCheck.Failure?e.getMessage():"Check that home Wi-Fi is active with a single direct connection.";
                runOnUiThread(()->{if(token==generation && !isFinishing()){checking=false;intro(message);}});
            }
        },"smart-wifi-check").start();
    }
    private static final class RadioEntry implements TextWatcher {
        private final EditText radio;
        private boolean changing,rejectedRadioEdit,edited;
        private Runnable onEdit;
        private String previous;
        private int start,end,cursor,added;

        RadioEntry(EditText radio){
            this.radio=radio;
            radio.setHint("Enter the 2.4 GHz BSSID");
        }
        @Override public void beforeTextChanged(CharSequence s,int at,int count,int after){
            if(changing)return;
            previous=s.toString();start=at;end=at+count;added=after;
            cursor=radio.getSelectionStart()==radio.getSelectionEnd()?radio.getSelectionStart():-1;
        }
        @Override public void onTextChanged(CharSequence s,int at,int before,int count){}
        @Override public void afterTextChanged(Editable value){
            if(changing)return;
            changing=true;edited=true;
            try{
                BssidFormat edit=added>64?null:BssidFormat.edit(previous,start,end,value.subSequence(start,start+added),cursor);
                rejectedRadioEdit=edit==null;
                String text=edit==null?previous:edit.text;
                int caret=edit==null?(cursor<0?start:cursor):edit.caret;
                if(!text.contentEquals(value)){
                    android.view.inputmethod.BaseInputConnection.removeComposingSpans(value);
                    value.replace(0,value.length(),text);
                }
                radio.setSelection(Math.min(value.length(),caret));
                if(rejectedRadioEdit)showError();else radio.setError(null);
                if(onEdit!=null)onEdit.run();
            }finally{changing=false;}
        }
        private void showError(){radio.setError("Enter 12 digits using 0–9 and A–F. Colons are added automatically.");}
        void suggest(String value){radio.setText(value);edited=false;}
        boolean accepted(){
            if(rejectedRadioEdit)showError();
            return !rejectedRadioEdit;
        }
    }
    private void form(SmartWifi wifi){
        if(choice!=wifi || submitted || !visible)return;
        beginDraft();
        if(!draftLive())return;
        step(1);title("Your Wi-Fi");
        android.widget.TextView status=text("Check your 2.4 GHz network details before starting setup on your Tittle.");
        button("Check Wi-Fi",()->refresh(wifi,status,null));
        EditText name=input("Wi-Fi name (SSID)",false);
        name.setHint("Enter your Wi-Fi name");
        name.setText(draftSsid!=null?draftSsid:wifi.ssid);
        EditText secret=input("Wi-Fi password",true);
        restoreDraft(secret);
        warning();
        button("Continue",()->{
            if(!visible || !hasWindowFocus() || submitted || checking || choice!=wifi || !draftLive())return;
            if(!wifiPermission())return;
            String ssid=name.getText().toString();
            if(!SmartEncoding.ssidText(ssid) || "Tittle-AP".equals(ssid) || !wifi.ssid.isEmpty() && !wifi.ssid.equals(ssid)){
                SMART.record(INPUT_NETWORK_INVALID);
                name.setError(wifi.ssid.isEmpty()?"Enter your home Wi-Fi name (1–32 UTF-8 bytes), not Tittle-AP.":
                    "Use the same Wi-Fi name as your current connection.");return;
            }
            if(!SmartEncoding.validPassword(secret.getText().toString())){
                SMART.record(INPUT_SECRET_INVALID);secret.setError("Use 8–63 UTF-8 bytes, or leave blank for an open network.");return;
            }
            stageDraft(ssid,null,secret);
            accessPoint(wifi);
        });
        button("Cancel",this::finish);
    }
    private void accessPoint(SmartWifi wifi){
        if(!visible || checking || choice!=wifi || submitted || !draftLive())return;
        step(2);title("Select an access point");
        if(!SmartPolicy.crossBand(wifi.frequency)){
            showAccessPoint(wifi,null);return;
        }
        // A fresh cache read belongs to this step, not the time spent typing.
        final int token=++generation;checking=true;
        text("Checking for 2.4 GHz access points…");
        button("Cancel",this::finish);
        new Thread(()->{
            SmartRadioHints hints=SmartScan.cached(this,wifi);
            runOnUiThread(()->{
                if(token!=generation || !visible || choice!=wifi || !draftLive())return;
                checking=false;
                if(!wifiPermission())return;
                step(2);title("Select an access point");
                showAccessPoint(wifi,hints);
            });
        },"smart-access-points").start();
    }
    private void showAccessPoint(SmartWifi wifi,SmartRadioHints hints){
        final String ssid=draftSsid;
        text("Home Wi-Fi · 2.4 GHz: "+ssid);
        boolean cross=SmartPolicy.crossBand(wifi.frequency);
        boolean manual=cross || wifi.ssid.isEmpty() || wifi.radio.isEmpty();
        if(manual && (!cross || hints==null || hints.sorted().isEmpty()))SMART.record(WIFI_MANUAL_REQUIRED);
        String band=SmartPolicy.band(wifi.frequency).label;
        if(cross){
            text("You’re on "+band+" Wi-Fi. Your Tittle needs a 2.4 GHz access point with the same Wi-Fi name and password.");
            text("This works only if your router forwards multicast between bands. If unsure, connect to 2.4 GHz Wi-Fi instead.");
        }else if(manual){
            text("Check the 2.4 GHz BSSID in your router settings and the network name in Wi-Fi settings. If unsure, use AP setup.");
            text("Android didn’t provide both details, so Lumatess can’t save your Tittle automatically. Use Discover in Settings after setup.");
        }
        details(wifi.ssid,"Current access point ("+band+"): "+(wifi.radio.isEmpty()?"Not supplied":wifi.radio)+
            "\nFrequency: "+wifi.frequency+" MHz\nLocal IP address: "+wifi.local.getHostAddress()+"\nInterface: "+wifi.iface);
        android.widget.TextView note=text("");
        final class Advanced implements Runnable {
            final android.widget.Button toggle=button("Advanced Wi-Fi settings",this);
            android.widget.TextView caption;
            EditText address;
            RadioPicker picker;
            void expand(boolean open){
                toggle.setText(open?"Hide advanced Wi-Fi settings":"Advanced Wi-Fi settings");
                caption.setVisibility(open?android.view.View.VISIBLE:android.view.View.GONE);
                address.setVisibility(caption.getVisibility());
                if(picker!=null)picker.expand(open);
            }
            public void run(){
                if(visible && choice==wifi && !submitted)expand(address.getVisibility()!=android.view.View.VISIBLE);
            }
        }
        Advanced advanced=new Advanced();
        android.widget.TextView caption=text("Access point address (BSSID)");
        EditText radio=input(caption,false);
        RadioEntry entry=new RadioEntry(radio);
        radio.addTextChangedListener(entry);
        entry.suggest(cross?"":wifi.radio);
        advanced.caption=caption;advanced.address=radio;
        advanced.picker=cross?new RadioPicker(wifi,entry,hints,note):null;
        advanced.expand(radio.length()==0);
        if(!cross)note.setText(radio.length()>0?"Using the current 2.4 GHz access point.":"Enter the 2.4 GHz address from your router settings.");
        entry.onEdit=()->note.setText(radio.length()==0?"Enter a 2.4 GHz access point address.":"Using the entered access point address.");
        button("Continue",()->{
            if(!visible || !hasWindowFocus() || submitted || checking || choice!=wifi || !draftLive())return;
            if(!wifiPermission())return;
            if(!entry.accepted()){advanced.expand(true);SMART.record(INPUT_RADIO_INVALID);return;}
            String bssid=radio.getText().toString();
            if(!SmartEncoding.radio(bssid)){
                advanced.expand(true);
                SMART.record(INPUT_RADIO_INVALID);radio.setError("Enter a valid 2.4 GHz BSSID from your router settings.");return;
            }
            if(cross?wifi.radio.equalsIgnoreCase(bssid):!wifi.radio.isEmpty() && !wifi.radio.equalsIgnoreCase(bssid)){
                advanced.expand(true);SMART.record(INPUT_RADIO_INVALID);
                radio.setError(cross?"Enter the 2.4 GHz BSSID, not the current "+band+" access point address.":
                    "The BSSID must match your current 2.4 GHz Wi-Fi.");return;
            }
            if(!SmartPolicy.matches(wifi.ssid,wifi.radio,ssid,bssid,manual,wifi.frequency)){
                SMART.record(INPUT_NETWORK_INVALID);advanced.expand(true);
                radio.setError("Check the access point address. To change the Wi-Fi name, cancel and start again.");return;
            }
            draftRadio=bssid;prepare(wifi,manual);
        });
        button("Cancel",this::finish);
    }
    // Only this form owns the list. Late results cannot replace a typed or restored value.
    private final class RadioPicker {
        private final SmartWifi wifi;
        private final RadioEntry entry;
        private final android.widget.TextView note;
        private final android.widget.Button choose,rescan;
        private boolean expanded;
        private java.util.List<SmartRadioHints.Candidate> options=java.util.Collections.emptyList();
        RadioPicker(SmartWifi wifi,RadioEntry entry,SmartRadioHints cached,android.widget.TextView note){
            this.wifi=wifi;this.entry=entry;
            this.note=note;
            choose=button("Choose access point",this::open);
            rescan=button("Refresh access points",()->{
                if(!active() || !hasWindowFocus())return;
                if(!entry.edited)entry.suggest("");
                show(null);note.setText("Looking for 2.4 GHz access points…");
                refresh(wifi,note,this);
            });
            show(cached);
        }
        private boolean active(){return visible && !checking && !submitted && choice==wifi &&
                entry.radio.isAttachedToWindow() && draftLive();}
        private void expand(boolean open){
            expanded=open;
            rescan.setVisibility(open?android.view.View.VISIBLE:android.view.View.GONE);
            choose.setVisibility(open && !options.isEmpty()?android.view.View.VISIBLE:android.view.View.GONE);
        }
        private void show(SmartRadioHints hints){
            options=hints==null?java.util.Collections.emptyList():hints.sorted();
            expand(expanded);
            String suggested=hints==null?null:hints.suggestion(entry.edited,entry.radio.length()==0);
            if(suggested!=null){
                entry.suggest(suggested);
                note.setText("2.4 GHz access point selected automatically.");
            }else if(entry.edited && entry.radio.length()>0){
                note.setText("Using the selected access point.");
            }else{
                note.setText(hints==null?"No recent scan available. Refresh or enter the BSSID manually.":
                    "No recent 2.4 GHz match. Refresh or enter the BSSID manually.");
            }
        }
        private void open(){
            if(!active() || !hasWindowFocus())return;
            android.widget.PopupMenu menu=new android.widget.PopupMenu(SmartSetupActivity.this,choose);
            for(SmartRadioHints.Candidate c:options){
                menu.getMenu().add(c.bssid+"  ·  "+c.dbm+" dBm").setOnMenuItemClickListener(item->{
                    if(active() && options.contains(c)){
                        if(android.os.SystemClock.elapsedRealtimeNanos()/1000-c.seen>SmartRadioHints.MAX_AGE_US){
                            note.setText("That result is old. Refresh or enter the BSSID manually.");return true;
                        }
                        entry.radio.setText(c.bssid);
                        note.setText("Using the selected 2.4 GHz access point.");
                    }
                    return true;
                });
            }
            menu.show();
        }
    }
    // Recheck in place. A late result must not replace edits or approve a new sender.
    private void refresh(SmartWifi wifi,android.widget.TextView status,RadioPicker picker){
        if(!visible || checking || choice!=wifi || !draftLive())return;
        final int token=++generation;
        checking=true;if(picker==null)status.setText("Checking Wi-Fi…");SMART.record(WIFI_CHECK);
        new Thread(()->{
            try{
                wifi.verify();
                SmartRadioHints hints=picker==null?null:SmartScan.refresh(this,wifi,()->generation!=token);
                if(token!=generation)return;
                if(picker!=null)wifi.verify();
                runOnUiThread(()->{
                    if(token!=generation || !visible || choice!=wifi || !draftLive())return;
                    checking=false;
                    if(picker!=null)picker.show(hints);
                    else status.setText("Wi-Fi checked. Review the details for your 2.4 GHz network.");
                });
            }catch(IOException|RuntimeException e){
                SMART.blocked(WIFI_BLOCKED,SmartWifi.reason(e));
                runOnUiThread(()->{
                    if(token!=generation || !visible || !draftLive())return;
                    checking=false;stopWork();clearDraft();intro("Check your current home Wi-Fi connection.");
                });
            }
        },"smart-wifi-refresh").start();
    }
    private void prepare(SmartWifi wifi,boolean manual){
        step(3);title("Prepare your Tittle");
        text("1   Turn on your Tittle.");waterfall("white");
        text("2   Hold the power button for 5 seconds. Release when you see the white waterfall animation.");
        text("Home Wi-Fi · 2.4 GHz: "+draftSsid+
            (SmartPolicy.crossBand(wifi.frequency)?"\n2.4 GHz BSSID: "+draftRadio:""));
        warning();
        button("Connect",()->{
            if(!visible || !hasWindowFocus() || submitted || choice!=wifi || !draftLive()){SMART.record(CONNECT_BLOCKED);return;}
            if(!wifiPermission())return;
            final String ssid=draftSsid,bssid=draftRadio,pass=draftPassword();
            if(!SmartPolicy.matches(wifi.ssid,wifi.radio,ssid,bssid,manual,wifi.frequency) || !SmartEncoding.valid(ssid,bssid,pass)){
                SMART.record(CONNECT_BLOCKED);form(wifi);return;
            }
            SMART.record(CONNECT_REQUESTED);
            submitted=true;choice=null;clearDraft();
            SmartProvision run=new SmartProvision(wifi);job=run;
            step(4);busy("Connecting to your Tittle…");
            waterfall("white");
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            text("Stay on "+ssid+" and keep Lumatess open for up to one minute.");
            button("Cancel",run::cancel);
            new Thread(()->{
                SmartPolicy.Outcome receipt;
                try{
                    receipt=run.send(ssid,bssid,pass,manual,()->runOnUiThread(()->{
                        if(job!=run || !visible || isFinishing() || run.cancelledByUser())return;
                        busy("Finishing setup…");text("Please wait.");button("Cancel",run::cancel);
                    }));
                }finally{wifi.close();}
                runOnUiThread(()->{
                    if(job!=run || isFinishing() || isDestroyed())return;
                    job=null;outcome=receipt;
                    if(visible && !run.cancelledByUser() && complete(run.verified(),wifi))return;
                    if(receipt==SmartPolicy.Outcome.COMPLETE && (!visible || run.cancelledByUser() || run.verified()==null))SMART.record(HANDOFF_UNAVAILABLE);
                    result(receipt,run.verified());
                });
            },"smart-setup").start();
        });
        button("Cancel",this::finish);
    }
    private void result(SmartPolicy.Outcome receipt,SmartPolicy.Device device){
        outcome=receipt;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        step(5);title(receipt.heading);
        if(device!=null){
            text("Tittle name: "+device.name+"\nIP address: "+device.address+
                "\nMAC address: "+device.mac+"\nFirmware: "+device.firmware);
        }
        text(receipt.message);button("Done",this::finish);
    }
    @Override protected void onResume(){
        super.onResume();visible=true;
        if(checkOnReturn){
            checkOnReturn=false;
            if(permitted())check();else intro("Allow precise location while using the app to check Wi-Fi.");
        }
    }
    private void stopWork(){
        generation++;
        if(choice!=null){choice.close();choice=null;}
        if(job!=null)job.cancel();
    }
    @Override protected void onPause(){
        visible=false;
        boolean reset=choice!=null || checking;
        if(reset && !isFinishing())SMART.record(WIFI_CHECK_INTERRUPTED);
        stopWork();checking=false;
        if(reset && !drafting() && !isFinishing())intro("Check Wi-Fi again after returning to Lumatess.");
        super.onPause();
    }
    @Override public void finish(){if(!submitted)SMART.record(ENTRY_CANCELLED);stopWork();super.finish();}
    @Override protected void onDestroy(){stopWork();super.onDestroy();}
}
