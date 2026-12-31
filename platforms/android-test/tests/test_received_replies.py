"""Source-only: compile the Android bridge and exercise a memory-backed peer."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ReceivedReplies(unittest.TestCase):
    def test_bridge_gate_and_cleanup(self):
        studio = (ROOT/'src/local/lumatess/preview/LocalStudio.java').read_text('utf-8')
        request = studio.split('void request(int id,', 1)[1].split('private static void keys', 1)[0]
        gate = 'receipt.beginCapture(setup==null && !body.has("setupDevice") && host.replyCaptureEnabled());'
        self.assertEqual(studio.count('receipt.beginCapture('), 1)
        self.assertLess(request.index(gate), request.index('result=handle('))
        self.assertLess(request.index('finally{receipt.endCapture();'), request.index('reply(id,result,receipt.metadata());'))
        self.assertIn('boolean capture=receipt.replies!=null;', studio)
        self.assertIn('details,versions,null,receipt.discovery()', studio)

    def test_only_verified_status_and_lamp_can_publish_staged_reads(self):
        studio = (ROOT/'src/local/lumatess/preview/LocalStudio.java').read_text('utf-8')
        self.assertLess(studio.index('setup.authorize(op,'), studio.index('receipt.stageControls(host.replyCaptureEnabled())'))
        self.assertEqual(studio.count('stageControlReads(receipt.pendingControls)'), 2)
        self.assertIn('setup==completion && !closed && !setup.stale()', studio)
        self.assertIn('result.optBoolean("setupVerified")', studio)
        self.assertIn('setup.acknowledged && "acknowledged".equals(result.optString("lightOutcome"))', studio)
        self.assertLess(studio.index('receipt.completeControls('), studio.index('reply(id,result,receipt.metadata())'))
        adapter = (ROOT/'studio/android.js').read_text('utf-8')
        self.assertIn("op==='probe' && result.setupVerified===true", adapter)
        self.assertIn("op==='light' && result.lightOutcome==='acknowledged'", adapter)

    def test_native_lamp_diagnostics_are_one_way_and_verified(self):
        root = ROOT/'src/local/lumatess/preview'
        host = (root/'StudioActivity.java').read_text('utf-8')
        native = (root/'LocalStudio.java').read_text('utf-8').split('checkRecoveryLamp(', 1)[1].split('private JSONObject handle(', 1)[0]
        self.assertIn('host.replyCaptureEnabled()?new ReceivedReplies():null', native)
        self.assertIn('session.stageControlReads(staged)', native)
        self.assertEqual(native.count('setup.light('), 1)
        self.assertNotIn('ModeSocket.observe(', native)
        self.assertIn('if(acknowledged && requested && replies!=null)publishLampReads(replies);', host)
        self.assertIn('finishRecovery(run,false,null)', host)
        publisher = host.split('private void publishLampReads(',1)[1].split('private void finishRecovery(',1)[0]
        for guard in ('replyCaptureEnabled()', 'RETURN_URL.equals(web.getUrl())', 'location.href===', 'lumatess-verified-lamp'):
            self.assertIn(guard, publisher)
        for forbidden in ('JavascriptInterface', 'SetupLog', 'localStorage', 'send('):
            self.assertNotIn(forbidden, publisher)

    def test_native_replies(self):
        sdk = Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or
                   Path.home()/'AppData/Local/Android/Sdk')/'platforms/android-35/android.jar'
        layout = Path(os.getenv('WEATHER_LAYOUTLIB') or
                      Path.home()/'AppData/Local/Programs/Android Studio/plugins/design-tools/lib/layoutlib.jar')
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as classes:
            subprocess.run(['javac', '-proc:none', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                            '-cp', str(sdk), '-sourcepath', 'src', '-d', classes, 'tests/ReceivedRepliesTest.java',
                            'tests/OriginalPlayerTest.java'],
                           cwd=ROOT, check=True, timeout=45)
            subprocess.run(['java', '-ea', '-cp', os.pathsep.join((classes, str(layout))),
                            'local.lumatess.preview.ReceivedRepliesTest', classes, ROOT.parents[1]/'app/resources/originals'],
                           cwd=ROOT, check=True, timeout=20)


if __name__ == '__main__':
    unittest.main()