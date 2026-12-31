"""Cold launch the shipped Studio shell. Every request stays inside the fixture."""
import json
import mimetypes
import os
import runpy
import unittest
import re
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'app/public'
ANDROID = ROOT / 'platforms/android-test'
ORIGIN = 'https://offline.lumatess.invalid/'


class LampWheel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
        cls.addClassCleanup(cls.browser.close)

    def start(self, width, android=False, *, height=900, dpr=1, edition='web'):
        ctx = self.browser.new_context(viewport={'width':width,'height':height}, is_mobile=width<600,
                                       device_scale_factor=dpr, has_touch=width<600, service_workers='block')
        self.addCleanup(ctx.close)
        p = ctx.new_page(); p.set_default_timeout(2000)
        self.calls, self.errors = [], []
        p.on('pageerror', lambda e: self.errors.append(str(e)))
        self.addCleanup(self.assertEqual, self.errors, [])
        p.add_init_script("window.csp=[];document.addEventListener('securitypolicyviolation',e=>csp.push(e.violatedDirective))")
        assets = runpy.run_path(str(ANDROID/'studio_assets.py'))
        if android:
            def native(op, raw):
                body=json.loads(raw); self.calls.append((op,body))
                if op=='interfaces': return {'interfaces':[]}
                if op=='probe': return {'ok':True,'device':{'ipAddress':body['ip'],'port':9999,'source':'device-status','name':'Fixture'},'controlSelection':'fixture-proof'}
                if op in ('light','off'): return getattr(self,'lamp_reply',{'ok':True,'responseHex':'00 00 10 00 0d 0a'})
                raise AssertionError(op)
            p.expose_function('nativeCall',native)
            p.add_init_script("""window.AndroidStudio={legacy:()=>JSON.stringify({names:{}}),modeCatalog:()=>'[]',leaveSettings:()=>{},
                request:async(id,op,b)=>window.androidReply(id,await nativeCall(op,b))}""")
        def serve(route):
            path = route.request.url.removeprefix(ORIGIN)
            if route.request.method != 'GET':
                self.calls.append((route.request.method,path,route.request.post_data_json))
                return route.fulfill(json={'ok':True,'responseHex':'00 00 10 00 0d 0a'})
            if path.startswith('api/'):
                return route.fulfill(json={'tittles':[],'presets':[]})
            if path in ('android.js','studio.html') or path in assets['PUBLIC'] or path in ('setup-wizard.js','mode-log-fields.js'):
                data = (ANDROID/'studio/android.js').read_bytes() if path=='android.js' else assets['public_bytes'](path) if android else (PUBLIC/path).read_bytes()
                headers={'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'"} if path=='studio.html' and not android else {}
                if path == 'studio.html' and not android:
                    data = data.replace(b'data-help-edition="web"', f'data-help-edition="{edition}"'.encode())
                return route.fulfill(body=data,headers=headers,content_type='text/javascript' if path.endswith('.js') else mimetypes.guess_type(path)[0])
            return route.abort()
        p.route('**/*',serve); p.goto(ORIGIN+'studio.html')
        return p

    def test_desktop_launch_size_fits_lamp_favorites(self):
        main = (ROOT/'platforms/desktop/main.cjs').read_text(encoding='utf-8')
        match = re.search(r'new BrowserWindow\(\{[^}]*?width:(\d+),height:(\d+)', main)
        assert match is not None, 'Desktop launch dimensions not found'
        width, height = map(int, match.groups())
        self.assertEqual((width, height), (1220, 1000))
        # Model a framed desktop window, not a full-screen browser viewport.
        p = self.start(width - 16, height=height - 40, edition='windows')
        slots = p.locator('#lamp-favorites button')
        expect(slots).to_have_count(6)
        for item in [p.locator('#lamp-wheel'), *slots.all()]:
            expect(item).to_be_visible()
            self.assertTrue(item.evaluate('e=>e.getBoundingClientRect().bottom <= innerHeight'))
        self.assertTrue(p.evaluate('document.documentElement.scrollHeight <= innerHeight'))
        self.assertEqual(self.calls, [])

    def test_desktop_lamp_lower_strip(self):
        # Content bounds, not the outer window. Measure before any auto-scrolling actions.
        for edition, dpr in [('windows', 1), ('macos', 2)]:
            for width, height in [(1210, 809), (1280, 720), (1090, 620), (800, 600), (630, 640)]:
                with self.subTest(edition=edition, width=width, height=height):
                    p = self.start(width, height=height, dpr=dpr, edition=edition)
                    slots = p.locator('#lamp-favorites button')
                    expect(slots).to_have_count(6)
                    wheel = p.get_by_role('slider', name='Color', exact=True)
                    box = wheel.bounding_box()
                    preview = p.locator('#lamp-cube').bounding_box()
                    row = [s.bounding_box() for s in slots.all()]
                    self.assertEqual(p.evaluate('scrollY'), 0)
                    self.assertEqual(len({r['y'] for r in row}), 1)
                    for r in row:
                        self.assertGreaterEqual(r['height'], 58)
                        self.assertLessEqual(r['y'] + r['height'], height)
                    self.assertLess(preview['x'] + preview['width'], box['x'])
                    self.assertLess(box['y'] + box['height'], row[0]['y'])
                    self.assertLess(preview['y'] + preview['height'], row[0]['y'])
                    self.assertGreaterEqual(box['width'], 184)
                    self.assertLessEqual(box['width'], 224)
                    self.assertAlmostEqual(box['width'], box['height'], delta=1)
                    if width == 1210:
                        self.assertAlmostEqual(preview['height'], 275, delta=1)
                        self.assertAlmostEqual(box['width'], 218, delta=1)
                    p.mouse.click(box['x'] + .9 * box['width'], box['y'] + .5 * box['height'])
                    self.assertAlmostEqual(int(wheel.get_attribute('aria-valuenow')), 90, delta=1)
                    wheel.press('ArrowRight')
                    self.assertAlmostEqual(int(wheel.get_attribute('aria-valuenow')), 95, delta=1)
                    p.locator('#lamp-favorite-toggle').click()
                    expect(p.locator('#lamp-undo')).to_be_visible()
                    panel = p.locator('#panel-lamp').bounding_box()
                    self.assertLessEqual(panel['y'] + panel['height'], height)
                    self.assertEqual(p.evaluate('scrollY'), 0)
                    self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), width)
                    self.assertEqual(self.calls, [])
                    p.close()

    def test_macos_lamp_favorites_fit_short_retina_launch(self):
        # Actual RC5 renderer bounds, not the requested outer window size.
        p = self.start(1220, height=762, dpr=2, edition='macos')
        slots = p.locator('#lamp-favorites button')
        for saved in (0, 1):
            expect(slots).to_have_count(6)
            expect(p.locator('#lamp-favorites button:enabled')).to_have_count(saved)
            self.assertEqual(p.evaluate('scrollY'), 0)
            for item in [p.locator('#lamp-cube'), p.locator('#lamp-wheel'), *slots.all()]:
                expect(item).to_be_visible()
                box = item.bounding_box()
                self.assertGreaterEqual(box['height'], 44)
                self.assertLessEqual(box['y'] + box['height'], 762)
                expect(item).to_be_in_viewport(ratio=0.99)
            panel = p.locator('#panel-lamp').bounding_box()
            self.assertLessEqual(panel['y'] + panel['height'], 762)
            if not saved:
                p.locator('#lamp-favorite-toggle').click()
                expect(slots.first).to_be_enabled()
                p.reload()

        p.set_viewport_size({'width':630, 'height':480})
        slots.last.scroll_into_view_if_needed()
        expect(slots.last).to_be_in_viewport(ratio=0.99)
        self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'), 630)
        self.assertEqual(self.calls, [])

    def test_header_brightness_geometry_and_browsing_are_local(self):
        for width,android in [(320,True),(390,False),(1280,False)]:
            with self.subTest(width=width,android=android):
                p=self.start(width,android);level=p.get_by_role('slider',name='Brightness',exact=True)
                p.locator('#lamp-wheel').wait_for();expect(level).to_be_visible();expect(level).to_have_attribute('max','255')
                capsule=p.locator('.header-level');self.assertEqual(capsule.inner_text().strip(),'')
                thumb=capsule.locator('.sun-thumb');expect(thumb).to_be_visible()
                level.press('Home');expect(level).to_have_attribute('aria-valuetext','0%')
                low=thumb.bounding_box()['x'];level.press('ArrowRight');expect(level).to_have_value('1')
                p.get_by_role('tab',name='Settings',exact=True).click();expect(level).to_be_visible();level.press('End')
                expect(level).to_have_attribute('aria-valuetext','100%');self.assertGreater(thumb.bounding_box()['x'],low+20)
                expect(level).to_have_value('255');expect(p.locator('#device-power')).to_have_attribute('aria-pressed','false')
                expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','false')
                off,on,slider=[p.locator(id_).bounding_box() for id_ in ('#device-power','#device-resume','#header-brightness')]
                self.assertEqual(off['x']+off['width'],on['x']);self.assertLessEqual(on['x']+on['width'],slider['x'])
                self.assertLessEqual(slider['x']+slider['width'],width);self.assertGreaterEqual(slider['height'],32)
                self.assertLess(max(on['y'],slider['y']),min(on['y']+on['height'],slider['y']+slider['height']))
                self.assertFalse([call for call in self.calls if call[0] not in ('interfaces',)],self.calls)

    def test_lamp_save_copy(self):
        for android in (False, True):
            with self.subTest(android=android):
                p=self.start(390,android); lamp=p.locator('#panel-lamp'); save=lamp.get_by_role('button',name='Save',exact=True)
                expect(save).to_be_visible(timeout=1200)
                self.assertNotIn('Color preview',lamp.inner_text());self.assertNotIn('Save favorite',lamp.inner_text())
                save.click();expect(lamp.locator('#lamp-count')).to_have_text('1 / 6');self.assertEqual(self.calls,[('interfaces', {})] if android else [])

    def test_android_adapted_lamp_recall_requires_verified_target(self):
        p=self.start(390,True); slot=p.locator('#lamp-favorites button').first; star=p.locator('#lamp-favorite-toggle')
        # Choose, save and recall offline. Nothing is replayed upon connecting later.
        star.tap(); p.locator('#lamp-wheel').tap(); slot.tap(); self.assertEqual(self.calls,[('interfaces', {})])
        p.get_by_role('tab',name='Settings',exact=True).tap(); p.get_by_label('IP ADDRESS',exact=True).fill('10.77.0.91')
        p.get_by_role('button',name='Probe and select').tap(); expect(p.locator('#device-power')).to_be_enabled()
        p.get_by_role('tab',name='Lamp',exact=True).tap(); lights=lambda:[b for op,b in self.calls if op=='light']
        self.assertEqual(lights(),[]); slot.tap(); expect(p.locator('#power-status')).to_contain_text('acknowledged')
        self.assertEqual(lights(),[dict(ip='10.77.0.91',red=255,green=106,blue=0,intensity=255,selection='fixture-proof')])
        before=list(self.calls); star.tap(); p.locator('#lamp-undo').tap(); self.assertEqual(before,self.calls)

    def test_android_standalone_lamp_receipts_reach_shared_header(self):
        p=self.start(390,True); p.get_by_role('tab',name='Settings',exact=True).tap()
        p.get_by_label('IP ADDRESS',exact=True).fill('10.77.0.91');p.get_by_role('button',name='Probe and select').tap()
        expect(p.locator('#device-power')).to_be_enabled();p.get_by_role('tab',name='Lamp',exact=True).tap()
        status=p.locator('#power-status'); lamp=p.locator('#lamp-wheel'); off=p.locator('#device-power')
        expect(lamp).to_be_visible();expect(p.locator('#header-brightness')).to_be_enabled()
        for phase,label,button,message in [('not-sent','Lamp',lamp,'not sent.'),('sent-unverified','Off',off,'sent; reply unverified.'),('unknown','Lamp',lamp,'send status unknown.')]:
            self.lamp_reply={'ok':False,'lightOutcome':phase}; button.press('ArrowRight') if button is lamp else button.tap();expect(status).to_have_text(label+': '+message)
        self.lamp_reply={'ok':True,'lightOutcome':'acknowledged','lightAckVerified':True,'responseHex':'00 00 0d 0a'}
        lamp.press('ArrowRight');expect(status).to_contain_text('acknowledged the color command.')
        expect(status).to_be_empty(timeout=6500);expect(p.locator('#selection-mode')).to_be_empty(timeout=500)
        expect(p.locator('#device-resume')).to_have_attribute('aria-pressed','true')
        off.tap();expect(p.locator('#selection-mode')).to_have_text('Acknowledged: Off')
        self.lamp_reply={'ok':False,'lightOutcome':'sent-unverified'};p.locator('#device-resume').tap()
        expect(status).to_have_text('On: sent; reply unverified.')
        ops=[op for op,b in self.calls if op in ('off','light')];self.assertEqual(ops,['light','off','light','light','off','light'])

    def test_invalid_and_unavailable_favorite_storage_are_local(self):
        p=self.start(390); key='lumatess.lamp.favorites.v1'
        p.evaluate('k=>localStorage.setItem(k,JSON.stringify([[180,1],[360,1],[0,-1],"blue",[5,0,1],[5,2]]))',key); p.reload()
        expect(p.locator('#lamp-favorites button:enabled')).to_have_count(1)
        p.locator('#lamp-favorites button').first.click();expect(p.locator('#lamp-wheel')).to_have_attribute('aria-valuetext',re.compile('#00FFFF$'))
        p.evaluate("()=>{Storage.prototype.setItem=()=>{throw new DOMException('Denied','SecurityError')}}")
        p.locator('#lamp-favorite-toggle').click(); expect(p.locator('#lamp-count')).to_have_text('0 / 6')
        expect(p.locator('#lamp-storage-warning')).to_be_visible(); self.assertEqual(self.calls,[])

    def test_favorites_roundtrip_cancel_replace_remove_undo(self):
        p=self.start(390); wheel=p.locator('#lamp-wheel'); slots=p.locator('#lamp-favorites button')
        color=lambda:wheel.get_attribute('aria-valuetext').split()[-1]; star=p.locator('#lamp-favorite-toggle'); undo=p.locator('#lamp-undo')
        colors=[]
        for i in range(6):
            wheel.press('ArrowRight'); colors.append(color()); star.press('Enter')
            expect(slots.nth(i)).to_have_accessible_name(f'Recall favorite {i+1}, {colors[-1]}')
        self.assertEqual(len(set(colors)),6); p.reload()
        for i,saved_color in enumerate(colors):
            slots.nth(i).press('Space'); self.assertEqual(color(),saved_color)
        star.click(); expect(slots.nth(5)).to_be_disabled(); undo.click(); expect(star).to_be_focused()
        wheel.press('ArrowRight'); new=color(); star.click(); expect(star).to_have_text('Cancel')
        star.click(); expect(star).to_contain_text('Replace'); star.click(); slots.nth(2).click(); undo.click()
        expect(slots.nth(2)).to_have_accessible_name('Recall favorite 3, '+colors[2]); star.click(); slots.nth(2).click()
        p.reload(); slots.nth(2).click(); self.assertEqual(color(),new); star.click(); p.reload()
        expect(slots.nth(2)).to_be_disabled(); expect(p.locator('#lamp-count')).to_have_text('5 / 6')
        self.assertEqual(self.calls,[])

    def test_cold_launch_offline_picker(self):
        for width,android in [(320,True),(390,False),(1280,False)]:
            with self.subTest(width=width, android=android):
                p=self.start(width,android); wheel=p.get_by_role('slider',name='Color',exact=True)
                expect(wheel).to_be_visible(timeout=1500)
                expect(p.locator('#active-device option:checked')).to_have_text('Not connected')
                expect(p.locator('#device-power')).to_be_disabled()
                expect(p.locator('#lamp-wheel')).to_have_attribute('aria-valuetext',re.compile('#FF6A00$'))
                expect(p.locator('#lamp-favorites button:disabled')).to_have_count(6)
                expect(p.locator('.lamp-values, #lamp-swatch, #lamp-hex, #control-random')).to_have_count(0,timeout=500)
                box=wheel.bounding_box(); self.assertGreaterEqual(box['width'],170)
                self.assertAlmostEqual(box['height'],box['width'],delta=1)
                self.assertIn('conic-gradient',wheel.evaluate('e=>getComputedStyle(e).backgroundImage'))
                if width<600: wheel.tap()
                else: wheel.click()
                expect(p.locator('#lamp-wheel')).to_have_attribute('aria-valuetext',re.compile('#FFFFFF$'))
                expect(p.locator('#panel-lamp input[type=color]')).to_have_count(0)
                expect(p.get_by_role('img',name='Lamp illustration: #FFFFFF')).to_be_visible()
                self.assertEqual(p.locator('#lamp-favorites').evaluate("e=>getComputedStyle(e).gridTemplateColumns.split(' ').length"),3 if width<600 else 6)
                wheel.press('ArrowUp'); expect(p.locator('#lamp-wheel')).not_to_have_attribute('aria-valuetext',re.compile('#FFFFFF$'))
                expect(p.locator('#header-brightness')).to_have_value('255')
                p.locator('#lamp-wheel').press('ArrowRight'); p.locator('#lamp-favorite-toggle').click()
                expect(p.locator('#lamp-favorites button:enabled')).to_have_count(1)
                self.assertLessEqual(p.evaluate('document.documentElement.scrollWidth'),width)
                self.assertEqual(self.calls,[('interfaces', {})] if android else []); self.assertEqual(p.evaluate('csp'),[])
