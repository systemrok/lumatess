"""Offline radio candidate policy only. No Android UI, Wi-Fi or provisioning."""
from pathlib import Path
import subprocess
import tempfile
import unittest

SRC=Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'

class RadioHints(unittest.TestCase):
    def test_target_filter(self):
        self.assertTrue((SRC/'SmartRadioHints.java').is_file(), 'No cross-band candidate filter')
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'Hints.java'
            p.write_text(r"""package local.lumatess.preview;
class Hints {
    static final String sender="aa:01:02:03:04:05", one="aa:01:02:03:04:06", two="aa:01:02:03:04:07";
    static final long now=100000000L;
    public static void main(String[] args){
        for(int band:new int[]{5220,6135}){
            SmartRadioHints h=new SmartRadioHints("Home",sender,band,now,0);
            for(String name:new String[]{null,"home"," Home","Home ","","Other","<unknown ssid>"})h.add(name,one,2412,-42,now);
            for(String radio:new String[]{null,sender,sender.toUpperCase(),"00:00:00:00:00:00","02:00:00:00:00:00","ab:01:02:03:04:06"})h.add("Home",radio,2412,-42,now);
            for(int f:new int[]{0,2413,2485,5220,6135})h.add("Home",one,f,-42,now);
            for(long t:new long[]{0,now+1,now-30000001})h.add("Home",one,2412,-42,t);
            assert h.sorted().isEmpty();
            h.add("Home",one,2412,-50,now-500);
            h.add("Home",one.toUpperCase(),2412,-75,now-200);
            h.add("Home",one,2412,-40,now-600);
            assert h.sorted().size()==1 && h.sorted().get(0).dbm==-75;
            assert h.suggestion(false,true).equals(one);
            assert h.suggestion(true,true)==null && h.suggestion(false,false)==null;
            h.add("Home",two,2462,-55,now);
            assert h.sorted().size()==2 && h.sorted().get(0).bssid.equals(two);
            assert two.equals(h.suggestion(false,true));
            assert h.suggestion(true,true)==null && h.suggestion(false,false)==null;
        }
        for(int f:new int[]{2412,0}){
            SmartRadioHints h=new SmartRadioHints("Home",sender,f,now,0);
            h.add("Home",one,2412,-50,now);assert h.sorted().isEmpty();
        }
        SmartRadioHints refreshed=new SmartRadioHints("Home",sender,5220,now,now-5);
        refreshed.add("Home",one,2412,-50,now-6);assert refreshed.sorted().isEmpty();
        refreshed.add("Home",two,2412,-50,now);assert two.equals(refreshed.suggestion(false,true));
    }
}""",encoding='utf8')
            subprocess.run(['javac','-proc:none','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            '-sourcepath',str(SRC.parents[2]),p],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.Hints'],check=True,timeout=8)

    def test_scan_adapter(self):
        # Real SmartScan with inert framework classes. No activity, system service or radio.
        with tempfile.TemporaryDirectory() as d:
            def stub(path,body):
                dest=Path(d)/path
                dest.parent.mkdir(parents=True,exist_ok=True)
                dest.write_text(body,encoding='utf8')
            stub('android/os/Build.java','package android.os; public class Build {public static class VERSION {public static int SDK_INT;}}')
            stub('android/os/SystemClock.java','package android.os; public class SystemClock {public static long now=100000000000L; public static long elapsedRealtimeNanos(){return now;}}')
            stub('android/content/Context.java',r"""package android.content;
public class Context {
    public static final int RECEIVER_NOT_EXPORTED=4;
    public BroadcastReceiver listener;
    public android.net.wifi.WifiManager wifi=new android.net.wifi.WifiManager(this);
    public Context getApplicationContext(){return this;}
    public <T>T getSystemService(Class<T> t){return t.cast(wifi);}
    public Intent registerReceiver(BroadcastReceiver r,IntentFilter f){assert listener==null;listener=r;return null;}
    public Intent registerReceiver(BroadcastReceiver r,IntentFilter f,int flags){assert flags==4;return registerReceiver(r,f);}
    public void unregisterReceiver(BroadcastReceiver r){assert listener==r;listener=null;}
}""")
            stub('android/content/Intent.java',r"""package android.content;public class Intent {
    public String getAction(){return "results";}
    public boolean getBooleanExtra(String k,boolean fallback){return true;}
}""")
            stub('android/content/IntentFilter.java','package android.content;public class IntentFilter {public IntentFilter(String s){}}')
            stub('android/content/BroadcastReceiver.java','package android.content;public abstract class BroadcastReceiver {public abstract void onReceive(Context c, Intent i);}')
            stub('android/net/wifi/ScanResult.java',r"""package android.net.wifi;
public class ScanResult {
    public String SSID="Home",BSSID="aa:12:34:56:78:90";
    public int frequency=2412,level=-65;public long timestamp=99999999;
    public ScanResult getWifiSsid(){return this;}
    public byte[] raw;
    public byte[] getBytes(){return raw!=null?raw:SSID.getBytes(java.nio.charset.StandardCharsets.UTF_8);}
}""")
            stub('android/net/wifi/WifiManager.java',r"""package android.net.wifi;
import android.content.*;
public class WifiManager {
    public static final String SCAN_RESULTS_AVAILABLE_ACTION="results",EXTRA_RESULTS_UPDATED="updated";
    private final Context app;public int requests,reads;public String mode="ok";
    public ScanResult row=new ScanResult();
    public WifiManager(Context ctx){app=ctx;}
    public java.util.List<ScanResult> rows;
    public java.util.List<ScanResult> getScanResults(){reads++;return rows==null?java.util.Collections.singletonList(row):rows;}
    public boolean startScan(){
        requests++;
        if(mode.equals("denied"))throw new SecurityException();
        if(mode.equals("throttled"))return false;
        if(mode.equals("expired")){android.os.SystemClock.now+=6000000000L;return true;}
        app.listener.onReceive(app,new Intent());return true;
    }
}""")
            stub('local/lumatess/preview/SmartWifi.java',r"""package local.lumatess.preview;
class SmartWifi {String ssid="Home",radio="ac:12:34:56:78:90";int frequency=5220;}
""")
            stub('ScanProbe.java',r"""package local.lumatess.preview;
import android.content.Context;
class ScanProbe {
    public static void main(String[] args){
        for(int api:new int[]{28,35}){
            android.os.Build.VERSION.SDK_INT=api;android.os.SystemClock.now=100000000000L;
            Context ap=new Context();
            android.net.wifi.ScanResult r=ap.wifi.row;
            r.SSID=" Home λ ";r.BSSID=null;
            assert SmartScan.apNames(ap,false,()->false).containsKey(" Home λ ") && ap.wifi.requests==0;
            android.net.wifi.ScanResult duplicate=new android.net.wifi.ScanResult();
            duplicate.SSID=r.SSID;duplicate.timestamp--;
            ap.wifi.rows=java.util.Arrays.asList(null,r,duplicate,new android.net.wifi.ScanResult());
            java.util.Map<String,Long> menu=SmartScan.apNames(ap,false,()->false);
            assert menu.size()==2 && menu.get(r.SSID)==r.timestamp && menu.containsKey("Home");
            ap.wifi.rows=null;
            for(String invalid:new String[]{"","  ","Tittle-AP","<unknown ssid>","<redacted>","bad\n","a\u202eb","\ufffd","abcdefghijklmnopqrstuvwxyzabcdefg"}){
                r.SSID=invalid;assert SmartScan.apNames(ap,false,()->false).isEmpty():invalid;
            }
            r.SSID="Other";
            for(int mhz:new int[]{2413,5180,6135}){
                r.frequency=mhz;assert SmartScan.apNames(ap,false,()->false).isEmpty();
            }
            r.frequency=2484;
            for(long seen:new long[]{0,1,69999999,100000001}){
                r.timestamp=seen;assert SmartScan.apNames(ap,false,()->false).isEmpty();
            }
            r.timestamp=100000000;r.raw=new byte[]{(byte)0xff};
            assert SmartScan.apNames(ap,false,()->false).isEmpty()==(api>=33);
            r.raw=null;
            assert SmartScan.apNames(ap,true,()->true).isEmpty() && ap.wifi.requests==0;
            assert SmartScan.apNames(ap,true,()->false).containsKey("Other") && ap.wifi.requests==1 && ap.listener==null;
            ap.wifi.mode="denied";
            assert SmartScan.apNames(ap,true,()->false).isEmpty() && ap.listener==null;
            Context c=new Context();SmartWifi w=new SmartWifi();
            assert SmartScan.cached(c,w).sorted().size()==1 && c.wifi.requests==0;
            c.wifi.row.SSID="home";assert SmartScan.cached(c,w).sorted().isEmpty();c.wifi.row.SSID="Home";
            assert SmartScan.refresh(c,w,()->false).sorted().isEmpty(); // previous cache
            c.wifi.row.timestamp++;assert SmartScan.refresh(c,w,()->false).sorted().size()==1;
            assert c.wifi.requests==2 && c.listener==null;
            int reads=c.wifi.reads;
            for(String mode:new String[]{"denied","throttled","expired"}){
                c.wifi.mode=mode;int prior=c.wifi.requests;
                assert SmartScan.refresh(c,w,()->false)==null && c.listener==null && c.wifi.requests==prior+1;
            }
            assert SmartScan.refresh(c,w,()->true)==null;
            w.frequency=2412;
            assert SmartScan.cached(c,w)==null && SmartScan.refresh(c,w,()->false)==null;
            assert c.wifi.requests==5 && c.wifi.reads==reads && c.listener==null;
        }
    }
}""")
            subprocess.run(['javac','-proc:none','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            '-sourcepath',d,Path(d)/'ScanProbe.java',SRC/'SmartScan.java',SRC/'SmartRadioHints.java',
                            SRC/'SmartPolicy.java',SRC/'SmartEncoding.java'],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.ScanProbe'],check=True,timeout=8)
