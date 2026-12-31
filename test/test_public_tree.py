"""Exercise the public-source preflight using a disposable index, never the user's."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

GUARD = Path(__file__).resolve().parents[1] / 'tools/check-public-tree.py'


class PublicTree(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1')
        self.git('init', '--quiet')

    def git(self, *args):
        subprocess.run(['git', *args], cwd=self.root, env=self.env, check=True, capture_output=True)

    def put(self, name, data=b'fixture', *, stage=True):
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
        if stage:
            self.git('add', '--force', '--', name)

    def check(self):
        return subprocess.run([sys.executable, str(GUARD)], cwd=self.root,
                              env=self.env, capture_output=True, text=True)

    def test_internal_service_addresses_are_not_public(self):
        # The check must read the index even after local redaction.
        for k, enc in enumerate(('ascii', 'utf-16le', 'utf-16be')):
            name = f'web/asset{k}.dat'
            self.put(name, ('https://admin.tail' + '123456.ts.net/internal').encode(enc))
            self.put(name, b'public', stage=False)
            result = self.check()
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(name, result.stderr)
            self.assertNotIn('admin.', result.stderr)
            self.put(name, b'public')
            self.assertEqual(self.check().returncode, 0)

    def test_public_resources_and_untracked_private_inputs(self):
        for name in ['app/resources/factory-pack/originals/120.bin',
                     'app/resources/originals/prism-tide/animation.bin',
                     'app/resources/studio-build/renderer-2.10.bin',
                     'app/resources/weather/cities.gz', 'test/fixtures/originals-projection.json']:
            self.put(name)
        self.put('app/resources/mode-pack/manifest.json', stage=False)
        result = self.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_forced_private_products_keys_and_owner_files(self):
        self.put('.gitignore', b'/app/resources/mode-pack/\n/dist/\n')
        denied = ['app/resources/mode-pack/manifest.json',
                  'app/resources/mode-pack/records/123/notes.txt',
                  'test/fixtures/records/123/binaryByte.stored', 'docs/dump.bin',
                  'dist/receipt.txt', 'docs/Release.ZIP', 'android/release.APK',
                  'backup/signer.p12', 'android/debug.keystore', '.env.local',
                  'app/data/session.json', 'backup/saved-tittles.json']
        for name in denied:
            self.put(name)
        result = self.check()
        self.assertNotEqual(result.returncode, 0)
        for name in denied:
            self.assertIn(name, result.stderr)

    def test_ios_files_are_private_even_when_relocated(self):
        self.put('platforms/desktop/mac-wifi.m')
        self.put('platforms/desktop/vendor/node-api-v22.14.0/node_api.h')
        self.assertEqual(self.check().returncode, 0)
        denied = ['platforms/ios/README.txt', 'platforms/ios-experimental/Web/page.js',
                  'backup/IOS/notes.txt', 'other/ios-experimental/notes.txt',
                  'a.xcodeproj/notes.txt', 'a.xcworkspace/anything', 'App.xcassets/x.json',
                  'App.xcarchive/info', 'xcuserdata/state', 'project.pbxproj', 'app.xcscheme',
                  'project.yml', 'Info.plist', 'App.entitlements', 'App.SWIFT', 'mac-wifi.m',
                  'App.mm', 'App.h', 'View.storyboard', 'Uploads.json', 'Origin.json', 'release.IPA',
                  'signing.json', 'Signing.local.env', 'SigningSettings.yaml', 'Team.p7b',
                  'copy.mobileprovision', 'copy.provisionprofile', 'team.xcconfig',
                  'cert.cer', 'cert.csr', 'auth.p8', 'login.keychain-db']
        for name in denied:
            self.put(name, stage=False)
        self.git('add', '--force', '.')
        result = self.check()
        self.assertNotEqual(result.returncode, 0)
        for name in denied:
            self.assertIn(name, result.stderr)

    def test_renamed_apple_inputs_checked_in_index_without_echoing_contents(self):
        markers = [b'DEVELOPMENT_' + b'TEAM = SAMPLE;', b'CODE_SIGN_' + b'IDENTITY: SAMPLE',
                   b'PROVISIONING_' + b'PROFILE_SPECIFIER[sdk=iphoneos*] = SAMPLE',
                   b'"team' + b'ID": "SAMPLE"', b'<key>Developer' + b'Certificates</key>',
                   b'\x00<key>Provisioned' + b'Devices</key>', b'Apple Distribu' + b'tion: SAMPLE',
                   b'import ' + b'UIKit', b'#import <UI' + b'Kit/UIKit.h>',
                   b'isa = PBX' + b'NativeTarget;', b'platform: ' + b'iOS',
                   b'com.apple.developer.' + b'team-identifier', b'"signing' + b'Certificate": "SAMPLE"',
                   b'<key>keychain-' + b'access-groups</key>', b'-----BEGIN ' + b'PKCS7-----']
        for i, marker in enumerate(markers):
            self.put(f'docs/{i}.txt', marker)
            self.put(f'docs/{i}.txt', b'clean now', stage=False)
        result = self.check()
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('SAMPLE', result.stderr)
        for i in range(len(markers)):
            self.assertIn(f'docs/{i}.txt', result.stderr)

    def test_key_marker_in_index_even_after_worktree_redaction(self):
        marker = b'-----BEGIN ' + b'OPENSSH PRIVATE KEY-----'
        self.put('docs/sample.txt', marker)
        self.put('docs/sample.txt', b'clean now', stage=False)
        result = self.check()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('docs/sample.txt', result.stderr)
        self.assertNotIn(marker.decode(), result.stderr)

    def test_only_complete_verified_preset_pack_is_allowed(self):
        base = Path('app/resources/mode-pack')
        source = GUARD.parents[1] / base
        self.assertTrue((source / 'manifest.json').is_file())
        for file in source.rglob('*'):
            if file.is_file():
                self.put(base / file.relative_to(source), file.read_bytes())
        result = self.check()
        self.assertEqual(result.returncode, 0, result.stderr)
        record = base / 'records/3789/binaryByte.stored'
        extra = base / 'records/123/binaryByte.stored'
        self.put(extra)
        self.assertIn(extra.as_posix(), self.check().stderr)
        self.git('rm', '--cached', '--', str(extra))
        self.put(record, b'not the approved preset')
        self.put(record, (GUARD.parents[1] / record).read_bytes(), stage=False)
        self.assertNotEqual(self.check().returncode, 0)
        self.git('rm', '--cached', '-f', '--', str(record))
        self.assertNotEqual(self.check().returncode, 0)

    def test_unapproved_or_incomplete_preset_art_is_rejected(self):
        for filename in ['unreviewed.webp', 'lifting.png']:
            self.put('app/public/preset-previews/'+filename)
        result=self.check()
        self.assertNotEqual(result.returncode,0)
        self.assertIn('unreviewed.webp',result.stderr)
        self.assertIn('lifting.png',result.stderr)

    def test_missing_inventory_is_not_success(self):
        self.assertNotEqual(self.check().returncode, 0)  # Empty index.
        self.env['GIT_DIR'] = str(self.root / 'does-not-exist')
        self.assertNotEqual(self.check().returncode, 0)


if __name__ == '__main__':
    unittest.main()
