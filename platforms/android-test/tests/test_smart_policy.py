"""Offline value-policy checks only. No Android runtime, wizard, sockets or credentials."""
from pathlib import Path
import subprocess
import tempfile
import unittest

SRC=Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'

class SmartPolicyTest(unittest.TestCase):
    def test_network_match(self):
        self.assertTrue((SRC/'SmartPolicy.java').is_file(), 'Missing sender policy')
        self.assertIn('class Device', (SRC/'SmartPolicy.java').read_text(encoding='utf8'))
        self.assertIn('static boolean crossBand(', (SRC/'SmartPolicy.java').read_text(encoding='utf8'))
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'Policy.java'
            p.write_text(r"""package local.lumatess.preview;
class Policy {
    static void observations(String a){
        SmartPolicy.Observed hex=SmartPolicy.observe("0xfffe",a);
        assert hex==null || !SmartPolicy.matches(hex.ssid,hex.radio,"Home",a,true) : "manual override of hex SSID";
        String hidden="<unknown ssid>",redacted="02:00:00:00:00:00";
        for(String missing:new String[]{null,"",hidden}){
            SmartPolicy.Observed seen=SmartPolicy.observe(missing,a);
            assert seen.ssid.isEmpty() && seen.radio.equals(a);
            assert SmartPolicy.matches(seen.ssid,seen.radio,"Home",a,true);
            assert !SmartPolicy.matches(seen.ssid,seen.radio,"Home",a,false);
        }
        for(String missing:new String[]{null,"",redacted}){
            SmartPolicy.Observed seen=SmartPolicy.observe("\"Home\"",missing);
            assert seen.ssid.equals("Home") && seen.radio.isEmpty();
            assert SmartPolicy.matches(seen.ssid,seen.radio,"Home",a,true);
            assert !SmartPolicy.matches(seen.ssid,seen.radio,"Other",a,true);
        }
        String boundary="éééééééééééééééé";
        for(String exact:new String[]{hidden," Home ","0xfffe","a\"b",boundary}){
            SmartPolicy.Observed seen=SmartPolicy.observe("\""+exact+"\"",a.toUpperCase(java.util.Locale.ROOT));
            assert seen.ssid.equals(exact) && seen.radio.equals(a);
            assert SmartPolicy.matches(seen.ssid,seen.radio,exact,a,false);
            assert !SmartPolicy.matches(seen.ssid,seen.radio,"Other",a,true);
        }
        for(String bad:new String[]{"0xfffe","fffe","Home"," ","<unknown SSID>","\"","\"\"","\"Home","Home\"",
                "\"a\0b\"","\"a\rb\"","\"a\nb\"","\"\ud800\"","\""+boundary+"a\""}){
            assert SmartPolicy.observe(bad,a)==null;
            assert SmartPolicy.observe(bad,redacted)==null;
        }
        for(String bad:new String[]{" ","bad",a+" ","00:00:00:00:00:00","01:00:00:00:00:01","ff:ff:ff:ff:ff:ff"}){
            assert SmartPolicy.observe("\"Home\"",bad)==null;
            assert SmartPolicy.observe(hidden,bad)==null;
        }
    }
    static void verifyDeadlines(){
        long ms=1000000L;
        SmartPolicy.Verification first=new SmartPolicy.Verification(true,100*ms,30000*ms);
        assert first.end==10100*ms;
        assert first.connectMs(100*ms)==4000;
        assert first.retry(4100*ms,true);
        assert !first.retry(4200*ms,true);
        assert first.connectMs(4600*ms)==5500;
        assert first.connectMs(first.end)==0;
        SmartPolicy.Verification second=new SmartPolicy.Verification(false,100*ms,30000*ms);
        assert second.end==5100*ms && !second.retry(200*ms,true);
        SmartPolicy.Verification clipped=new SmartPolicy.Verification(true,100*ms,6000*ms);
        assert clipped.end==6000*ms && clipped.connectMs(100*ms)==5900;
        assert !clipped.retry(3500*ms+1,true);
        assert !new SmartPolicy.Verification(true,0,10000*ms).retry(4000*ms,false);
    }
    public static void main(String[] args){
        verifyDeadlines();
        assert SmartPolicy.Outcome.UNCONFIRMED.message.contains("waterfall");
        byte[] expectedFrame=new byte[25];
        for(int i=0;i<25;i++){
            byte[] mismatch=expectedFrame.clone();mismatch[i]=42;
            String field=i<2?"HEADER":i<12?"NAME":i==12?"SEPARATOR":i<19?"MAC":i<23?"IP":"TERMINATOR";
            assert SmartPolicy.mismatchField(expectedFrame,mismatch).equals("SMART_REPLY_"+field);
        }
        assert SmartPolicy.mismatchField(expectedFrame,new byte[24]).equals("FINISH_REPLY_MISMATCH");
        String a="02:00:00:00:00:ab",b="02:00:00:00:00:cd";
        observations(a);
        for(String blank:new String[]{" ","\t", "\u00a0\u3000", "\ufeff", "\u2028", "\u0085"}){
            assert !SmartEncoding.ssidText(blank) : "whitespace-only SSID";
            assert !SmartPolicy.matches("","",blank,a,true,2412);
            assert SmartPolicy.observe("\""+blank+"\"",a)==null;
        }
        assert SmartPolicy.matches("",""," Home ",a,true,2412);
        assert !SmartPolicy.matches(" Home ",a,"Home",a,true,2412);
        assert SmartPolicy.matches("Home",a,"Home",a.toUpperCase(java.util.Locale.ROOT),false);
        assert !SmartPolicy.matches("Home",a,"home",a,true);
        assert !SmartPolicy.matches("Home",a,"Home ",a,true);
        assert !SmartPolicy.matches("Home",a,"Home",b,true);
        for(int mhz:new int[]{5180,5745,5935,5955,6135,7115}){
            assert SmartPolicy.crossBand(mhz);
            assert SmartPolicy.matches("Home",a,"Home",b,true,mhz);
            assert !SmartPolicy.matches("Home",a,"Home",b,false,mhz);
            assert !SmartPolicy.matches("Home",a,"Home",a.toUpperCase(java.util.Locale.ROOT),true,mhz);
            assert !SmartPolicy.matches("Home",a,"home",b,true,mhz);
            assert !SmartPolicy.matches("Home",a,"Home","",true,mhz);
            assert !SmartPolicy.matches("Home",a,"Home","03:00:00:00:00:11",true,mhz);
            assert !SmartPolicy.matches("Home","","Home",b,true,mhz);
            assert !SmartPolicy.matches("",a,"Home",b,true,mhz);
            assert !SmartPolicy.matches("Tittle-AP",a,"Tittle-AP",b,true,mhz);
        }
        for(int mhz:new int[]{-1,0,2400,2413,2477,2500,2501,4900,5181,5910,7120,60000}){
            assert !SmartPolicy.matches("Home",a,"Home",a,false,mhz);
            assert !SmartPolicy.matches("Home",a,"Home",b,true,mhz);
        }
        for(int mhz:new int[]{2412,2437,2462,2484}){
            assert !SmartPolicy.crossBand(mhz);
            assert SmartPolicy.matches("Home",a,"Home",a,false,mhz);
            assert !SmartPolicy.matches("Home",a,"Home",b,true,mhz);
            assert SmartPolicy.matches("Home","","Home",b,true,mhz);
        }

        assert !SmartPolicy.matches("Home","","Other",a,true);
        assert !SmartPolicy.matches("",a,"Home",b,true);
        assert !SmartPolicy.matches("",a,"Home",a,false);
        assert !SmartPolicy.matches("Home","","Home",a,false);
        assert SmartPolicy.matches("Home","","Home",a,true);
        assert SmartPolicy.matches("",a,"Home",a,true);
        assert !SmartPolicy.matches("","","Home",a,false);
        assert !SmartPolicy.matches("","","Tittle-AP",a,true);
        assert !SmartPolicy.matches("","","Home","",true);
        for(SmartPolicy.Outcome outcome:SmartPolicy.Outcome.values()){
            assert SmartPolicy.restore(outcome.name(),true)==outcome;
        }
        String complete=SmartPolicy.Outcome.COMPLETE.message.toLowerCase(java.util.Locale.ROOT);
        assert complete.contains("confirmed setup completion") && !complete.contains("join") : "receipt overstates join evidence";
        assert SmartPolicy.restore(null,true)==SmartPolicy.Outcome.INTERRUPTED;
        assert SmartPolicy.restore("invalid",true)==SmartPolicy.Outcome.INTERRUPTED;
        assert SmartPolicy.restore(null,false)==null;
        SmartPolicy.Device seen=new SmartPolicy.Device("Desk",a,"192.0.2.42","2.10");
        assert seen.matches(new SmartPolicy.Device("Desk",a,"192.0.2.42","2.10"));
        assert !seen.matches(new SmartPolicy.Device("Lamp",a,"192.0.2.42","2.10"));
        assert !seen.matches(new SmartPolicy.Device("Desk",b,"192.0.2.42","2.10"));
        assert !seen.matches(new SmartPolicy.Device("Desk",a,"192.0.2.43","2.10"));
        assert !seen.matches(new SmartPolicy.Device("Desk",a,"192.0.2.42","2.5"));
        SmartPolicy.Reports reports=new SmartPolicy.Reports();
        assert !reports.unique();
        assert reports.record(a,"192.0.2.42",true);
        assert reports.record(a,"192.0.2.42",true) && reports.unique();
        assert !reports.record(b,"192.0.2.42",true) && !reports.unique();
        assert !reports.record(a,"192.0.2.42",true);
        reports=new SmartPolicy.Reports();
        assert reports.record(a,"192.0.2.42",true);
        assert !reports.record(a,"192.0.2.43",true);
        reports=new SmartPolicy.Reports();
        assert !reports.record(a,"192.0.2.42",false); // stale/pre-send
        assert !reports.record(a,"192.0.2.42",true);
        for(boolean live:new boolean[]{true,false}) for(long now:new long[]{10,11,12}){
            SmartPolicy.Once once=new SmartPolicy.Once();
            assert once.take(seen,seen,live,now,11)==(live && now<11);
            assert !once.take(seen,seen,true,10,11);
        }
        SmartPolicy.Once once=new SmartPolicy.Once();
        assert !once.take(seen,new SmartPolicy.Device("Desk",b,"192.0.2.42","2.10"),true,1,2);
        assert !once.take(seen,seen,true,1,2);
        assert !new SmartPolicy.Once().take(null,null,true,1,2);
    }
}""",encoding="utf8")
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            SRC/'SmartEncoding.java',SRC/'SmartPolicy.java',p],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.Policy'],check=True)

if __name__=='__main__':unittest.main()
