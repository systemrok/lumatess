"""Offline diagnostics values and wiring only. Never launch a screen or transport."""
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'src/local/lumatess/preview'


class DiagnosticsTest(unittest.TestCase):
    def test_process_history(self):
        with tempfile.TemporaryDirectory() as temp:
            fixture = Path(temp) / 'Values.java'
            fixture.write_text(r"""package local.lumatess.preview;
import local.lumatess.preview.SetupLog.Diagnostics;
class Values {
    public static void main(String[] args) {
        String first=Diagnostics.session(1,true);
        assert first.matches("[a-f0-9]{8} WebView 1 foreground");
        assert Diagnostics.session(2,false).equals(first.substring(0,8)+" WebView 2 background");
        assert Diagnostics.clean(" A|B\nC\u2028D\u202eE ").equals("A B C D E");
        assert Diagnostics.clean(new String(new char[150]).replace('\0','x')).length()==140;
        Diagnostics.Link link=new Diagnostics.Link();
        assert link.text().equals("default=? validated=? VPN=? Wi-Fi enabled=? connected=? validated=?");
        link.transport=Diagnostics.Transport.cellular;
        link.validated=true;link.vpn=true;link.enabled=true;link.connected=true;link.wifiValidated=false;
        link.frequency=2437;link.rssi=-54;link.prefix=24;
        assert link.text().equals("default=cellular validated=yes VPN=yes Wi-Fi enabled=yes connected=yes validated=no 2437 MHz ch6 -54 dBm prefix=/24");
        for(int[] pair:new int[][]{{2412,1},{2472,13},{2484,14},{5180,36},{5935,2},{5955,1},{7115,233},{58320,1}}){
            link.frequency=pair[0];
            assert link.text().contains(" ch"+pair[1]+" ");
            assert link.text().length()<=140;
        }
        link.rssi=-127;link.frequency=-1;link.prefix=33;
        assert link.text().endsWith("validated=no");
        link.frequency=2413;link.prefix=0;
        assert link.text().endsWith("2413 MHz prefix=/0");
        link.connected=false;
        assert link.text().endsWith("connected=no validated=?");
        Diagnostics d=new Diagnostics();
        link.connected=true;link.frequency=5180;link.prefix=24;link.rssi=-54;
        d.observe(link,0);
        link.rssi=-56;
        d.observe(link,1);
        assert d.history().isEmpty(); // Signal jitter alone is not a network transition.
        for(int i=1;i<=70;i++){
            link.frequency=5955+5*i;
            d.observe(link,i);
            d.observe(link,i+100);
        }
        Diagnostics.Change[] rows=d.history().toArray(new Diagnostics.Change[0]);
        assert rows.length==32;
        for(int i=0;i<32;i++){
            assert rows[i].value.contains(" "+(5955+5*(39+i))+" MHz ");
            assert rows[i].value.contains(" -56 dBm ");
            assert rows[i].time.equals(String.format(java.util.Locale.ROOT,"16:00:00.%03d",39+i));
        }
        d.history().clear();
        assert d.history().size()==32;
        System.out.print(Diagnostics.script("https://offline.lumatess.invalid/studio.html",
            "https://offline.lumatess.invalid/studio.html?setupReturn=1", "{\"OS\":\"Android\"}"));
    }
}""", encoding='utf8')
            sources = [SRC / (name + '.java') for name in
                       ('SetupLog', 'ApNetworkCheck', 'ApLinkProof', 'SmartEncoding', 'TittleStatus')]
            subprocess.run(['javac', '-proc:none', '--release', '8', '-Xlint:-options', '-encoding',
                            'UTF-8', '-d', temp, *sources, fixture], check=True)
            script = subprocess.check_output(['java', '-ea', '-Duser.timezone=America/Los_Angeles',
                                              '-cp', temp, 'local.lumatess.preview.Values'], text=True)
            # The queued update must check the actual document, even after navigation.
            subprocess.run(['node', '-e', r"""
const assert = require('node:assert/strict');
const vm = require('node:vm');
const update = new vm.Script(require('node:fs').readFileSync(0, 'utf8'));
const root = 'https://offline.lumatess.invalid/studio.html';
for (const href of [root, root+'#lamp', root+'?setupReturn=1#lamp', root+'x', root+'?other',
                    'https://other.invalid/studio.html','https://offline.lumatess.invalid.other.invalid/studio.html']) {
    const events = [], window = {dispatchEvent: e => events.push(e.type)};
    update.runInNewContext({location:{href,hash:new URL(href).hash}, window, Event});
    if ([root,root+'#lamp',root+'?setupReturn=1#lamp'].includes(href)) {
        assert.equal(window.lumatessDiagnostics.OS,'Android');
        assert.deepEqual(events,['lumatess-diagnostics']);
    } else {
        assert.equal(window.lumatessDiagnostics,undefined);
        assert.deepEqual(events,[]);
    }
}
"""], input=script, text=True, check=True)


    def test_only_standalone_pushes_projected_fields(self):
        import re
        studio = (SRC/'StudioActivity.java').read_text(encoding='utf8')
        self.assertIn('private void publishDiagnostics()', studio)
        publisher = studio.split('private void publishDiagnostics()', 1)[1].split('\n    }', 1)[0]
        self.assertRegex(publisher, r'(?s)local==null.*!ServerBase.OFFLINE.equals\(currentBase\).*return;'
                                    r'.*!logDocument\(ServerBase.OFFLINE,web.getUrl\(\)\).*return;'
                                    r'.*web.evaluateJavascript\(Diagnostics.script\(ServerBase.OFFLINE\+"studio.html",RETURN_URL,')
        self.assertIn('if(offline && web==v)publishSetupLog();', studio)
        self.assertIn('publishDiagnostics();', studio.split('private void publishSetupLog()', 1)[1].split('\n    }',1)[0])
        self.assertIn('Diagnostics.session(viewNumber,resumed)', publisher)
        self.assertIn('viewNumber=++standaloneViews', studio)
        self.assertEqual(studio.count('addJavascriptInterface('), 2)
        for method in ('onResume', 'onPause'):
            self.assertIn('publishDiagnostics();', studio.split('void '+method+'()',1)[1].split('}',1)[0])
        producer = studio.split('// Passive diagnostics',1)[1].split('// The original WebView',1)[0]
        self.assertEqual(set(re.findall(r'field\(out,"([^"]+)"',producer)),
                         {'Device','OS','OS build','Security','Architecture','Runtime','Display',
                          'Permissions','Network','Power','Session','Capabilities'})
        self.assertIn('Diagnostics.clean(',producer)
        for token in ('Build.MANUFACTURER','Build.MODEL','Build.VERSION.RELEASE','Build.VERSION.SDK_INT',
                      'Build.ID','Build.VERSION.SECURITY_PATCH','Build.SUPPORTED_ABIS','getCurrentWebViewPackage',
                      'versionName','getPhysicalWidth','getPhysicalHeight','densityDpi','ACCESS_FINE_LOCATION',
                      'ACCESS_COARSE_LOCATION','isLocationEnabled','NEARBY_WIFI_DEVICES','isPowerSaveMode',
                      'isBackgroundRestricted','getActiveNetwork','TRANSPORT_WIFI','TRANSPORT_VPN',
                      'NET_CAPABILITY_VALIDATED','isWifiEnabled','isConnected','getFrequency','getRssi',
                      'getPrefixLength','"changes"','"time"','"value"'):
            self.assertIn(token,producer)
        for token in ('getSSID','getBSSID','getMacAddress','getIpAddress','getHostAddress','getNetworkId',
                      'FINGERPRINT','SERIAL','getSerial','ANDROID_ID','Build.USER','getUserAgent','getScanResults',
                      'startScan','requestPermissions','requestNetwork','registerNetworkCallback','bindProcess',
                      'getSharedPreferences','new Thread','postDelayed','getMessage(','SetupLog.snapshot'):
            self.assertNotIn(token,producer)
        screen = (SRC/'SetupScreen.java').read_text(encoding='utf8')
        for method in ('onResume()', 'details(String network,String info)'):
            body = screen.split('void '+method,1)[1].split('\n    }',1)[0]
            self.assertIn('StudioActivity.sampleNetwork(this)',body)


if __name__ == '__main__':
    unittest.main()
