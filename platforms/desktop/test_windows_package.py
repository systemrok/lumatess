"""Windows packaging contracts (no SDK, Electron, or devices required)."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import build_windows
import check_windows_zip


class WindowsPackage(unittest.TestCase):
    def test_public_cube_illustration_is_in_shared_desktop_sources(self):
        files=build_windows.common_sources()
        self.assertIn('app/public/bloom-cube.js',files)
        self.assertIn('app/public/studio-preview.js',files)
        self.assertIn('app/public/setup-waterfall.js',files)
        for name in ('white','yellow','blue','orange','purple'):
            self.assertIn(f'app/public/setup/{name}.webp',files)
        self.assertIn('app/public/local-logs.js',files)
        self.assertIn('app/public/mode-log-fields.js',files)

    def test_runtime_manifest_preserves_shared_build_number(self):
        package=json.loads((build_windows.ROOT/'package.json').read_bytes())
        manifest=build_windows.runtime_manifest(package)
        self.assertEqual((manifest['version'],manifest['buildNumber']),('1.0.0',118))
        self.assertEqual(manifest['main'],'platforms/desktop/main.cjs')

    def test_desktop_weather_runtime_closure(self):
        inventory=set(build_windows.sources())  # macOS stages the same runtime list
        expected={'app/public/studio-weather.js','app/src/studio-weather.js','app/src/weather-directory.js','app/resources/weather/cities.idx'}
        self.assertNotIn('app/resources/weather/cities.gz',inventory)
        self.assertFalse(expected-inventory, sorted(expected-inventory))

    def test_versions_agree_across_archive_launcher_and_manifest(self):
        version = '2.3.4-rc.7+local.01'
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / f'Lumatess-{version}-Windows-x64.zip'
            def make(launcher, embedded):
                with ZipFile(archive, 'w') as z:
                    for name in [launcher, 'README.txt', 'runtime/Lumatess.exe']:
                        z.writestr(name, b'')
                    z.writestr('runtime/resources/app/package.json', json.dumps({'version': embedded}))
            def validate():
                return subprocess.run([sys.executable, check_windows_zip.__file__, archive], capture_output=True, text=True)
            make(f'Lumatess-{version}.exe', version)
            result = validate()
            self.assertEqual(result.returncode, 0, result.stderr)
            make('Lumatess.exe', version)
            self.assertNotEqual(validate().returncode, 0)
            make(f'Lumatess-{version}.exe', '2.3.4')
            self.assertNotEqual(validate().returncode, 0)
            make(f'Lumatess-{version}.exe', version)
            archive = archive.rename(Path(tmp) / 'Lumatess-Windows-x64.zip')
            self.assertNotEqual(validate().returncode, 0)

    def test_invalid_package_version_rejected_before_cache_or_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for version in ['../bad', '1.2.3/dir', '1.2.3\\dir', '01.2.3', '1.2.3-01',
                            '1.2.3-rc..2', '1.2.3+', '1.2.3\n', '１.2.3',
                            '65536.0.0', '1.2.3+' + 'a'*250, None, 1]:
                with self.subTest(version=version):
                    (root/'package.json').write_text(json.dumps({'version':version}))
                    argv = ['build_windows', '--cache', str(root/'cache'), '--out', str(root/'out')]
                    with patch.object(build_windows, 'ROOT', root), patch.object(sys, 'argv', argv), \
                         patch.object(build_windows, 'acquire', side_effect=AssertionError('touched cache')), \
                         self.assertRaises(ValueError):
                        build_windows.main()
                    self.assertFalse((root/'cache').exists())
                    self.assertFalse((root/'out').exists())


if __name__ == '__main__':
    unittest.main()
