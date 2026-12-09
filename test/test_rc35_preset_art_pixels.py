"""Offline panel pixel/command regression. No server, staging, device or graphics readback oracle.
Run: python -B test/test_rc35_preset_art_pixels.py (optional RC35_ART_EVIDENCE directory).
"""
import hashlib
import io
import os
import runpy
import unittest
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'app/public'
ADAPT = runpy.run_path(str(ROOT / 'platforms/android-test/studio_assets.py'))['public_bytes']
BASE = 'https://offline.lumatess.invalid/'
NAMES = {'Clock': ['Lifting', 'Motion', 'Sand(min)', 'Sand', 'Analog', 'Digital', 'Rotation'],
         'Music': ['Glow', 'Illusion', 'Block', 'Ripple', 'Soundtrack', 'Sparks', 'Color Spectrum',
                   'Spectrum', 'Column', 'Heartbeat', 'Seesaw', 'Box']}
SLUGS = [s.lower().replace(' ', '-').replace('(min)', '-min') for group in NAMES.values() for s in group]


class PresetArtPixels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path,
                                         chromium_sandbox=True, args=['--disable-background-networking', '--no-proxy-server'])
        cls.addClassCleanup(cls.browser.close)

    def exercise(self, scenario, *, android=False, legacy=False, unstretched=False, fault='', text=False):
        writes, unexpected, errors, counts, shapes = [], [], [], [], set()
        ctx = self.browser.new_context(offline=True, service_workers='block', reduced_motion='reduce',
                                       viewport={'width': 600 if android else 1280, 'height': 960})
        self.addCleanup(ctx.close)
        def source(name):
            return ADAPT(name) if android else (PUBLIC / name).read_bytes()
        def route(r):
            path = r.request.url.removeprefix(BASE)
            if r.request.method == 'POST' and path == 'api/studio/modes/start':
                body = r.request.post_data_json
                writes.append(body['preset'])
                return r.fulfill(json={'ok': True, 'modeAckVerified': True, 'preset': body['preset']})
            if r.request.method == 'GET':
                if path == 'api/studio/modes': return r.fulfill(json={'presets': SLUGS, 'policy': 'bundled'})
                if path == '':
                    # Use the shipped header and controls, with their real stylesheets/CSP.
                    # No other Studio screen or native bridge needs to boot for this panel test.
                    html = source('studio.html').decode().split('<script type="module"')[0]
                    return r.fulfill(content_type='text/html', body=html.replace('<script src="android.js"></script>', ''))
                if path in {'preset-previews/'+s+'.'+ext for s in SLUGS for ext in ('png','webp')}:
                    return r.fulfill(body=source(path),content_type='image/'+path.split('.')[-1])
                if path in ('studio-control.js', 'studio-preview.js', 'bloom-cube.js', 'studio.css', 'studio-factory.css', 'lumatess-mark.svg'):
                    mime = {'.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml'}[Path(path).suffix]
                    return r.fulfill(content_type=mime, body=source(path))
            unexpected.append(r.request.url); r.abort()
        ctx.route('**/*', route)
        p = ctx.new_page(); p.on('pageerror', lambda e: errors.append(str(e)))
        if fault: p.add_init_script(fault)
        p.goto(BASE)
        if legacy:
            # Drop unsupported selector rules; also simulate a non-painting canvas compositor.
            p.evaluate('''() => {for (const sheet of document.styleSheets) for (const r of [...sheet.cssRules].reverse()) {
              if (r.selectorText && /:is\\(|:has\\(/.test(r.selectorText)) sheet.deleteRule([...sheet.cssRules].indexOf(r));
            }}''')
            p.add_style_tag(content='canvas {visibility:hidden!important} * {mix-blend-mode:normal!important;filter:none!important}')
        if legacy or unstretched:
            # Do not rely on the button's anonymous/native content box stretching its children.
            p.add_style_tag(content='.preset-picker > button {align-items:start;justify-items:start}')
        if text: p.add_style_tag(content='.preset-picker svg {visibility:hidden!important}')
        p.evaluate('''async () => {const {mountControl}=await import('./studio-control.js');
          window.fixtureDevice=null; window.panel=mountControl(document.getElementById('control'),{getDevice:()=>fixtureDevice});
          await panel.show();
          // This isolated panel mounts no studio.js; mirror its post-inventory reveal.
          // The separate cold-picker/full-shell suite exercises the real readiness gate.
          for (const section of document.querySelectorAll('[data-studio-pending]')) section.hidden=false;
          document.getElementById('studio-loading')?.remove();}''')
        sheet = Image.new('RGB', (5*170, 4*120), '#10171c'); draw = ImageDraw.Draw(sheet)
        for group, names in NAMES.items():
            p.get_by_role('tab', name=group, exact=True).click()
            grid = p.get_by_role('group', name='Clock face' if group=='Clock' else 'Visualizer effect')
            expect(grid.get_by_role('button')).to_have_count(len(names))
            for name in names:
                tile = grid.get_by_role('button', name=name, exact=True)
                expect(tile).to_be_disabled()
                expect(tile).to_have_attribute('aria-pressed',str(name in ('Digital','Glow')).lower())
                art = tile.locator('.factory-image'); expect(art).to_have_attribute('aria-hidden','true')
                card_box, art_box = tile.bounding_box(), art.bounding_box()
                self.assertAlmostEqual(art_box['width'],card_box['width']-2,delta=1)
                self.assertAlmostEqual(art_box['height'],card_box['height']-42,delta=1)
                if not text: art.locator('img').evaluate('i=>i.decode()')
                image = Image.open(io.BytesIO(art.screenshot())).convert('RGB')
                self.assertGreater(min(image.size), 55, (scenario, name, image.size))
                # Count bright chromatic emitter pixels, not the dark gradient, enclosure or caption.
                # Exclude the card border/focus outline even if a legacy selector is lost.
                ink = image.crop((4,4,image.width-4,image.height-4))
                points = [(x,y) for y in range(ink.height) for x in range(ink.width)
                          if max(c:=ink.getpixel((x,y))) > 62 and max(c)-min(c)>24]
                counts.append(len(points))
                if points:
                    xs,ys=zip(*points); mask=Image.new('1', ink.size); ImageDraw.Draw(mask).point(points,fill=1)
                    shape=mask.crop((min(xs),min(ys),max(xs)+1,max(ys)+1)).resize((64,64))
                    shapes.add(hashlib.sha256(shape.tobytes()).digest())
                i=len(counts)-1; image.thumbnail((168,96));x,y=i%5*170,i//5*120
                sheet.paste(image,(x+(170-image.width)//2,y));draw.text((x+5,y+97),name,fill='white')
            if not text:
                active=grid.locator('[aria-pressed=true] .factory-image')
                level=p.locator('#header-brightness')
                # Reduced motion still lets the preview level dim the single raster plane.
                level.fill('0'); dark=Image.open(io.BytesIO(active.screenshot())).convert('RGB')
                interior=dark.crop((4,4,dark.width-4,dark.height-4))
                colors=[rgb for _,rgb in interior.getcolors(interior.width*interior.height)]
                self.assertFalse(any(max(c)>62 and max(c)-min(c)>24 for c in colors),group)
                self.assertFalse(any(max(c)>62 for c in colors),group)
                level.fill('255')
        if out:=os.getenv('RC35_ART_EVIDENCE'):
            Path(out).mkdir(parents=True,exist_ok=True);sheet.save(Path(out)/(scenario+'.png'))
        print(f'{scenario}: counts={counts}; distinct shapes={len(shapes)}',flush=True)
        self.assertTrue(all(n>=18 for n in counts), list(zip(SLUGS,counts)))
        self.assertEqual(len(shapes),19)
        self.assertEqual(writes, [])  # Rendering, selection-free browsing, fallback: no commands.
        p.evaluate("fixtureDevice={ip:'10.88.254.18',ipAddress:'10.88.254.18',port:9999,modeSelection:'fixture'};panel.refreshDevice()")
        for group,names in NAMES.items():
            p.get_by_role('tab',name=group,exact=True).click()
            for name in names:
                tile=p.get_by_role('button',name=name,exact=True);tile.click();expect(tile).to_be_enabled()
                expect(tile).to_have_attribute('aria-pressed','true')
        self.assertEqual(writes,SLUGS);self.assertEqual(unexpected,[]);self.assertEqual(errors,[])

    def test_desktop(self): self.exercise('desktop')
    def test_unstretched_button_with_working_canvas(self): self.exercise('desktop-start-aligned',unstretched=True)
    def test_android(self): self.exercise('android', android=True)
    def test_android_legacy_silent_canvas(self): self.exercise('android-legacy', android=True, legacy=True)
    def test_desktop_denied_canvas(self): self.exercise('desktop-no-canvas',fault='HTMLCanvasElement.prototype.getContext=()=>null')
    def test_desktop_denied_readback(self):
        self.exercise('desktop-no-readback',fault="CanvasRenderingContext2D.prototype.getImageData=()=>{throw new Error('readback denied')}")
    def test_android_no_svg_paint(self): self.exercise('android-no-vector-paint',android=True,legacy=True,text=True)


if __name__=='__main__': unittest.main()
