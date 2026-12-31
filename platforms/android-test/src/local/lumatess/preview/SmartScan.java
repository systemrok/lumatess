package local.lumatess.preview;

import android.content.*;
import android.net.wifi.ScanResult;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.SystemClock;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;

/** Background-thread reads for the foreground form only. Never change association. */
final class SmartScan {
    private SmartScan(){}
    private static long micros(){return SystemClock.elapsedRealtimeNanos()/1000;}
    @SuppressWarnings("deprecation")
    private static SmartRadioHints read(WifiManager manager,SmartWifi wifi,long since){
        java.util.List<ScanResult> results=manager.getScanResults();
        SmartRadioHints hints=new SmartRadioHints(wifi.ssid,wifi.radio,wifi.frequency,micros(),since);
        byte[] expected=wifi.ssid.getBytes(StandardCharsets.UTF_8);
        for(ScanResult row:results){
            if(row==null)continue;
            if(Build.VERSION.SDK_INT>=33){
                if(row.getWifiSsid()==null || !Arrays.equals(expected,row.getWifiSsid().getBytes()))continue;
            }else if(!wifi.ssid.equals(row.SSID))continue;
            hints.add(wifi.ssid,row.BSSID,row.frequency,row.level,row.timestamp);
        }
        return hints;
    }
    static SmartRadioHints cached(Context context,SmartWifi wifi){
        if(!SmartPolicy.crossBand(wifi.frequency))return null;
        try{return read(context.getApplicationContext().getSystemService(WifiManager.class),wifi,0);}
        catch(RuntimeException unavailable){return null;}
    }
    // AP hints are independent of the current network, never sender or radio proof.
    static Map<String,Long> apNames(Context context,boolean refresh,BooleanSupplier cancelled){
        if(cancelled.getAsBoolean())return Collections.emptyMap();
        try{
            Map<String,Long> names=refresh?scanOnce(context,cancelled,SmartScan::readNames):
                readNames(context.getApplicationContext().getSystemService(WifiManager.class),0);
            if(names!=null && !cancelled.getAsBoolean())return names;
        }catch(RuntimeException unavailable){/* Manual entry is always available. */}
        return Collections.emptyMap();
    }
    @SuppressWarnings("deprecation")
    private static Map<String,Long> readNames(WifiManager manager,long since){
        java.util.List<ScanResult> results=manager.getScanResults();
        long now=micros(),earliest=Math.max(since,now-SmartRadioHints.MAX_AGE_US);
        Map<String,Long> names=new TreeMap<>();
        for(ScanResult row:results){
            if(row==null || row.timestamp<=0 || row.timestamp<earliest || row.timestamp>now ||
               SmartPolicy.band(row.frequency)!=SmartPolicy.Band.HOME)continue;
            String name;
            if(Build.VERSION.SDK_INT>=33){
                if(row.getWifiSsid()==null)continue;
                byte[] raw=row.getWifiSsid().getBytes();
                if(raw==null || raw.length>32)continue;
                name=new String(raw,StandardCharsets.UTF_8);
                if(!Arrays.equals(raw,name.getBytes(StandardCharsets.UTF_8)))continue;
            }else name=row.SSID;
            if(!SmartEncoding.ssidText(name) || name.equalsIgnoreCase("Tittle-AP") ||
               name.matches("(?s).*[\\p{Cc}\\p{Cf}\\u2028\\u2029\\ufffd].*") ||
               name.trim().matches("(?i)<(redacted|private|hidden|unknown( ssid)?|null)>|\\[redacted\\]|\\(null\\)|redacted|unknown ssid"))continue;
            if(names.size()<128 || names.containsKey(name))names.merge(name,row.timestamp,Math::max);
        }
        return names;
    }
    static SmartRadioHints refresh(Context context,SmartWifi wifi,BooleanSupplier cancelled){
        if(!SmartPolicy.crossBand(wifi.frequency) || cancelled.getAsBoolean())return null;
        return scanOnce(context,cancelled,(manager,since)->read(manager,wifi,since));
    }
    private interface Reader<T>{T read(WifiManager manager,long since);}
    // One explicit attempt. Broadcasts can belong to other scans: accept only
    // matching entries actually sighted since the owner's request.
    @SuppressWarnings("deprecation")
    private static <T> T scanOnce(Context context,BooleanSupplier cancelled,Reader<T> reader){
        Context app=context.getApplicationContext();
        CountDownLatch ready=new CountDownLatch(1);
        BroadcastReceiver receiver=new BroadcastReceiver(){
            @Override public void onReceive(Context ctx,Intent intent){
                if(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION.equals(intent.getAction()) &&
                        intent.getBooleanExtra(WifiManager.EXTRA_RESULTS_UPDATED,false))ready.countDown();
            }
        };
        try{
            WifiManager manager=app.getSystemService(WifiManager.class);
            IntentFilter filter=new IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION);
            if(Build.VERSION.SDK_INT>=33)app.registerReceiver(receiver,filter,Context.RECEIVER_NOT_EXPORTED);
            else app.registerReceiver(receiver,filter);
            try{
                long since=micros(),deadline=since+5_000_000L;
                if(cancelled.getAsBoolean() || !manager.startScan())return null;
                while(!cancelled.getAsBoolean() && micros()<deadline){
                    if(ready.await(100,TimeUnit.MILLISECONDS)){
                        if(cancelled.getAsBoolean() || micros()>=deadline)return null;
                        return reader.read(manager,since);
                    }
                }
            }finally{app.unregisterReceiver(receiver);}
        }catch(InterruptedException interrupted){Thread.currentThread().interrupt();}
        catch(RuntimeException unavailable){return null;}
        return null;
    }
}
