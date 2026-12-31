"""Offline panel pixel/command regression. No server, staging, device or graphics readback oracle.
Run: python -B test/test_rc35_preset_art_pixels.py (optional RC35_ART_EVIDENCE directory).
"""
import hashlib
import io
import json
import os
import runpy
import unittest
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageStat
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'app/public'
ADAPT = runpy.run_path(str(ROOT / 'platforms/android-test/studio_assets.py'))['public_bytes']
BASE = 'https://offline.lumatess.invalid/'
APPROVED = json.loads((ROOT / 'tools/preset-previews.json').read_bytes())
NAMES = {'Clock': ['Lifting', 'Motion', 'Sand(min)', 'Sand', 'Analog', 'Digital', 'Rotation'],
         'Music': ['Glow', 'Illusion', 'Block', 'Ripple', 'Soundtrack', 'Sparks', 'Color Spectrum',
                   'Spectrum', 'Column', 'Heartbeat', 'Seesaw', 'Box']}
BY_NAME = {s: s.lower().replace(' ', '-').replace('(min)', '-min') for group in NAMES.values() for s in group}
SLUGS = list(BY_NAME.values())


def snapshot(art):
    return Image.open(io.BytesIO(art.screenshot())).convert('RGB')


class MotionClockPreview(unittest.TestCase):
    def test_color_sweep_precedes_each_settled_digit(self):
        # These are review-loop timings, not measured LED dwell times.
        gallery = PUBLIC / 'preset-previews'
        with Image.open(gallery / 'motion.png') as poster:
            still = poster.convert('RGB').tobytes()
        # Exact poses belong to the approved master. The delivered WebP is lossy.
        master = ROOT / 'test/fixtures/preview-masters/app/public/preset-previews/motion.webp'
        shipped = gallery / 'motion.webp'
        self.assertEqual(hashlib.sha256(master.read_bytes()).hexdigest(),
                         '22cdf2140bdc5cffd45f976dbe58faf659382ad379f4e0af35692e112d363092')
        self.assertEqual(hashlib.sha256(shipped.read_bytes()).hexdigest(), APPROVED['motion.webp'])
        with Image.open(master) as clip, Image.open(shipped) as packed:
            self.assertEqual(clip.info['loop'], 0)
            self.assertEqual(packed.info['loop'], 0)
            self.assertEqual(packed.size, clip.size)
            self.assertEqual(packed.n_frames, clip.n_frames)
            frames = {}
            elapsed = 0
            for i in range(clip.n_frames):
                clip.seek(i)
                packed.seek(i)
                reference, delivered = clip.convert('RGBA'), packed.convert('RGBA')
                self.assertEqual(packed.info['duration'], clip.info['duration'], i)
                self.assertEqual(delivered.getchannel('A').tobytes(), reference.getchannel('A').tobytes(), i)
                pixels = reference.convert('RGB')
                diff = ImageChops.difference(pixels, delivered.convert('RGB'))
                self.assertLessEqual(max(ImageStat.Stat(diff).rms), 7.0, i)
                frames[elapsed] = (clip.info['duration'], hashlib.sha256(pixels.tobytes()).hexdigest())
                elapsed += clip.info['duration']
            sweep = 'ec6f977f5180eac0da395cd38230a11e0164a284bc2e100c565d920122b6b891'
            for start in (300, 5298):
                self.assertEqual(frames.get(start), (20, sweep), 'missing turquoise sweep')
            self.assertEqual(frames[2800], (2198, 'bb46181f0e0002be5432d46666181e4aae322f4a628b3dfaaab5e31082535f6a'))
            self.assertEqual(frames[7848], (2200, hashlib.sha256(still).hexdigest()))
            self.assertEqual((len(frames), elapsed), (238, 10048))


class PresetArtPixels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path,
                                         chromium_sandbox=True, args=['--disable-background-networking', '--no-proxy-server'])
        cls.addClassCleanup(cls.browser.close)

    def panel_page(self, *, android=False, legacy=False, unstretched=False, fault='', no_svg=False, missing=()):
        writes, unexpected, errors = [], [], []
        served = {}
        self.addCleanup(self.assertEqual, unexpected, [])
        self.addCleanup(self.assertEqual, errors, [])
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
                    if path in missing: return r.fulfill(status=404)
                    data = source(path)
                    served[path] = hashlib.sha256(data).hexdigest()
                    return r.fulfill(body=data,content_type='image/'+path.split('.')[-1])
                if path in ('studio-control.js', 'studio-play.js', 'studio-preview.js', 'bloom-cube.js', 'studio.css', 'studio-factory.css', 'lumatess-mark.svg'):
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
        if no_svg: p.add_style_tag(content='.preset-picker svg {visibility:hidden!important}')
        p.evaluate('''async () => {const {mountControl}=await import('./studio-control.js');
          window.fixtureDevice=null; window.panel=mountControl(document.getElementById('control'),{getDevice:()=>fixtureDevice});
          await panel.show();
          // This isolated panel mounts no studio.js; mirror its post-inventory reveal.
          // The separate cold-picker/full-shell suite exercises the real readiness gate.
          for (const section of document.querySelectorAll('[data-studio-pending]')) section.hidden=false;
          document.getElementById('studio-loading')?.remove();}''')
        return p, writes, served

    def assert_same_pixels(self, first, second, label):
        self.assertEqual(first.size, second.size, label)
        self.assertIsNone(ImageChops.difference(first, second).getbbox(), label)

    def exercise(self, scenario, **options):
        p, writes, served = self.panel_page(**options)
        counts, shapes = [], set()
        sheet = Image.new('RGB', (5*170, 4*120), '#10171c'); draw = ImageDraw.Draw(sheet)
        for group, names in NAMES.items():
            p.get_by_role('tab', name=group, exact=True).click()
            grid = p.get_by_role('group', name='Clock face' if group=='Clock' else 'Visualizer effect')
            expect(grid.get_by_role('button')).to_have_count(len(names))
            # Header brightness controls LED output, not the reduced-motion catalog posters.
            level = p.locator('#header-brightness')
            level.fill('0'); expect(level).to_have_value('0')
            for name in names:
                tile = grid.get_by_role('button', name=name, exact=True)
                if options.get('android'):
                    expect(tile).to_be_enabled()
                    expect(tile).to_have_attribute('aria-description', 'Preview only. No Tittle connected.')
                    tile.click()
                    self.assertEqual(writes, [], name)
                else:
                    expect(tile).to_be_disabled()
                self.assertIsNone(tile.get_attribute('aria-pressed'),name)
                expect(tile.locator('.preset-check')).to_have_count(0)
                art = tile.locator('.factory-image'); expect(art).to_have_attribute('aria-hidden','true')
                card_box, art_box = tile.bounding_box(), art.bounding_box()
                self.assertAlmostEqual(art_box['width'],card_box['width']-2,delta=1)
                self.assertAlmostEqual(art_box['height'], art_box['width'], delta=.1)
                self.assertGreaterEqual(card_box['height']-art_box['height'], 38-.1)
                slug = BY_NAME[name]
                path = f'preset-previews/{slug}.png'
                img = art.locator('img')
                expect(img).to_have_attribute('src', path)
                img.evaluate('i=>i.decode()')
                self.assertEqual(served[path], APPROVED[f'{slug}.png'], name)
                image = snapshot(art)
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
            sample = grid.get_by_role('button',name=names[0],exact=True).locator('.factory-image')
            zero = snapshot(sample)
            level.fill('255'); expect(level).to_have_value('255')
            self.assert_same_pixels(zero, snapshot(sample), group)
            # Negative control: only the approved raster supplies the bright pixels.
            hidden = p.add_style_tag(content='.preset-art img {visibility:hidden!important}')
            dark = snapshot(sample)
            interior = dark.crop((4,4,dark.width-4,dark.height-4))
            self.assertLessEqual(max(interior.tobytes()), 62, group)
            hidden.evaluate('e=>e.remove()')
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
                self.assertIsNone(tile.get_attribute('aria-pressed'),name)
                expect(tile.locator('.preset-check')).to_have_count(0)
        self.assertEqual(writes,SLUGS)

    def test_desktop(self): self.exercise('desktop')
    def test_unstretched_button_with_working_canvas(self): self.exercise('desktop-start-aligned',unstretched=True)
    def test_android(self): self.exercise('android', android=True)
    def test_android_legacy_silent_canvas(self): self.exercise('android-legacy', android=True, legacy=True)
    def test_desktop_denied_canvas(self): self.exercise('desktop-no-canvas',fault='HTMLCanvasElement.prototype.getContext=()=>null')
    def test_desktop_denied_readback(self):
        self.exercise('desktop-no-readback',fault="CanvasRenderingContext2D.prototype.getImageData=()=>{throw new Error('readback denied')}")
    def test_android_no_svg_paint(self): self.exercise('android-no-vector-paint',android=True,legacy=True,no_svg=True)

    def test_missing_media_falls_back_without_commands(self):
        p, writes, _ = self.panel_page(missing={'preset-previews/lifting.webp', 'preset-previews/glow.png'})
        p.get_by_role('tab', name='Clock', exact=True).click()
        tile = p.get_by_role('button', name='Lifting', exact=True)
        img = tile.locator('img'); img.evaluate('i=>i.decode()')
        motion_url = BASE + 'preset-previews/lifting.webp'
        requests = []
        p.on('request', lambda r: requests.append(r.url) if r.url == motion_url else None)
        tile.hover()
        poster = snapshot(img)
        # Reduce Motion cancels hover dwell. A stationary pointer must not restart it.
        p.emulate_media(reduced_motion='no-preference')
        p.wait_for_timeout(300)  # Beyond the 125 ms dwell, before a fresh pointer entry.
        self.assertTrue(tile.evaluate("e => e.matches(':hover')"))
        self.assertEqual(requests, [])
        p.mouse.move(0, 0)
        with p.expect_response(lambda r: r.url == motion_url and r.status == 404, timeout=5000):
            tile.hover()
        expect(img).to_have_attribute('src', 'preset-previews/lifting.png')
        img.evaluate('i=>i.decode()')
        restored = snapshot(img)
        self.assertEqual(restored.size, poster.size)
        # The card's 7px rounded edge is composited over its hover border.
        # Compare the poster interior exactly, not subpixel border blending.
        box = (7, 7, poster.width-7, poster.height-7)
        self.assert_same_pixels(poster.crop(box), restored.crop(box), 'Lifting fallback')
        self.assertEqual(requests, [motion_url])
        p.get_by_role('tab', name='Music', exact=True).click()
        tile = p.get_by_role('button', name='Glow', exact=True)
        art = tile.locator('.factory-image')
        expect(art).to_have_text('Preview unavailable'); expect(art).to_be_visible()
        expect(art.locator('img')).to_have_count(0); expect(tile).to_be_disabled()
        self.assertEqual(writes, [])


if __name__=='__main__': unittest.main()
