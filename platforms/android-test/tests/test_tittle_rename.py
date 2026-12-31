"""Source-only JVM fixtures: never build an APK or open a network connection."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT/'src/local/lumatess/preview'


class TittleRename(unittest.TestCase):
    def test_bridge(self):
        studio = (SRC/'LocalStudio.java').read_text('utf-8')
        self.assertIn('if(op.equals("rename"))', studio, 'No native rename dispatch')
        self.assertTrue('modes.matchesRename(' in studio, 'Rename ignores prior mode identity')
        route = studio.split('if(op.equals("rename"))', 1)[1].split('\n        }', 1)[0]
        for guard in ('epoch!=discoveryEpoch', 'closed', 'modes.currentAttempt(', 'expires',
                      'modeSource.equals(WifiPeer.require(', 'modeInterface.equals(', 'openBound(',
                      'selectedStatus=', 'selectedMac=', 'modes.renamed('):
            self.assertIn(guard, route)
        sdk = Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or
                   Path.home()/'AppData/Local/Android/Sdk')/'platforms/android-35/android.jar'
        layout = Path(os.getenv('WEATHER_LAYOUTLIB') or
                      Path.home()/'AppData/Local/Programs/Android Studio/plugins/design-tools/lib/layoutlib.jar')
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as out:
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                            '-cp', str(sdk), '-sourcepath', 'src', '-d', out,
                            'tests/TittleRenameTest.java', 'tests/RenameBridgeFixture.java'], cwd=ROOT, check=True)
            subprocess.run(['java', '-ea', '-cp', os.pathsep.join((out, str(layout))),
                            'local.lumatess.preview.RenameBridgeFixture'], check=True)

    def test_hosted(self):
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as out:
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                            '-sourcepath', 'src', '-d', out, 'tests/PinnedWireTest.java'], cwd=ROOT, check=True)
            subprocess.run(['java', '-ea', '-cp', out, 'local.lumatess.preview.PinnedWireTest'], check=True)
        activity = (SRC/'StudioActivity.java').read_text('utf-8')
        self.assertIn('url.equals(shell+"api/rename")', activity)
        self.assertIn('r.getMethod().equals("POST")', activity)
        self.assertIn('if(base.startsWith("http:"))return denied();', activity)

    def test_status_timing(self):
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as out:
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                            '-sourcepath', 'src', '-d', out, 'tests/TittleRenameTest.java',
                            'tests/StatusTimingTest.java', 'tests/WifiDiscoveryTest.java'], cwd=ROOT, check=True)
            for fixture in ('StatusTimingTest', 'WifiDiscoveryTest'):
                subprocess.run(['java', '-ea', '-cp', out, 'local.lumatess.preview.' + fixture], check=True)

    def test_transaction(self):
        self.assertTrue((SRC/'TittleRename.java').is_file(), 'Missing native rename transaction')
        with tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR')) as out:
            subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8',
                            '-sourcepath', 'src', '-d', out, 'tests/TittleRenameTest.java'], cwd=ROOT, check=True)
            subprocess.run(['java', '-ea', '-cp', out, 'local.lumatess.preview.TittleRenameTest'], check=True)


if __name__ == '__main__': unittest.main()
