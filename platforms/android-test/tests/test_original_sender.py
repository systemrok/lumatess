"""JVM tests of the actual standalone sender; stage gallery assets only, never an APK."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parents[1]
SRC = HERE/'src/local/lumatess/preview'
ROOT = HERE.parents[1]

class OriginalSender(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(HERE))
        from build import assets  # assets() only; main() builds the APK and is never invoked.
        cls.tmp = tempfile.TemporaryDirectory(dir=os.getenv('TMPDIR'))
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.base = Path(cls.tmp.name)
        assets(cls.base/'gallery', legacy_ui=False)
        cls.sdk = Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or Path.home()/'AppData/Local/Android/Sdk')/'platforms/android-35/android.jar'
        cls.layout = Path(os.getenv('WEATHER_LAYOUTLIB') or Path.home()/'AppData/Local/Programs/Android Studio/plugins/design-tools/lib/layoutlib.jar')

    def fixture(self, name, sources, *args, helpers=()):
        for src in sources:
            self.assertTrue((SRC/(src+'.java')).is_file(), 'Missing production '+src)
        classes = self.base/name
        classes.mkdir()
        subprocess.run(['javac', '--release', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-cp', str(self.sdk), '-sourcepath', os.pathsep.join((str(SRC.parents[2]), str(HERE/'tests'))), '-d', str(classes), *(SRC/(src+'.java') for src in sources), HERE/'tests'/(name+'.java'), *(HERE/'tests'/(helper+'.java') for helper in helpers)], check=True)
        subprocess.run(['java', '-ea', '-cp', os.pathsep.join((str(classes), str(self.layout))), 'local.lumatess.preview.'+name, self.base, ROOT/'app/resources/originals', *args], check=True)

    def test_catalog(self):
        self.fixture('OriginalCatalogTest', ['OriginalCatalog'])

    def test_request(self):
        self.fixture('OriginalRequestTest', ['OriginalRequest'])

    def test_identity(self):
        self.fixture('OriginalIdentityTest', ['OriginalIdentity'])

    def test_restricted(self):
        self.assertTrue('OriginalIdentity.playback(' in (SRC/'LocalStudio.java').read_text(encoding='utf8'),
                        'New still relies on passive-only identity on restricted Android')
        self.fixture('OriginalRestrictedTest', ['OriginalIdentity','OriginalPlayer','ModeSocket'], helpers=('OriginalPlayerTest',))

    def test_bridge(self):
        source=(SRC/'LocalStudio.java').read_text(encoding='utf-8')
        self.assertIn('OriginalPlayer.play(', source)
        # Probe evidence stays native: do not use the display field or overwrite inventory.
        self.assertIn('selectedMac=inventoryMac;originalProbeMac=modeMac;', source)
        self.assertIn('OriginalIdentity.selectionMac(prior,selectedMac,originalProbeMac),request.expectedMac,', source)
        play=source.split('if(op.equals("studio/device/play") && b.has("originalSlug")){',1)[1].split('return receipt.originalSuccess',1)[0]
        self.assertIn('final Inet4Address source=modeSource;',play)
        self.assertIn('final String iface=modeInterface;',play)
        self.assertNotIn('storageMacAddress',play)
        # A recreated WebView cannot start another device transfer while the old one closes.
        self.assertIn('static final AtomicBoolean busy=', source)
        self.assertIn('cancelOriginal(int id)', source)
        self.assertIn('result=receipt.originalFailure(e)', source)
        self.assertIn('return receipt.originalSuccess(request.slug,result);', source)
        classes=self.base/'bridge'; classes.mkdir()
        subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-implicit:none','-cp',str(self.sdk),'-sourcepath',str(SRC.parents[2]),'-d',str(classes),SRC/'LocalStudio.java'],check=True)

    def test_transmit(self):
        subprocess.run(['node', HERE/'tests/original-wire-reference.mjs', self.base], check=True)
        self.fixture('OriginalPlayerTest', ['OriginalPlayer', 'OriginalCatalog', 'OriginalSlots', 'ModeSocket'])
        self.fixture('OriginalLoopbackTest', ['OriginalPlayer', 'OriginalCatalog', 'OriginalSlots', 'ModeSocket'])

if __name__ == '__main__': unittest.main()
