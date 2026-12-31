"""Pure policy and static wiring. No Activity, setup sender or credentials."""
from pathlib import Path
import subprocess, tempfile, unittest

SRC=Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'
def java(name):return (SRC/(name+'.java')).read_text(encoding='utf8')

class HomeReturn(unittest.TestCase):
    def test_home_hint_and_return_bands(self):
        self.assertIn('static String homeHint(',java('SmartPolicy'),'missing AP hint policy')
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'Home.java'
            p.write_text(r'''package local.lumatess.preview;
class Home {
    public static void main(String[] args){
        String b="02:11:22:33:44:54";
        for(String raw:new String[]{null,"<unknown ssid>","0x112233","\"Tittle-AP\"","\"  \"","\"<unknown ssid>\""})
            assert SmartPolicy.homeHint(raw,b).isEmpty();
        assert SmartPolicy.homeHint("\" Home λ \"",b).equals(" Home λ ");
        assert SmartPolicy.homeHint("\"Home\"","02:00:00:00:00:00").isEmpty();
        for(int mhz:new int[]{2412,5180,6135}){
            assert SmartPolicy.homeReturn("Home",b,mhz);
            assert !SmartPolicy.homeReturn("Tittle-AP",b,mhz);
            assert !SmartPolicy.homeReturn("Home","",mhz);
        }
        assert !SmartPolicy.homeReturn("Home",b,0);
    }
}''',encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            SRC/'SmartEncoding.java',SRC/'SmartPolicy.java',p],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.Home'],check=True)

    def test_ap_picker_is_ephemeral_and_drops_the_previous_password(self):
        ui=java('ApSetupActivity')
        self.assertIn('SmartScan.apNames(',ui)
        self.assertIn('nameMenu=attachNameMenu(name,this::chooseName)',ui)
        self.assertIn('if(!value.equals(name.getText().toString()))',ui)
        self.assertIn('if(!homeHint.isEmpty() && !nameEdited && !hasPassword())',ui)
        self.assertIn('clearNetworkPassword()',ui)
        self.assertIn('SmartRadioHints.MAX_AGE_US',ui)
        self.assertIn('nameMenu=null',ui)
        self.assertNotIn('startScan(',ui)
        self.assertNotIn('apNames',ui.split('void onSaveInstanceState(')[1].split('private void openSettings(')[0])

    def test_hint_is_used_once_not_restored_or_submitted(self):
        ui=java('ApSetupActivity')
        self.assertIn('name.setText(homeHint);name.setSelection(name.length());nameEdited=false;',ui)
        self.assertIn('if(stale(gen) || name==null || !draftLive())return;',ui)
        self.assertRegex(ui,r'onTextChanged\(CharSequence s,int start,int before,int count\)\{\s*nameEdited=true;')
        self.assertIn('nameEdited=draftSsid!=null;',ui)
        self.assertIn('String ssid=name.getText().toString();',ui)
        self.assertIn('stageDraft(ssid,null,secret);',ui)
        self.assertNotIn('homeHint',ui.split('void onSaveInstanceState(')[1].split('private void openSettings(')[0])
        self.assertEqual(ui.count('.send('),1)
        self.assertIn('SmartPolicy.homeReturn(ssid,radio,frequency)',java('SmartWifi'))
        self.assertIn('Purpose.SMART_RETURN:Purpose.AP',java('SmartWifi'))
        self.assertIn('!home.equals(wifi.ssid)',ui)
        self.assertIn('!net.bssid.equals(wifi.radio)',ui)

    def test_no_report_correlates_only_this_hotspot_and_a_complete_scan(self):
        self.assertTrue((SRC/'ApHomeMatch.java').is_file(),'missing recovery policy')
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'Match.java'
            p.write_text(r'''package local.lumatess.preview;
class Match {
    public static void main(String[] args){
        String ap="62:01:94:aa:bb:cc",ip="10.0.0.2",other="10.0.0.3";
        String[] row={"Desk","60:01:94:aa:bb:cc"};
        ApHomeMatch scan=new ApHomeMatch();
        assert scan.match(ap)==null && !scan.conflicted() && !scan.invalid();
        scan.put(other,new String[]{"Desk","60:01:94:aa:bb:cd"});
        assert scan.match(ap)==null;
        scan.put(ip,row);scan.put(ip,row);
        assert ip.equals(scan.match(ap.toUpperCase()));
        for(String wrong:new String[]{null,"",row[1],"02:00:00:00:00:00","62:01:94:aa:bb:cf","63:01:94:aa:bb:cc"})assert scan.match(wrong)==null;
        scan.put(ip,new String[]{"Other",row[1]});assert scan.match(ap)==null;
        scan=new ApHomeMatch();scan.put(ip,row);scan.put(other,row);assert scan.match(ap)==null && scan.conflicted();
        scan=new ApHomeMatch();scan.put(ip,row);scan.remove(other);assert scan.match(ap)==null;
        scan=new ApHomeMatch();scan.put(ip,new String[]{"","60:01:94:aa:bb:cc"});assert scan.match(ap)==null && scan.invalid();
    }
}''',encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            SRC/'SmartEncoding.java',SRC/'ApHomeMatch.java',SRC/'TittleStatus.java',p],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.Match'],check=True)
        ui=java('ApSetupActivity')
        self.assertIn('hotspot=link.radio',ui)
        self.assertIn('rows.match(hotspot)',ui)
        self.assertLess(ui.index('rows.match(hotspot)'),ui.index('SetupCompletion.identify(wifi,address,row[1],row[0]'))
        self.assertLess(ui.index('SetupCompletion.identify(wifi,report.address'),ui.index('WifiDiscovery.discoverForRecovery('))
        self.assertIn('report.unique(rows)',ui)
        self.assertIn('!stillHome(obs,net)',ui)
    def test_receipt_art_depends_on_saved_and_verified_lamp(self):
        receipt=java('StudioActivity').split('private void showReceipt(')[1]
        self.assertIn('if(saved){',receipt)
        self.assertIn('WaterfallView.receiptImage(success)',receipt)
        self.assertIn('"ok".equals(status) && run.acknowledged',receipt)
        self.assertIn('static Bitmap receiptImage(boolean lit)',java('WaterfallView'))
        self.assertNotIn('receiptImage(',java('ApSetupActivity'))