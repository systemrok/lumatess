"""Offline native idle-renewal tests. No sockets, APK, adb, or dependency downloads."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT/'src/local/lumatess/preview'

class IdleMode(unittest.TestCase):
    def test_bridge_scope(self):
        s = (SRC/'LocalStudio.java').read_text('utf-8')
        self.assertIn('@JavascriptInterface public void cancelMode(int id)', s)
        mode = s.split('if(op.equals("studio/modes/start")){', 1)[1].split('if(!Arrays.asList(', 1)[0]
        self.assertIn('b.remove("reverifyOnExpiry")', mode)
        self.assertEqual(s.count('"reverifyOnExpiry"'), 1)
        self.assertIn('"modeOutcome"', s)
        failure = s.split('catch(CachedModes.Failure e){', 1)[1].split('}catch(JSONException', 1)[0]
        self.assertIn('result.put("idleReason",e.idleReason.name())', failure)
        self.assertEqual(s.count('"idleReason"'), 1)
        self.assertIn('SystemClock::elapsedRealtimeNanos', s)

    def test_music_guard_bridge(self):
        s = (SRC/'LocalStudio.java').read_text('utf-8')
        mode = s.split('if(op.equals("studio/modes/start")){', 1)[1].split('if(!Arrays.asList(', 1)[0]
        self.assertIn('Object verifyActiveMusic=b.remove("verifyActiveMusic")', mode)
        self.assertIn('slug,packet,verifyActiveMusic,new CachedModes.Link()', mode)
        self.assertEqual(s.count('"verifyActiveMusic"'), 1)

    def test_jvm(self):
        sdk = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or
                   Path.home()/'AppData/Local/Android/Sdk')/'platforms/android-35/android.jar'
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as out:
            def run(*args): subprocess.run(args, cwd=ROOT, check=True)
            run('javac', '--release','8','-Xlint:-options','-encoding','UTF-8','-cp',str(sdk),'-sourcepath','src','-d',out,
                str(SRC/'LocalStudio.java'))
            run('javac','-encoding','UTF-8','-cp',out,'-d',out,'tests/CachedModesTest.java','tests/IdleModeTest.java',
                'tests/OriginalIdentityTest.java','tests/AnalogClockTraceTest.java',
                'tests/TittleRenameTest.java','tests/ModeIdentityTest.java','tests/GuardedMusicTest.java')
            for test in ['GuardedMusicTest','IdleModeTest','OriginalIdentityTest','ModeIdentityTest','AnalogClockTraceTest','CachedModesTest']:
                run('java','-ea','-cp',out,'local.lumatess.preview.'+test)

if __name__ == '__main__': unittest.main()
