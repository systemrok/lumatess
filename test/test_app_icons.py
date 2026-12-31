"""Source-only branding checks. No app, installer or Android SDK required."""
import hashlib
import io
from pathlib import Path
import runpy
import sys
import tempfile
from unittest.mock import patch
import unittest
from xml.etree import ElementTree as ET

from PIL import Image, IcoImagePlugin

ROOT = Path(__file__).resolve().parents[1]
PLATFORMS = ROOT / 'platforms'
DESKTOP = PLATFORMS / 'desktop'
ANDROID = PLATFORMS / 'android-test'
SIZES = (16, 24, 32, 48, 64, 128, 256)


class AppIcons(unittest.TestCase):
    def test_approved_mark(self):
        svg = (ROOT / 'app/public/lumatess-mark.svg').read_bytes()
        self.assertEqual(hashlib.sha256(svg).hexdigest(),
                         '3c2ffc34f804ea996e3082d004bd5b1fee4151cf301ed80430387d1ee049be4e')
        self.assertIn(svg, (ROOT / '.github/docs/prism-tile.svg').read_bytes())
        self.assertIn('!app/public/lumatess-mark.svg', (ROOT / '.dockerignore').read_text().splitlines())

    def test_native_icons_share_one_master(self):
        master = PLATFORMS / 'lumatess.png'
        self.assertTrue(master.is_file(), 'Missing high-resolution native icon')
        with Image.open(master) as image:
            self.assertEqual((image.mode, image.size), ('RGBA', (1024, 1024)))
            self.assertEqual(image.getchannel('A').getextrema(), (0, 255))
            # Pin the approved raster independently of PNG compression metadata.
            self.assertEqual(hashlib.sha256(image.tobytes()).hexdigest(),
                             '34e9b6961b259205229401bea4ad175e0864f9a4f4f1731a8c0f20155729d621')
            with Image.open(DESKTOP / 'lumatess.ico') as win:
                assert isinstance(win, IcoImagePlugin.IcoImageFile)
                self.assertEqual(win.ico.sizes(), {(n, n) for n in SIZES})
                for size in win.ico.sizes():
                    self.assertEqual(win.ico.getimage(size).tobytes(),
                                     image.resize(size, Image.Resampling.LANCZOS).tobytes(), size)
            output = io.BytesIO()
            with patch.object(sys, 'path', [str(DESKTOP), *sys.path]):
                runpy.run_path(str(DESKTOP / 'build_macos.py'))['write_icon'](output)
            with Image.open(output) as native:
                self.assertEqual((native.format, native.size), ('ICNS', image.size))
                self.assertEqual(native.convert('RGBA').tobytes(), image.tobytes())

    def test_android_adaptive_launcher(self):
        attr = '{http://schemas.android.com/apk/res/android}'
        manifest = ET.parse(ANDROID / 'AndroidManifest.xml')
        sdk = manifest.find('uses-sdk')
        assert sdk is not None
        self.assertGreaterEqual(int(sdk.attrib[attr + 'minSdkVersion']), 26)
        app = manifest.find('application')
        assert app is not None
        for key in ('icon', 'roundIcon'):
            self.assertEqual(app.get(attr + key), '@mipmap/lumatess_icon')
        with tempfile.TemporaryDirectory() as tmp:
            res = Path(tmp) / 'res'
            with patch.object(sys, 'path', [str(ANDROID), *sys.path]):
                runpy.run_path(str(ANDROID / 'build.py'))['stage_launcher_icon'](res)
            icon = ET.parse(res / 'mipmap-anydpi-v26/lumatess_icon.xml').getroot()
            self.assertEqual(icon.tag, 'adaptive-icon')
            self.assertEqual([(layer.tag, layer.get(attr + 'drawable')) for layer in icon], [
                ('background', '@color/launcher_background'),
                ('foreground', '@drawable/lumatess_foreground')])
            colors = ET.parse(res / 'values/colors.xml')
            self.assertEqual(colors.findtext("color[@name='launcher_background']"), '#10171C')
            with Image.open(res / 'drawable-xxxhdpi/lumatess_foreground.png') as fg:
                self.assertEqual((fg.mode, fg.size), ('RGBA', (432, 432)))
                expected = Image.new('RGBA', fg.size)
                with Image.open(PLATFORMS / 'lumatess.png') as master:
                    expected.paste(master.resize((224, 224), Image.Resampling.LANCZOS), (104, 104))
                self.assertTrue(fg.tobytes() == expected.tobytes(), 'Changed or misplaced B2B artwork')
                # Even the faintest edge must fit the 66 dp circular safe area at 4x.
                alpha = fg.getchannel('A')
                radius_sq = max((x - 215.5)**2 + (y - 215.5)**2
                                for y in range(432) for x in range(432) if alpha.getpixel((x, y)))
                self.assertLessEqual(radius_sq, 132**2)


if __name__ == '__main__':
    unittest.main()
