"""Exercise the publication boundary with synthetic archive members only."""
import hashlib
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from check_release_assets import verify


class ReleaseAssets(unittest.TestCase):
    version = '1.0.0-beta.3.rc.4'
    stem = 'Lumatess-' + version

    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.apk = self.root / (self.stem + '-Android.apk')
        for target, members in [
            ('Android.apk', ['AndroidManifest.xml', 'classes.dex', 'assets/studio/studio.html']),
            ('Windows-x64.zip', [self.stem+'.exe', 'runtime/resources/app/package.json']),
            ('macOS-universal.zip', [self.stem+'.app/Contents/Info.plist',
                                    self.stem+'.app/Contents/Resources/app/package.json'])]:
            with ZipFile(self.root / (self.stem+'-'+target), 'x') as archive:
                for member in members:
                    archive.writestr(member, b'test')

    def test_only_the_three_public_packages_and_matching_checksums(self):
        hashes = verify(self.root, self.version)
        self.assertEqual(len(hashes), 3)
        self.assertEqual(hashes[self.apk.name], hashlib.sha256(self.apk.read_bytes()).hexdigest())
        checksum = self.root / (self.apk.name+'.sha256')
        checksum.write_text(hashes[self.apk.name]+'  '+self.apk.name+'\n')
        self.assertEqual(verify(self.root, self.version), hashes)
        checksum.write_text('0'*64+'  '+self.apk.name+'\n')
        with self.assertRaises(ValueError):
            verify(self.root, self.version)

    def test_unexpected_download_or_missing_target(self):
        extra = self.root / 'phone.IPA'
        extra.write_bytes(b'')
        with self.assertRaises(ValueError):
            verify(self.root, self.version)
        extra.unlink()
        self.apk.unlink()
        with self.assertRaises(ValueError):
            verify(self.root, self.version)

    def test_nested_private_artifacts(self):
        clean = self.apk.read_bytes()
        for name in ['Payload/Phone.app/Info.plist','assets/a.IPA','assets/Phone.swift',
                     'assets/embedded.mobileprovision','assets/a.xcodeproj/project.pbxproj',
                     'platforms/ios/Web/phone.js','keys/sign.p12','../a','app/config.xcconfig']:
            with self.subTest(name=name):
                self.apk.write_bytes(clean)
                with ZipFile(self.apk, 'a') as archive:
                    archive.writestr(name, b'test')
                with self.assertRaises(ValueError):
                    verify(self.root, self.version)

    def test_renamed_package(self):
        with ZipFile(self.apk, 'w') as archive:
            archive.writestr('notes', b'test')
        with self.assertRaises(ValueError):
            verify(self.root, self.version)


if __name__ == '__main__':
    unittest.main()
