"""Keep release filenames, Android version metadata and the transfer ZIP in sync."""
import importlib.util
import json
import sys
from pathlib import Path
import tempfile
import unittest
from xml.etree import ElementTree as ET
import zipfile

ANDROID = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ANDROID))
SPEC = importlib.util.spec_from_file_location('android_build', ANDROID / 'build.py')
build = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(build)
ATTR = '{http://schemas.android.com/apk/res/android}'


class VersionedBuild(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.package = self.root / 'package.json'
        self.manifest = self.root / 'AndroidManifest.xml'

    def stem(self, version, manifest_version):
        self.package.write_text(json.dumps({'version': version}), encoding='utf-8')
        ET.ElementTree(ET.Element('manifest', {ATTR + 'versionName': manifest_version})).write(self.manifest)
        return build.artifact_stem(self.package, self.manifest)

    def test_stem_tracks_package_not_a_fixed_release(self):
        for version in ('1.0.0-rc.2', '2.10.3', '3.0.0-beta.1+build.7'):
            self.assertEqual(self.stem(version, version), f'Lumatess-{version}-Android')

    def test_mismatched_version_rejected(self):
        with self.assertRaisesRegex(ValueError, 'versionName'):
            self.stem('1.0.0-rc.2', '1.0.0-rc.1')

    def test_malformed_filename_versions_rejected_even_if_manifest_agrees(self):
        for bad in ('../2.0.0', '2.0.0/rc', ' 2.0.0', '2.0.0\n', '2.0', '01.0.0', '1.0.0-01', '1.0.0-rc..2', '', None, 6):
            with self.subTest(version=bad), self.assertRaisesRegex(ValueError, 'package.json'):
                self.stem(bad, bad if isinstance(bad, str) else '')

    def test_repository_manifest_tracks_package(self):
        manifest = ET.parse(ANDROID / 'AndroidManifest.xml').getroot()
        self.assertEqual(manifest.get(ATTR + 'versionName'), json.loads((ANDROID.parents[1] / 'package.json').read_bytes())['version'])
        self.assertEqual(manifest.get(ATTR + 'versionName'), '1.0.0-beta.2')
        self.assertEqual(manifest.get(ATTR + 'versionCode'), '49')  # follows both 47 siblings and combined 48
        self.assertEqual(json.loads((ANDROID.parents[1] / 'package.json').read_bytes())['buildNumber'], 47)  # retained desktop set
        self.assertEqual(manifest.get('package'), 'local.lumatess.preview')

    def test_transfer_zip_preserves_both_root_files(self):
        apk = self.root / 'Lumatess-2.10.3-Android.apk'
        apk.write_bytes(b'example signed bytes')
        readme = self.root / 'README.md'
        readme.write_bytes(b'example instructions')
        archive = build.transfer_zip(apk, readme)
        self.assertEqual(archive, apk.with_suffix('.zip'))
        with zipfile.ZipFile(archive) as z:
            self.assertCountEqual(z.namelist(), [apk.name, 'README.txt'])
            self.assertEqual(z.read(apk.name), apk.read_bytes())
            self.assertEqual(z.read('README.txt'), readme.read_bytes())


if __name__ == '__main__':
    unittest.main()
