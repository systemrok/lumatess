"""Read-only Android chooser contracts: no WebView, bridge, setup run or APK."""
from pathlib import Path
import re
import runpy
import unittest

ROOT = Path(__file__).resolve().parents[1]
assets = runpy.run_path(str(ROOT/'studio_assets.py'))
shell = assets['public_bytes']('studio.html').decode('utf8')
adapter = (ROOT/'studio/android.js').read_text(encoding='utf8')


class SetupChooser(unittest.TestCase):
    def test_native_cards_in_shared_shell(self):
        dialog = shell.split('<dialog id="setup-help"', 1)[1].split('</dialog>', 1)[0]
        self.assertIn('data-android-build="118"', shell)
        self.assertIn('autofocus>Set up a new Tittle</h2>', dialog)
        self.assertIn('id="setup-help-close">Close</button>', dialog)
        self.assertNotRegex(dialog, r'<(?:form|input|textarea|select|script)\b|Ethernet')
        cards = re.findall(r'<button ([^>]+)>(.*?)</button>', dialog, re.S)
        self.assertEqual([label for label in re.findall(r'aria-label="(.*? setup)"', dialog)],
                         ['Smart setup', 'AP setup'])
        for (attrs, body), (key, color, copy) in zip(cards, [
                ('smart', 'white', 'Use your home Wi-Fi.'),
                ('ap', 'yellow', 'Connect directly to your Tittle’s hotspot.')]):
            self.assertIn(f'id="setup-{key}-native" hidden', attrs)
            self.assertIn('class="setup-option"', attrs)
            self.assertIn(f'<small id="{key}-method">{copy}</small>', body)
            self.assertIn(f'data-color="{color}"', body)
            self.assertIn('aria-hidden="true">›</span>', body)
        self.assertIn('.setup-option:not([hidden])', shell)
        self.assertIn('grid-template-columns:24% minmax(0,1fr) auto', shell)
        self.assertIn('grid-auto-rows:1fr', shell)
        self.assertIn('max-height:94vh', shell)
        self.assertIn('overflow:auto', shell)

    def test_hosted_guidance_only_without_widening_native_gates(self):
        self.assertIn('id="setup-hosted">Use standalone mode to set up Wi-Fi.</p>', shell)
        self.assertIn("if(local)document.getElementById('setup-hosted').remove();", adapter)
        for name, key in [('Smart', 'smart'), ('Ap', 'ap')]:
            self.assertIn(f"if(local && typeof bridge?.open{name}Setup==='function'){{\n"
                          f"      {key}.hidden=false;{key}.onclick=()=>{{guide.close();bridge.open{name}Setup();}};", adapter)
            self.assertEqual(adapter.count(f'bridge.open{name}Setup('), 1)

    def test_shared_artwork_only_not_desktop_setup(self):
        names = set(assets['PUBLIC'] + assets['EXTRAS'])
        self.assertEqual({n for n in names if n.startswith('setup-')}, {'setup-waterfall.js'})
        self.assertNotIn('setup-wizard.js', shell + adapter)
        self.assertIn('bloom-cube.js', names)
        for name in ('setup-waterfall.js', 'bloom-cube.js'):
            self.assertEqual(assets['public_bytes'](name), (ROOT.parents[1]/'app/public'/name).read_bytes())
        members = {'assets/studio/'+n for n in names} | {'assets/setup/'+p.name for p in (ROOT/'assets/setup').glob('*.webp')}
        verify = runpy.run_path(str(ROOT/'tests/test_apk_contract.py'))['verify_return_assets']
        verify(members)
        with self.assertRaises(AssertionError):
            verify(members - {'assets/studio/setup-waterfall.js'})
        with self.assertRaises(AssertionError):
            verify(members | {'assets/studio/setup-wizard.js'})

    def test_only_the_two_native_method_atlases_are_mapped(self):
        mapping = assets['mappings']()
        aliases = {k:v for k,v in mapping.items() if k.startswith('setup/') or v.startswith('setup/')}
        self.assertEqual(aliases, {'setup/white.webp':'setup/white.webp', 'setup/yellow.webp':'setup/yellow.webp'})
        self.assertFalse(any(name.startswith('setup/') for name in assets['PUBLIC'] + assets['EXTRAS']))
        for target in aliases.values():
            self.assertTrue((ROOT/'assets'/target).is_file())
        activity = (ROOT/'src/local/lumatess/preview/StudioActivity.java').read_text(encoding='utf8')
        self.assertIn('media.optString(tail,"studio/"+tail)', activity)
        self.assertIn('ext.equals("webp")?"image/webp"', activity)

    def test_artwork_lifetime_is_bound_to_one_open_dialog(self):
        chooser = adapter.split("const open=document.getElementById('setup-help-open')", 1)[1].split('if(!local){', 1)[0]
        self.assertIn(".setup-option:not([hidden]) .setup-cue", chooser)
        self.assertIn('if(!local || !cues.length)return;', chooser)
        self.assertRegex(chooser, r"(?s)stopCues\(\);.*const ticket=visit;.*await import\('./setup-waterfall.js'\);"
                                  r"\s*if\(ticket!==visit \|\| !guide.open\)return;\s*for\(const cue of cues\)"
                                  r"stops.push\(waterfall\(cue,\[cue.dataset.color\]\)\);")
        self.assertIn('++visit;', chooser)
        self.assertIn('for(const stop of stops.splice(0))stop();', chooser)
        self.assertIn('for(const cue of cues)cue.replaceChildren();', chooser)
        self.assertIn('guide.showModal();guide.scrollTop=0;showCues();', chooser)
        self.assertIn("guide.addEventListener('close',", chooser)
        self.assertIn('if(!guide.open){stopCues();open.focus();}', chooser)
        self.assertIn("window.addEventListener('pagehide',stopCues)", chooser)
        self.assertIn('if(event.persisted && guide.open)showCues();', chooser)
        self.assertNotRegex(chooser, r'fetch\(|bridge.request|/api/|requestAnimationFrame')
        renderer = assets['public_bytes']('setup-waterfall.js').decode('utf8')
        self.assertIn('prefers-reduced-motion: reduce', renderer)
        self.assertIn('still ? {index:-1,frame:42}', renderer)
        self.assertIn('win.cancelAnimationFrame(id)', renderer)


if __name__ == '__main__':
    unittest.main()
