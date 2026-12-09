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
        relatives = [p.relative_to(ROOT).as_posix() for p in build.java_sources()]
        records = json.loads((ROOT/'app/resources/originals/manifest.json').read_bytes())['animations']
        relatives += [f"app/resources/originals/{r['slug']}/animation.bin" for r in records]
        self.assertEqual(len(records),7)
        self.assertFalse([p for p in relatives if not (ROOT/p).is_file() or guard['private_path'](p)])
        self.assertTrue(guard['private_path']('platforms/android-test/src/unreviewed.bin'))
        java = ANDROID/'src/local/lumatess/preview'
        def exposed(name):
            return set(re.findall(r'@JavascriptInterface\s+public\s+\w+\s+(\w+)\(', (java/name).read_text(encoding='utf-8')))
        self.assertEqual(exposed('LocalStudio.java'),set('cancelWeather openApSetup modeCatalog forget leaveSettings serverBase connect legacy request'.split()))
        activity=(java/'StudioActivity.java').read_text(encoding='utf-8')
        self.assertEqual(activity.count('addJavascriptInterface('),2)
        self.assertIn('if(offline){local=new LocalStudio(this,view);view.addJavascriptInterface(local,"AndroidStudio");}',activity)
        self.assertNotIn('OriginalPlayer', (java/'LanServer.java').read_text(encoding='utf-8'))

    def test_complete_stage_and_source_selection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)/'assets'
            build.stage_inputs(root)
            for edition, folder, count in [('factory','factory-pack',138),('originals','originals',7)]:
                rows = json.loads((ROOT/'app/resources'/folder/'manifest.json').read_bytes())['animations']
                self.assertEqual(len(rows),count)
                catalog = json.loads((root/'gallery/catalog.js').read_text().removeprefix('window.LUMATESS_CATALOG=').removesuffix(';\n'))[edition]
                self.assertEqual(len(catalog),count)
                for row, entry in zip(rows, catalog):
                    self.assertEqual(entry['key'],str(row.get('slug',row.get('id'))))
                    self.assertEqual(digest(root/'gallery'/entry['binary']),row['sha256'])
            previews = json.loads((ROOT/'tools/preset-previews.json').read_bytes())
            self.assertEqual(len(previews),38)
            self.assertEqual({p.name:digest(p) for p in (root/'studio/preset-previews').iterdir()},previews)
            presets = json.loads((ROOT/'app/resources/mode-pack/manifest.json').read_bytes())['presets']
            self.assertEqual(len(presets),19)
            self.assertEqual({p.relative_to(root/'mode-pack').as_posix():digest(p) for p in (root/'mode-pack').rglob('*') if p.is_file()},
                             {f"records/{p['id']}/binaryByte.stored":p['sha256'] for p in presets})
            self.assertEqual(digest(root/'studio/weather/cities.gz'), 'c5867a1ba1da7bf7cf0525aa7a1d9ce455349f221da5e79529f3b8d36d6b9538')
            self.assertEqual((root/'studio/android.js').read_bytes(), (ANDROID/'studio/android.js').read_bytes())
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
            self.assertTrue((originals|{'LocalStudio','StudioActivity','WeatherSender','WeatherData'}) <= compiled)
            print(f'Staged 138 Factory, seven Originals, 38 preview files, 19 mode records and Weather; javac checked all {len(sources)} packaging inputs. No DEX/APK.')

if __name__ == '__main__': unittest.main()
