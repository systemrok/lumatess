"""Exercise the APK builder's actual input stages, not its assembler or signer."""
import hashlib, json, os, re, runpy, subprocess, sys, tempfile, unittest
from pathlib import Path

ANDROID = Path(__file__).resolve().parents[1]
ROOT = ANDROID.parents[1]
sys.path.insert(0, str(ANDROID))
import build


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


class ReleaseInputs(unittest.TestCase):
    def test_public_paths_and_native_interface_boundary(self):
        guard = runpy.run_path(str(ROOT/'tools/check-public-tree.py'))
        # Check the original path of the non-RC generated Activity too.
        relatives = [(ANDROID/'src/local/lumatess/preview'/p.name if p.name=='StudioActivity.java' else p)
                     .relative_to(ROOT).as_posix() for p in build.java_sources()]
        records = json.loads((ROOT/'app/resources/originals/manifest.json').read_bytes())['animations']
        relatives += [f"app/resources/originals/{r['slug']}/animation.bin" for r in records]
        self.assertEqual(len(records),8)
        self.assertFalse([p for p in relatives if not (ROOT/p).is_file() or guard['private_path'](p)])
        self.assertTrue(guard['private_path']('platforms/android-test/src/unreviewed.bin'))
        java = ANDROID/'src/local/lumatess/preview'
        def exposed(name):
            return set(re.findall(r'@JavascriptInterface\s+public\s+\w+\s+(\w+)\(', (java/name).read_text(encoding='utf-8')))
        self.assertEqual(exposed('LocalStudio.java'),set('cancelMode cancelWeather openApSetup openSmartSetup modeCatalog forget leaveSettings serverBase connect legacy request'.split()))
        self.assertEqual(exposed('LanServer.java'),{'authority','request'})
        self.assertEqual({f.name for f in build.java_sources() if '@JavascriptInterface' in f.read_text(encoding='utf8')},
                         {'LanServer.java','LocalStudio.java'})
        activity=(java/'StudioActivity.java').read_text(encoding='utf-8')
        self.assertEqual(activity.count('addJavascriptInterface('),2)
        self.assertIn('if(offline){local=new LocalStudio(this,view);view.addJavascriptInterface(local,"AndroidStudio");}',activity)
        self.assertNotIn('OriginalPlayer', (java/'LanServer.java').read_text(encoding='utf-8'))

    def test_atlas_substitution_cannot_pass_staging(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            source=root/'assets/setup';source.mkdir(parents=True)
            for color in 'white yellow blue orange purple'.split():
                selected='orange' if color=='blue' else color
                (source/(color+'.webp')).write_bytes((ANDROID/'assets/setup'/(selected+'.webp')).read_bytes())
            with patch.object(build, 'HERE', root), self.assertRaisesRegex(ValueError,'blue'):
                build.stage_setup(root/'staged')

    def test_complete_stage_and_source_selection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)/'assets'
            build.stage_inputs(root)
            contracts=runpy.run_path(str(ANDROID/'tests/test_apk_contract.py'))
            contracts['verify_source_manifest']()
            members={'assets/'+f.relative_to(root).as_posix() for f in root.rglob('*') if f.is_file()}
            contracts['verify_return_assets'](members)
            with self.assertRaises(AssertionError):
                contracts['verify_return_assets'](members-{'assets/studio/studio-completion.js'})
            with self.assertRaises(AssertionError):
                contracts['verify_return_assets'](members|{'assets/studio/setup-wizard.js'})
            for name in ('studio-control.js','studio-completion.js','setup-waterfall.js','bloom-cube.js'):
                self.assertEqual((root/'studio'/name).read_bytes(),(ROOT/'app/public'/name).read_bytes())
            self.assertEqual((root/'studio/studio-device.js').read_bytes(),build.studio_assets.public_bytes('studio-device.js'))
            shell=(root/'studio/studio.html').read_text('utf8')
            self.assertNotIn('setup-wizard.js',shell)
            self.assertIn('data-help-edition="android"',shell)
            self.assertLess(shell.index('src="android.js"'),shell.index('src="studio.js"'))
            for color in 'white yellow blue orange purple'.split():
                name='setup/'+color+'.webp'
                self.assertEqual(digest(root/name),digest(ANDROID/'assets'/name))
            for edition, folder, count in [('factory','factory-pack',138),('originals','originals',8)]:
                rows = json.loads((ROOT/'app/resources'/folder/'manifest.json').read_bytes())['animations']
                self.assertEqual(len(rows),count)
                catalog = json.loads((root/'gallery/catalog.js').read_text().removeprefix('window.LUMATESS_CATALOG=').removesuffix(';\n'))[edition]
                self.assertEqual(len(catalog),count)
                for row, entry in zip(rows, catalog):
                    self.assertEqual(entry['key'],str(row.get('slug',row.get('id'))))
                    self.assertEqual(digest(root/'gallery'/entry['binary']),row['sha256'])
            previews = json.loads((ROOT/'tools/preset-previews.json').read_bytes())
            self.assertEqual(len(previews),42)
            self.assertEqual({p.name:digest(p) for p in (root/'studio/preset-previews').iterdir()},previews)
            presets = json.loads((ROOT/'app/resources/mode-pack/manifest.json').read_bytes())['presets']
            self.assertEqual(len(presets),21)
            self.assertEqual({p.relative_to(root/'mode-pack').as_posix():digest(p) for p in (root/'mode-pack').rglob('*') if p.is_file()},
                             {f"records/{p['id']}/binaryByte.stored":p['sha256'] for p in presets})
            self.assertEqual(digest(root/'studio/weather/cities.idx'), '8ebf26d4dd319478bae3bc635051514d064ffade9ad87c836c30ba0815f9f0d8')
            self.assertEqual((root/'studio/android.js').read_bytes(), build.studio_assets.extra_bytes('android.js'))
            self.assertEqual((root/'studio/studio-weather.js').read_bytes(), (ROOT/'app/public/studio-weather.js').read_bytes())
            self.assertFalse(any('originals/' in k and v.endswith('.bin') for k,v in json.loads((root/'studio/media-map.json').read_bytes()).items()))
            # Use the very same selector as main(). An explicit javac set with no implicit
            # dependencies catches a sender omitted from the future build's class list.
            sources = build.java_sources()
            originals = {'Original'+s for s in ('Catalog','Request','Identity','Player','Slots')}
            self.assertEqual({p.stem for p in sources if p.stem.startswith('Original')}, originals)
            jar = Path(os.getenv('ANDROID_HOME') or os.getenv('ANDROID_SDK_ROOT') or Path.home()/'AppData/Local/Android/Sdk')/'platforms/android-35/android.jar'
            classes = Path(tmp)/'classes'; classes.mkdir()
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-cp',str(jar),'-implicit:none','-d',str(classes),*map(str,sources)],check=True)
            compiled = {p.stem for p in classes.rglob('*.class')}
            native_setup = {'WaterfallView','SetupCompletion','SetupScreen','ApSetupActivity','ApWifiLink','ApProvision','SmartSetupActivity',
                            'SmartWifi','SmartProvision','SmartEncoding','SmartPolicy'}
            self.assertTrue((originals|native_setup|{'LocalStudio','StudioActivity','WeatherSender','WeatherData'}) <= compiled)
            print(f'Staged 138 Factory, eight Originals, 42 preview files, 21 mode records and Weather; javac checked all {len(sources)} packaging inputs. No DEX/APK.')

if __name__ == '__main__': unittest.main()
