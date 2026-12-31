"""Decision tests only: never invoke stage, build, compilers, signers or ZIP creation."""
import struct
import unittest
from pathlib import Path
import build_macos as mac


class MacWifiPackage(unittest.TestCase):
    def test_beta_release_metadata(self):
        import json
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as folder:
            package = Path(folder) / 'package.json'
            for version in ('1.0.0-beta.1', '1.0.0-rc.38', '1.0.0', '1.0.0-beta.3.rc.2'):
                package.write_text(json.dumps({'version':version}))
                self.assertEqual(mac.app_version(package), version)
            for bad in ('1.0.0-beta.0', '1.0.0-beta.01', '1.0.0-beta.1/other',
                        '1.0.0-beta.3.rc.0', '1.0.0-beta.3.rc.02', '1.0.0-rc.1.rc.2',
                        '1.0.0-beta.3.rc.2/other', '1.0.0-beta.3.rc.2.extra'):
                package.write_text(json.dumps({'version':bad}))
                with self.assertRaises(ValueError): mac.app_version(package)
        info = mac.app_info({}, '1.0.0-beta.1', 43)
        self.assertEqual(info['CFBundleShortVersionString'], '1.0.0')
        self.assertEqual(info['CFBundleVersion'], '43')
        self.assertEqual(info['CFBundleIdentifier'], 'com.systemrok.lumatess')
        for bad in (True, 0, -1, '43', 10000):
            with self.assertRaises(ValueError): mac.app_info({}, '1.0.0-beta.1', bad)

    def test_stage_separates_runtime_and_native_build_inputs(self):
        shared = ['platforms/desktop/main.cjs', 'app/src/setup-mac.js']
        layout = mac.stage_layout(shared)
        self.assertEqual(mac.MAC_ENTRY, 'platforms/desktop/main-mac.cjs')
        for path in [*shared, mac.MAC_ENTRY]:
            self.assertEqual(layout['app/' + path], path)
        self.assertEqual(layout['native/mac-wifi.m'], 'platforms/desktop/mac-wifi.m')
        headers = {'node_api.h', 'node_api_types.h', 'js_native_api.h', 'js_native_api_types.h'}
        self.assertEqual(set(mac.NODE_PINS), headers | {'LICENSE'})
        for name in mac.NODE_PINS:
            self.assertEqual(layout['native/node-api/' + name], mac.NODE_VENDOR + '/' + name)
        self.assertFalse(any(p.endswith(('.m', '.h', '.node')) for p in layout if p.startswith('app/')))

    def test_location_purpose_is_for_foreground_wifi_only(self):
        info = mac.app_info({'ElectronAsarIntegrity': {}}, '1.0.0-rc.1', 1)
        self.assertNotIn('ElectronAsarIntegrity', info)
        for key in ['NSLocationUsageDescription', 'NSLocationWhenInUseUsageDescription']:
            self.assertIn('Wi-Fi', info[key])
        self.assertNotIn('NSLocationAlwaysAndWhenInUseUsageDescription', info)

    def test_build_requires_apple_toolchain_host(self):
        mac.require_build_host('darwin')
        for host in ('linux', 'win32'):
            with self.subTest(host=host), self.assertRaisesRegex(ValueError, 'macOS'):
                mac.require_build_host(host)

    def test_headers_are_pinned_and_stage_cannot_supply_an_addon(self):
        vendor = Path(__file__).resolve().parents[2] / mac.NODE_VENDOR
        manifest = {'native/node-api/' + n: mac.digest(vendor/n) for n in mac.NODE_PINS}
        manifest['native/mac-wifi.m'] = '0'*64  # staged first-party source, not a vendor pin
        mac.validate_native_inputs(manifest)
        for missing in manifest:
            with self.subTest(missing=missing), self.assertRaises(ValueError):
                mac.validate_native_inputs({k:v for k,v in manifest.items() if k != missing})
        for path in ('native/node-api/node_api.h', 'native/node-api/stdlib.h', 'app/platforms/desktop/mac-wifi.node'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                mac.validate_native_inputs({**manifest, path:'0'*64})

    def test_universal_arc_bundle_compiles_to_only_the_loader_path(self):
        stage, app = Path('staged inputs'), Path('Lumatess.app')
        path = app/'Contents/Resources/app/platforms/desktop/mac-wifi.node'
        args = mac.wifi_compile_command(stage, app)
        self.assertEqual(args[:4], ['/usr/bin/xcrun','--sdk','macosx','clang'])
        self.assertCountEqual([args[i+1] for i,x in enumerate(args) if x=='-arch'], ['x86_64','arm64'])
        self.assertCountEqual([args[i+1] for i,x in enumerate(args) if x=='-framework'], ['Foundation','CoreWLAN','CoreLocation','SystemConfiguration','IOKit'])
        for flag in ['-fobjc-arc','-bundle','-mmacosx-version-min=13.0','-DNAPI_VERSION=8']:
            self.assertIn(flag,args)
        self.assertEqual(args[args.index('-undefined')+1],'dynamic_lookup')
        self.assertEqual(args[args.index('-I')+1],str(stage/'native/node-api'))
        self.assertIn(str(stage/'native/mac-wifi.m'),args)
        self.assertEqual(args[args.index('-o')+1],str(path))

    def test_leaf_signing_and_zip_membership_require_the_installed_addon(self):
        app = Path('Lumatess.app'); exe = app/'Contents/MacOS/Lumatess'
        addon = app/'Contents/Resources/app/platforms/desktop/mac-wifi.node'
        helper = app/'Contents/Frameworks/Helper.app'
        nested_exe = helper/'Contents/MacOS/Helper'
        self.assertEqual(mac.signing_order(app,[exe,nested_exe,addon],[helper]),[addon,helper,app])
        with self.assertRaises(ValueError):
            mac.signing_order(app,[exe,nested_exe],[helper])
        members = [exe.as_posix(),addon.as_posix(),'README.txt']
        mac.check_zip_members(members,app.name)
        with self.assertRaises(ValueError):
            mac.check_zip_members([members[0],members[2]],app.name)

    def test_addon_macho_requires_two_matching_bundle_slices_with_signature_commands(self):
        # Header metadata only, in memory. Cryptographic verification belongs to codesign.
        def slice_(cpu, kind=8, command=0x1d):
            return struct.pack('<8I4I',0xfeedfacf,cpu,0,kind,1,16,0,0,command,16,48,1)+b'?'
        intel,arm = mac.CPUS
        metadata = mac.combine([slice_(intel),slice_(arm)])
        mac.validate_universal(metadata,addon=True)
        mislabeled = bytearray(metadata)
        offset, = struct.unpack_from('>I',metadata,16)
        struct.pack_into('<I',mislabeled,offset+4,arm)
        for invalid in (metadata[:28],mislabeled,mac.combine([slice_(intel,kind=6),slice_(arm)]),
                        mac.combine([slice_(intel),slice_(arm,command=2)])):
            with self.assertRaises(ValueError):
                mac.validate_universal(invalid,addon=True)


if __name__ == '__main__':
    unittest.main()
