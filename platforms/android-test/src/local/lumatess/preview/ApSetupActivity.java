package local.lumatess.preview;

import static local.lumatess.preview.SetupLog.AP;
import static local.lumatess.preview.SetupLog.Event.*;

import android.Manifest;
import android.content.pm.PackageManager;
import android.content.Intent;
import android.net.*;
import android.os.*;
import android.provider.Settings;
import android.view.WindowManager;
import android.widget.*;
import java.io.IOException;
import java.util.*;
import java.util.function.BooleanSupplier;

/** Standalone, non-exported. The browser can neither see the form nor authorize its writes. */
public final class ApSetupActivity extends SetupScreen {
    private final Handler handler=new Handler(Looper.getMainLooper());
    private volatile boolean visible;private volatile int epoch;
    private static final int RETRY=17,JOIN=18,HINT=19;
    private int checkRequested;
    private boolean pendingCheck,joinAfterGrant;
    private ApProvision job;private String home,receipt;private boolean watch,scanning,checkingOrForm;private long homeDeadline;
    private ApProvision.Report report;
    private ApProvision.Budget budget;
    private String hotspot;
    private EditText name;
    private Button nameMenu;
    private PopupMenu popup;
    private Map<String,Long> names=Collections.emptyMap();
    private TextView hintStatus;
    private boolean readingHint,nameEdited;
    private boolean returning,watchingLights,recovery,homeResumed;
    private ApProvision.Receipt terminal;
    // Publish only display evidence even if the UI callback has not run yet.
    private volatile ApProvision.Receipt completed;
    private ApProvision.Receipt savedReceipt(){return terminal!=null?terminal:completed;}
    private ApNetworkCheck.Reason previousBlock;
    private final Runnable poll=this::findHome;
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        AP.record(state==null?ENTRY_OPEN:ENTRY_RESTORED);
        // A result delivered after Android took its snapshot can survive a configuration
        // change. Across process death a pending snapshot proves neither failure nor success.
        Object retained=getLastNonConfigurationInstance();
        if(retained instanceof ApProvision.Receipt)terminal=(ApProvision.Receipt)retained;
        else if(state!=null && (state.getBoolean("apPending") || state.getBoolean("submitted")))terminal=ApProvision.Receipt.UNKNOWN;
        else if(state!=null && state.containsKey("apReceipt"))terminal=ApProvision.Receipt.restore(state.getString("apReceipt"));
        if(terminal!=null){
            title("Previous AP setup result");
            receipt=terminal.guidance(null);text(receipt);
            text("Automatic discovery is off because the network name was not saved. Once on home Wi-Fi, use Settings → Discover to check for the Tittle.");
            button("Done",this::finish);
            return;
        }
        yourWifi();
    }
    @Override public Object onRetainNonConfigurationInstance(){return savedReceipt();}
    @Override protected void onSaveInstanceState(Bundle state){
        super.onSaveInstanceState(state);
        ApProvision.Receipt saved=savedReceipt();
        state.putBoolean("apPending",job!=null&&saved==null);
        if(saved!=null)state.putString("apReceipt",saved.code());
    }
    private void openSettings(Intent intent,String destination){
        try{
            AP.record(SETTINGS_OPEN);startActivity(intent);
            // Only this explicit pre-send OS trip can resume the hotspot check.
            if(drafting() && draftSsid!=null)pendingCheck=true;
        }
        catch(android.content.ActivityNotFoundException | SecurityException e){
            AP.record(SETTINGS_UNAVAILABLE);
            if(drafting())text("Couldn’t open "+destination+". Try again, or cancel and check Android settings before restarting setup.");
            else text("Open "+destination+" manually, then return to Lumatess.");
        }
    }
    private void wifiSettings(){openSettings(new Intent(Settings.ACTION_WIFI_SETTINGS),"Android Wi-Fi settings");}
    private boolean permitted(){
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED;
    }
    private void permission(int request){
        if(checkRequested!=0 || !visible || !hasWindowFocus() || !draftLive())return;
        checkRequested=request;AP.record(PERMISSION_REQUESTED);
        requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION},request);
    }
    private void clearEditor(){
        hideNames();nameMenu=null;
        if(name!=null){name.setText("");name=null;}
        hintStatus=null;
    }
    private void yourWifi(){
        // Only a failed final validation can return here from the verified hotspot.
        final boolean correctingInvalidDraft=checkingOrForm;
        beginDraft();
        if(!draftLive())return;
        epoch++;checkingOrForm=readingHint=pendingCheck=joinAfterGrant=false;
        step(1);title("Your Wi-Fi");
        text("Enter your 2.4 GHz home Wi-Fi details first");
        button("Check Wi-Fi",()->{
            if(!permitted())permission(HINT);else rememberHome(true);
        });
        hintStatus=text("");hintStatus.setVisibility(android.view.View.GONE);
        name=input("Wi-Fi name (SSID)",false);
        name.setHint("Enter your Wi-Fi name");
        nameMenu=attachNameMenu(name,this::chooseName);
        nameEdited=draftSsid!=null;
        if(nameEdited)name.setText(draftSsid);
        name.addTextChangedListener(new android.text.TextWatcher(){
            public void beforeTextChanged(CharSequence s,int start,int count,int after){}
            public void onTextChanged(CharSequence s,int start,int before,int count){
                nameEdited=true;
                if(hasPassword())hintMessage("Network changed. Enter the new password or leave it blank for an open network.");
                clearNetworkPassword();
            }
            public void afterTextChanged(android.text.Editable s){}
        });
        EditText secret=input("Wi-Fi password",true);
        restoreDraft(secret);
        warning();
        button("Continue",()->{
            if(!visible || !hasWindowFocus() || checkRequested!=0 || !draftLive())return;
            String ssid=name.getText().toString();
            if(!ApProvision.validSsid(ssid)){
                AP.record(INPUT_NETWORK_INVALID);
                name.setError("Enter a nonblank home Wi-Fi name (1–32 UTF-8 bytes), not Tittle-AP.");return;
            }
            if(!ApProvision.validPassword(secret.getText().toString())){
                AP.record(INPUT_SECRET_INVALID);secret.setError("Use 8–63 UTF-8 bytes, or leave blank for an open network.");return;
            }
            stageDraft(ssid,null,secret);
            epoch++;readingHint=false;clearEditor();
            if(correctingInvalidDraft && permitted())check();
            else prepare(null);
        });
        button("Cancel",this::finish);
    }
    private void hintMessage(String message){
        hintStatus.setText(message);hintStatus.setVisibility(android.view.View.VISIBLE);
    }
    private void hideNames(){
        if(popup!=null){popup.dismiss();popup=null;}
        names=Collections.emptyMap();
        if(nameMenu!=null)nameMenu.setVisibility(android.view.View.GONE);
    }
    private void chooseName(){
        if(!visible || !hasWindowFocus() || name==null || !draftLive() || !permitted() || names.isEmpty())return;
        final int gen=epoch;
        PopupMenu menu=new PopupMenu(this,nameMenu);
        for(Map.Entry<String,Long> entry:names.entrySet()){
            String value=entry.getKey();
            menu.getMenu().add(value).setOnMenuItemClickListener(item->{
                if(stale(gen) || popup!=menu || name==null || !draftLive() || !permitted())return true;
                long age=SystemClock.elapsedRealtimeNanos()/1000-entry.getValue();
                if(age<0 || age>SmartRadioHints.MAX_AGE_US){
                    hintMessage("That result is old. Choose Check Wi-Fi or enter the name manually.");return true;
                }
                if(!value.equals(name.getText().toString())){
                    name.setText(value);name.setSelection(name.length());
                }
                nameEdited=true;
                return true;
            });
        }
        menu.setOnDismissListener(closed->{if(popup==closed)popup=null;});
        popup=menu;menu.show();
    }
    private void rememberHome(boolean refresh){
        if(!visible || name==null || !permitted() || readingHint || !draftLive())return;
        int gen=epoch;readingHint=true;hideNames();
        hintMessage("Checking Wi-Fi…");
        new Thread(()->{
            String hint="";
            try(ApWifiObservation obs=new ApWifiObservation(this)){
                Network net=WifiPeer.select(obs.cm);
                android.net.wifi.WifiInfo info=ApNetworkCheck.await(()->obs.wifiInfo(net),()->stale(gen),1000);
                if(net.equals(obs.cm.getActiveNetwork()) && net.equals(WifiPeer.select(obs.cm)))
                    hint=SmartPolicy.homeHint(info.getSSID(),info.getBSSID());
            }catch(Exception ignored){} // No usable hint: keep manual entry available.
            final String homeHint=hint;
            if(stale(gen))return;
            Map<String,Long> choices=SmartScan.apNames(this,refresh,()->stale(gen) || !permitted());
            runOnUiThread(()->{
                if(stale(gen) || name==null || !draftLive())return;
                readingHint=false;
                if(!permitted()){hintMessage("Enter your Wi-Fi name manually or check permissions.");return;}
                names=choices;
                if(!names.isEmpty())nameMenu.setVisibility(android.view.View.VISIBLE);
                if(!homeHint.isEmpty() && !nameEdited && !hasPassword()){
                    name.setText(homeHint);name.setSelection(name.length());nameEdited=false;
                }
                hintMessage(!names.isEmpty()?"Choose a nearby 2.4 GHz network or type its name.":
                    homeHint.isEmpty()?"Wi-Fi details unavailable. Enter them manually or try again.":
                    "Wi-Fi checked. Review the details for your 2.4 GHz network.");
            });
        },"ap-home-hint").start();
    }
    private void prepare(String why){
        if(!draftLive() || draftSsid==null)return;
        step(2);title("Prepare your Tittle");
        if(why==null){
            text("Start with your Tittle turned on.");waterfall("white","yellow");
            text("1   Hold the power button for 5 seconds. Release when you see the white waterfall animation.");
            text("2   Hold again for 3 seconds. Release when you see the yellow waterfall animation.");
            text("3   Join Tittle-AP in Wi-Fi settings. Stay connected without internet, then return here.");
        }else{
            text(why);
            button("Retry",()->{
                if(permitted())check();else permission(RETRY);
            });
            button("App permissions",()->openSettings(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.fromParts("package",getPackageName(),null)),"Android Settings → Apps → Lumatess → Permissions"));
            button("Location settings",()->openSettings(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS),"Android Location settings"));
        }
        button("Open Wi-Fi settings",()->{
            if(!visible || !hasWindowFocus() || pendingCheck || !draftLive())return;
            if(permitted())wifiSettings();else permission(JOIN);
        });
        button("Cancel",this::finish);
    }
    @Override public void onRequestPermissionsResult(int id,String[] names,int[] result){
        super.onRequestPermissionsResult(id,names,result);
        if(id==0 || id!=checkRequested || !draftLive())return;
        checkRequested=0;
        if(!permitted()){
            AP.record(PERMISSION_DENIED);
            if(id==HINT)hintMessage("Wi-Fi details unavailable. Enter them manually or allow precise location and try again.");
            else prepare("Allow precise location while using the app. Approximate location is not enough to verify Tittle-AP. Nothing sent.");
        }else if(id==HINT){if(visible)rememberHome(true);}
        else if(id==JOIN){joinAfterGrant=true;openAfterGrant();}
        else if(visible)check();else pendingCheck=true;
    }
    private void openAfterGrant(){
        if(!joinAfterGrant || !visible || !hasWindowFocus() || !draftLive())return;
        joinAfterGrant=false;wifiSettings();
    }
    private boolean stale(int generation){return !visible||epoch!=generation||isFinishing()||isDestroyed();}
    private void check(){
        if(!visible||!draftLive()||draftSsid==null||!permitted()||checkingOrForm||job!=null||receipt!=null)return;
        AP.record(PERMISSION_GRANTED);AP.record(WIFI_CHECK);
        int gen=++epoch;checkingOrForm=true;busy("Checking Wi-Fi…");
        button("Cancel",this::finish);
        new Thread(()->{
            try{ApWifiLink link=ApWifiLink.check(this,()->stale(gen));runOnUiThread(()->{if(!stale(gen))form(link);});}
            catch(ApNetworkCheck.Failure e){AP.blocked(WIFI_BLOCKED,e.reason);runOnUiThread(()->{if(!stale(gen)){checkingOrForm=false;prepare(e.reason.message+" Nothing sent.");}});}
        },"android-ap-check").start();
    }
    private void form(ApWifiLink link){
        if(!draftLive() || draftSsid==null)return;
        AP.observed(link.ssid,link.radio);
        step(3);title("Connect your Tittle");
        text("Connected to the temporary hotspot.");
        details("Tittle-AP","Hotspot BSSID: "+link.radio+"\nLocal IP address: "+link.local.getHostAddress()+"\nInterface: "+link.iface);
        final int formEpoch=epoch;
        button("Connect",()->{
            if(stale(formEpoch)||job!=null||!checkingOrForm||!hasWindowFocus()||!draftLive()){AP.record(CONNECT_BLOCKED);return;}
            if(!permitted()){
                AP.record(PERMISSION_DENIED);checkingOrForm=false;prepare("Allow precise location to verify Tittle-AP.");return;
            }
            final ApProvision run=new ApProvision(link,SystemClock::elapsedRealtime);
            final String ssid=draftSsid,pass=draftPassword();
            if(!ApProvision.validSsid(ssid)||!ApProvision.validPassword(pass)){AP.record(CONNECT_BLOCKED);yourWifi();return;}
            clearDraft();
            AP.record(CONNECT_REQUESTED);
            checkingOrForm=false;home=ssid;hotspot=link.radio;
            job=run;budget=run.budget;
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            step(4);busy("Connecting to your Tittle…");
            connectionGuide();
            text("Stay connected to Tittle-AP. Keep this screen open for up to two minutes.");
            button("Cancel",run::cancel);
            new Thread(()->{
                String outcome=run.send(ssid,pass,()->runOnUiThread(()->purpleQuestion(run,formEpoch)));
                completed=run.terminal(outcome);
                runOnUiThread(()->{
                    if(job!=run||isFinishing()||isDestroyed()){AP.record(REJOIN_VISIT_ENDED);completed.log();return;}
                    job=null;
                    if(run.canCheckHotspot()){
                        terminal=completed;receipt=run.receipt(outcome);rejoinRun=run;
                        AP.record(AP_LINK_LOST);reconnect(run,null);return;
                    }
                    run.logRejoinRefusal();completed.log();result(outcome,run);
                });
            },"android-ap-submit").start();
        });
        button("Cancel",this::finish);
    }
    private void connectionGuide(){
        waterfall("blue","orange","purple");
        text("Blue: connecting to Wi-Fi\nOrange: IP address assigned\nPurple: finishing setup");
        text("Illustration only. Watch the lights on your Tittle.");
    }
    private void purpleQuestion(ApProvision run,int gen){
        if(job!=run||stale(gen)||!run.awaitingPurple())return;
        AP.record(PURPLE_PROMPT);
        title("Do you see the purple waterfall animation on your Tittle?");
        text("Stay connected to Tittle-AP. Your Tittle hasn’t reported a Wi-Fi address yet.");
        text("Choose Yes, finish setup only if you see the purple waterfall animation. For solid purple or any other light, choose Not yet.");
        button("Yes, finish setup",()->{
            if(stale(gen)||!hasWindowFocus()||!run.awaitingPurple())return;
            run.purple();busy("Finishing setup…");text("Stay connected to Tittle-AP.");button("Cancel",run::cancel);
        });
        button("Not yet",()->{AP.record(PURPLE_WAIT);Toast.makeText(this,"Still waiting for your Tittle.",Toast.LENGTH_SHORT).show();});
        button("Cancel",run::cancel);
    }
    // The original submission has returned and closed its sockets. Only a live
    // Activity can keep this finish opportunity; saved state carries a receipt only.
    private ApProvision rejoinRun;
    private volatile int focusEpoch;
    private boolean checkWhenFocused,rejoinActive;
    private final Runnable expireRejoin=()->endRejoin(true);
    private void reconnect(ApProvision run,String issue){
        if(rejoinRun!=run)return;
        if(!run.canCheckHotspot()){endRejoin(true);return;}
        handler.removeCallbacks(expireRejoin);
        handler.postDelayed(expireRejoin,run.rejoinRemainingMs());
        if(run.ssidHidden()){
            title("Check Tittle-AP");
            text("Your Tittle acknowledged the Wi-Fi details, but Android stopped showing the network name. Setup isn’t finished.");
        }else{
            title("Reconnect to Tittle-AP");
            text("The setup connection was interrupted before setup finished.");
        }
        text("If you’re still on Tittle-AP, choose Check again. Otherwise, rejoin the same Tittle-AP and return here. Your Wi-Fi details won’t be sent again.");
        if(!run.canRejoin())text("The address report could not be verified. Checking Wi-Fi alone can’t finish this setup.");
        if(issue!=null)text(issue);
        button("Check again",this::checkRejoin);
        button("Open Wi-Fi settings",this::wifiSettings);
        button("Cancel",this::finish);
    }
    private void endRejoin(boolean expired){
        handler.removeCallbacks(expireRejoin);
        if(rejoinRun==null)return;
        epoch++;
        AP.record(expired?REJOIN_EXPIRED:REJOIN_CANCELLED);
        rejoinRun.cancel();completed=rejoinRun.terminal("finish-not-sent");terminal=completed;
        completed.log();rejoinRun=null;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if(expired){
            title("Setup timed out");
            text("The finish command wasn’t sent. Reconnect to your home Wi-Fi and check Settings → Discover before starting again.");
            button("Done",this::finish);
        }
    }
    private void checkRejoin(){
        final ApProvision run=rejoinRun;
        if(run==null || !visible || isFinishing() || isDestroyed())return;
        if(!run.canCheckHotspot()){endRejoin(true);return;}
        checkWhenFocused=!hasWindowFocus();
        if(checkWhenFocused)return;
        int gen=++epoch;
        final int focus=focusEpoch;
        AP.record(REJOIN_CHECK);busy("Checking Wi-Fi…");button("Cancel",this::finish);
        new Thread(()->{
            try{
                ApWifiLink fresh=ApWifiLink.check(this,()->stale(gen));
                if(!run.matchesRejoin(fresh.radio))throw new ApNetworkCheck.Failure(ApNetworkCheck.Reason.CHANGED);
                runOnUiThread(()->{
                    if(stale(gen)||rejoinRun!=run)return;
                    if(focusEpoch!=focus || !hasWindowFocus()){AP.record(REJOIN_FOCUS_LOST);reconnect(run,"Check the connection again.");return;}
                    if(!run.canCheckHotspot()){endRejoin(true);return;}
                    handler.removeCallbacks(expireRejoin);
                    if(!run.canRejoin()){
                        // A new route cannot resolve an uncertain earlier callback.
                        rejoinRun=null;epoch++;
                        AP.record(REJOIN_CHECK_ONLY);run.logRejoinRefusal();completed.log();
                        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                        title("Tittle-AP verified, setup incomplete");
                        text("You’re on the original hotspot, but the earlier address report couldn’t be verified. Finish was not sent.");
                        text("Save the setup log before starting a new attempt.");
                        button("Done",this::finish);return;
                    }
                    rejoinRun=null;job=run;rejoinActive=true;terminal=null;completed=null;
                    busy("Checking for your Tittle’s address…");text("Stay connected to Tittle-AP.");
                    button("Cancel",run::cancel);
                    new Thread(()->{
                        String outcome=run.finishOnly(fresh,()->!stale(gen)&&focusEpoch==focus,
                            reported->runOnUiThread(()->rejoinQuestion(run,gen,focus,reported)));
                        completed=run.terminal(outcome);completed.log();
                        runOnUiThread(()->{
                            if(job!=run||isFinishing()||isDestroyed())return;
                            rejoinActive=false;job=null;result(outcome,run);
                        });
                    },"android-ap-finish-only").start();
                });
            }catch(Exception failure){
                ApNetworkCheck.Reason reason=failure instanceof ApNetworkCheck.Failure?
                    ((ApNetworkCheck.Failure)failure).reason:ApNetworkCheck.Reason.UNAVAILABLE;
                runOnUiThread(()->{
                    if(stale(gen)||rejoinRun!=run)return;
                    AP.blocked(REJOIN_BLOCKED,reason);
                    reconnect(run,reason==ApNetworkCheck.Reason.CHANGED?
                        "The connection doesn’t match the original hotspot. Check that you joined the same Tittle.":reason.message);
                });
            }
        },"android-ap-rejoin-check").start();
    }
    private void rejoinQuestion(ApProvision run,int gen,int focus,boolean reported){
        if(stale(gen)||job!=run||focusEpoch!=focus||!hasWindowFocus())return;
        Runnable consent=()->{
            if(stale(gen)||job!=run||focusEpoch!=focus||!hasWindowFocus()||!run.confirmRejoin(reported))return;
            busy("Finishing setup…");text("Stay connected to Tittle-AP.");button("Cancel",run::cancel);
        };
        if(reported){
            title("Your Tittle reported a Wi-Fi address");
            text("Stay connected to Tittle-AP and choose Finish setup.");
            button("Finish setup",consent);
        }else{
            AP.record(PURPLE_PROMPT);
            title("Do you see the purple waterfall animation on your Tittle?");
            text("Choose Yes, finish setup only while the purple waterfall animation is showing. For solid purple or any other light, choose Not yet.");
            button("Yes, finish setup",consent);
            button("Not yet",()->{AP.record(PURPLE_WAIT);Toast.makeText(this,"Wait for the purple waterfall animation.",Toast.LENGTH_SHORT).show();});
        }
        button("Cancel",run::cancel);
    }
    // A Handler may run late after sleep. All action gates also compare the
    // original elapsed-realtime deadline; the timer only updates presentation.
    private final Runnable expireHome=()->{
        if(visible && !isFinishing() && !isDestroyed() && (watchingLights || returning || watch))expiredHome();
    };
    private void armExpiry(long deadline){
        handler.removeCallbacks(expireHome);
        handler.postDelayed(expireHome,Math.max(0,deadline-SystemClock.elapsedRealtime()));
    }
    private void result(String outcome,ApProvision run){
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        title("finish-acknowledged".equals(outcome)?"Setup confirmed":"AP setup result");
        terminal=completed;
        receipt=run.receipt(outcome);if(run.linkIssue()!=null)receipt+=" "+run.linkIssue();
        if(run.mayHandoff(outcome)){
            report=run.reportedPeer(outcome);watchingLights=true;armExpiry(budget.operation);
            watchLights();return;
        }
        if(run.mayCheckHome(outcome)){
            recovery=true;report=run.homeReport();watchingLights=true;
            armExpiry(budget.operation);AP.record(HOME_RECOVERY_OFFERED);
            receipt="Check your Tittle on your home Wi-Fi. Don’t repeat setup.";
            watchLights();return;
        }
        text(receipt);
        if("finish-acknowledged".equals(outcome))text("Automatic verification stopped. Reconnect to your home Wi-Fi and use Settings → Discover. Don’t repeat setup.");
        button("Done",this::finish);
    }
    private void watchLights(){
        title("Watch your Tittle");text("Stay connected to Tittle-AP.");
        waterfall("blue","orange","purple");
        text("This illustration loops. Watch the lights on your Tittle.");
        text("When the purple waterfall animation ends on your Tittle, choose Continue.");
        if(recovery || report==null)text("Continue lets Lumatess find your Tittle on your home Wi-Fi, save it and check the connection with a soft green light.");
        button("Continue",this::returnHome);
        button("Cancel",this::finish);
    }
    private String homeResultTitle(){return recovery?"Check your Tittle":"Setup confirmed";}
    private void expiredHome(){
        epoch++;returning=watchingLights=watch=false;report=null;
        handler.removeCallbacks(poll);handler.removeCallbacks(expireHome);
        AP.record(HOME_TIMEOUT);title(homeResultTitle());text(receipt);
        text("Verification timed out. Reconnect to your home Wi-Fi and use Settings → Discover. Don’t repeat setup.");
        button("Done",this::finish);
    }
    private void returnHome(){
        if(!visible || !hasWindowFocus() || returning || !watchingLights)return;
        long now=SystemClock.elapsedRealtime();
        if(now>=budget.operation){expiredHome();return;}
        AP.record(HOME_CONTINUE);
        watchingLights=false;returning=true;homeDeadline=budget.returnBy(now);armExpiry(homeDeadline);
        step(5);title("Return to your home Wi-Fi");text("Reconnect to your home Wi-Fi, then return to Lumatess.");
        summary(home);text("You can return on 2.4, 5 or 6 GHz.");
        button("Open Wi-Fi settings",this::wifiSettings);
        button("Close",this::finish);
    }
    private boolean stillHome(ApWifiObservation obs,ApWifiObservation.Radio initial){
        try{ApWifiObservation.Radio now=obs.current(home,true);return initial.net.equals(now.net)&&initial.bssid.equals(now.bssid);}catch(Exception e){return false;}
    }
    // Resume can precede window focus. Neither callback alone may start a
    // second check, or start it before the expected trip to Settings.
    private void resumeHome(){
        if(!returning || !visible || !hasWindowFocus())return;
        homeResumed=false;
        watchHome();
    }
    private void watchHome(){
        if(home==null)return;
        if(SystemClock.elapsedRealtime()>=homeDeadline){expiredHome();return;}
        if(recovery)AP.record(HOME_RECOVERY_REQUESTED);
        armExpiry(homeDeadline);AP.record(HOME_CHECK);
        returning=false;watch=true;busy("Checking Wi-Fi…");button("Cancel",this::finish);
        handler.removeCallbacks(poll);handler.post(poll);
    }
    private boolean stopped(int gen){return stale(gen)||SystemClock.elapsedRealtime()>=homeDeadline;}
    private boolean homeChanged(SmartWifi wifi,ApWifiObservation obs,ApWifiObservation.Radio net,int gen){
        if(stopped(gen) || !stillHome(obs,net))return true;
        try{wifi.verify();return stopped(gen);}catch(IOException changed){return true;}
    }
    private void findHome(){
        if(!visible || !watch || scanning || isFinishing())return;
        int gen=epoch;
        if(stopped(gen)){expiredHome();return;}
        scanning=true;
        final ApProvision.Report report=this.report;
        new Thread(()->{
            boolean joined=false;
            SmartPolicy.Device candidate=null;SmartWifi pin=null;
            String message="We couldn’t verify your Tittle. On your home Wi-Fi, use Settings → Discover. Don’t repeat setup.";
            try(ApWifiObservation obs=new ApWifiObservation(this)){
                ApWifiObservation.Radio net=ApNetworkCheck.await(()->obs.current(home,true),()->stopped(gen),1000);
                joined=true;AP.observed(net.ssid,net.bssid);
                if(stopped(gen))throw new java.io.IOException();
                if(report==null)AP.record(HOME_NO_REPORT);
                try(SmartWifi wifi=SmartWifi.open(this,()->stopped(gen))){
                    wifi.limitCompletion(homeDeadline);
                    if(!home.equals(wifi.ssid) || !net.net.equals(wifi.network) || !net.bssid.equals(wifi.radio)){
                        AP.record(HOME_CHANGED);throw new java.io.IOException();
                    }
                    SmartPolicy.Device fresh;
                    BooleanSupplier changed=()->homeChanged(wifi,obs,net,gen);
                    if(changed.getAsBoolean()){AP.record(HOME_CHANGED);throw new IOException();}
                    if(report!=null){
                        // A report fixes the only permissible endpoint. An absent or
                        // contradictory direct proof is terminal, never a scan trigger.
                        AP.record(HOME_IDENTITY);
                        long deadline=Math.min(homeDeadline,SystemClock.elapsedRealtime()+SetupCompletion.PROBE_MS);
                        fresh=SetupCompletion.identify(wifi,report.address,report.mac,report.name,
                            ()->SystemClock.elapsedRealtime()>=deadline || changed.getAsBoolean());
                        Map<String,String[]> rows=report.observations();
                        rows.put(fresh.address,new String[]{fresh.name,fresh.mac});
                        if(!report.unique(rows) || SystemClock.elapsedRealtime()>=deadline)throw new IOException();
                    }else{
                        // Without a report, even an acknowledged Finish gives us no
                        // address. Use one pinned discovery, not the OS neighbor cache.
                        AP.record(HOME_DISCOVERY);
                        ApHomeMatch rows=new ApHomeMatch();
                        List<String> found;
                        try {
                            found=WifiDiscovery.discoverForRecovery(this,changed,wifi,rows);
                        } catch(IOException failed) {
                            AP.record(stopped(gen)?HOME_CANCELLED:changed.getAsBoolean()?HOME_CHANGED:HOME_SCAN_ERROR);
                            throw failed;
                        }
                        String address=rows.match(hotspot);
                        if(changed.getAsBoolean()){
                            AP.record(stopped(gen)?HOME_CANCELLED:HOME_CHANGED);throw new IOException();
                        }
                        if(address==null){
                            if(rows.conflicted())AP.record(HOME_CONFLICT);
                            else if(rows.invalid())AP.record(HOME_INVALID_ROW);
                            else if(!rows.isEmpty())AP.record(HOME_NO_PAIR);
                            throw new IOException();
                        }
                        if(!found.contains(address)){
                            AP.record(HOME_ROUTE_FILTERED);throw new IOException();
                        }
                        String[] row=rows.get(address);
                        AP.record(HOME_IDENTITY);
                        try {fresh=SetupCompletion.identify(wifi,address,row[1],row[0],changed);}
                        catch(IOException failed){
                            AP.record(changed.getAsBoolean()?HOME_CHANGED:HOME_IDENTITY_FAILED);throw failed;
                        }
                    }
                    // Keep the missing-reply check and recheck every discovered pair.
                    if((recovery || report==null) && !ApHomeMatch.paired(hotspot,fresh.mac)){
                        AP.record(HOME_NOT_UNIQUE);throw new IOException();
                    }
                    wifi.verify();
                    if(!stillHome(obs,net) || stopped(gen))throw new IOException();
                    wifi.startReceipt();pin=wifi;candidate=fresh;AP.record(HOME_VERIFIED);
                }
            }catch(ApNetworkCheck.Failure e){
                if(previousBlock!=e.reason)AP.blocked(HOME_BLOCKED,e.reason);
                previousBlock=e.reason;
                if(!joined)message=e.reason.message;
                candidate=null;
            }catch(Exception e){AP.blocked(HOME_FAILED,SmartWifi.reason(e));candidate=null;}
            final boolean onHome=joined;final String issue=message;
            final SmartPolicy.Device device=candidate;final SmartWifi link=pin;
            runOnUiThread(()->{
                scanning=false;
                if(stale(gen) || !watch)return;
                if(!onHome && !stopped(gen) && permitted()){handler.postDelayed(poll,1800);return;}
                watch=false;handler.removeCallbacks(expireHome);
                if(stopped(gen)){expiredHome();return;}
                if((recovery || report==null) && !hasWindowFocus()){cancelHomeCheck();return;}
                if(device!=null && recovery)AP.record(HOME_RECOVERY_VERIFIED);
                if(complete(device,link,recovery))return;
                step(6);title(homeResultTitle());text(receipt);text(issue);
                if(!onHome)text("Check Location access and reconnect to your Wi-Fi. Use Settings → Discover to find your Tittle.");
                button("Done",this::finish);
            });
        },"android-ap-handoff").start();
    }
    private void cancelHomeCheck(){
        epoch++;watch=false;report=null;
        handler.removeCallbacks(poll);handler.removeCallbacks(expireHome);
        AP.record(HOME_CANCELLED);title(homeResultTitle());text(receipt);
        text("The check stopped. Use Discover in Settings to find your Tittle.");button("Done",this::finish);
    }
    @Override public void onWindowFocusChanged(boolean focused){
        if(!focused && watch && (recovery || report==null))cancelHomeCheck();
        if(!focused)focusEpoch++;
        if(!focused && rejoinActive && job!=null){
            AP.record(REJOIN_FOCUS_LOST);
            job.cancel();
        }
        super.onWindowFocusChanged(focused);
        if(focused && checkWhenFocused && rejoinRun!=null)checkRejoin();
        if(focused && homeResumed)resumeHome();
        if(focused)openAfterGrant();
    }
    @Override protected void onResume(){
        super.onResume();visible=true;
        if(rejoinRun!=null){checkRejoin();return;}
        if(returning && SystemClock.elapsedRealtime()>=homeDeadline){expiredHome();return;}
        homeResumed=returning;
        if(returning){resumeHome();return;}
        if(!draftLive())return;
        if(joinAfterGrant){openAfterGrant();return;}
        if(checkRequested!=0)return;
        if(name!=null){rememberHome(false);return;}
        if(!pendingCheck || job!=null || receipt!=null)return;
        pendingCheck=false;
        if(permitted())check();
        else {AP.blocked(WIFI_BLOCKED,ApNetworkCheck.Reason.LOCATION_ACCESS);prepare("Allow precise location to verify Tittle-AP. Choose Retry to grant access. Nothing sent.");}
    }
    @Override boolean expectedPause(){return pendingCheck || checkRequested!=0;}
    @Override protected void onPause(){
        visible=false;epoch++;readingHint=false;handler.removeCallbacks(poll);hideNames();
        if(job!=null)job.cancel();
        if(watchingLights){
            AP.record(HOME_CANCELLED);
            // Leaving before Continue cannot authorize a switch or automatic selection.
            watchingLights=false;report=null;title(homeResultTitle());text(receipt);
            text("Wait until the purple waterfall animation ends on your Tittle. Then reconnect to your Wi-Fi and use Discover in Settings.");
            button("Done",this::finish);
        }
        if(watch)cancelHomeCheck();
        if(checkingOrForm){AP.record(WIFI_CHECK_INTERRUPTED);checkingOrForm=false;}
        super.onPause();
    }
    @Override public void finish(){
        if(rejoinRun!=null)endRejoin(false);
        if(job!=null)job.cancel();
        else if(receipt==null)AP.record(ENTRY_CANCELLED);
        else if(watch||returning)AP.record(HOME_CANCELLED);
        watch=false;clearEditor();super.finish();
    }
    @Override protected void onDestroy(){clearEditor();endRejoin(false);if(job!=null)job.cancel();handler.removeCallbacks(poll);handler.removeCallbacks(expireHome);super.onDestroy();}
}