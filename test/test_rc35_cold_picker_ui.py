"""RC35 source-shell fixtures. No build, live server, device or outbound requests."""
import json
import mimetypes
import os
import sys
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT / 'platforms/android-test'
sys.path.insert(0, str(ANDROID))
from studio_assets import EXTRAS, PUBLIC, public_bytes

A, B = '10.88.254.25', '10.88.254.21'
PREF = 'lumatess.studio.current-device.v1'
ROWS = [dict(name='Fixture Light', ipAddress=ip, macAddress='02:00:00:00:00:' + mac)
        for ip, mac in [(A, '01'), (B, '02')]]


class Rc35ColdPicker(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start(); cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path)
        cls.addClassCleanup(cls.browser.close)

    def fixture(self, *, hosted=False, rows=ROWS, preferred=A):
        ctx = self.browser.new_context(service_workers='block'); self.addCleanup(ctx.close)
        self.page = p = ctx.new_page(); self.errors = []; self.traffic = []
        p.on('pageerror', lambda error: self.errors.append(str(error)))
        self.interface_reads = []
        self.hosted = hosted
        base = 'https://' + ('hosted' if hosted else 'offline') + '.lumatess.invalid/'
        def intercept(route):
            req = route.request; path = urlsplit(req.url).path.lstrip('/')
            if req.url.startswith(base) and req.method == 'GET':
                if hosted and req.url == base + 'api/interfaces' and req.post_data_buffer is None:
                    self.interface_reads.append(req.method)
                    return route.fulfill(json={'interfaces': []})
                if path in PUBLIC or path in EXTRAS:
                    data = public_bytes(path) if path in PUBLIC else (ANDROID/'studio'/path).read_bytes()
                    return route.fulfill(body=data, content_type='text/javascript' if path.endswith('.js') else mimetypes.guess_type(path)[0])
                if path == 'api/studio/modes': return route.fulfill(json={'presets':[]})
            self.traffic.append((req.method, path)); route.abort()
        ctx.route('**/*', intercept)
        p.add_init_script("""localStorage.setItem('android.prefsImported.v1','1');
            localStorage.setItem('lumatess.lamp.favorites.v1','[[123,1]]');
            localStorage.setItem('tittleSavedDevices',%s);
            const preferred=%s; if(preferred)localStorage.setItem('%s', JSON.stringify({ip:preferred}));
            window.calls=[]; if(location.hostname==='offline.lumatess.invalid') window.AndroidStudio={modeCatalog:()=>'[]',leaveSettings:()=>{},
              forget:ip=>calls.push({op:'forget',body:{ip}}),request:(id,op,body)=>{
                calls.push({id,op,body:JSON.parse(body)});
                if(op==='interfaces') androidReply(id,{interfaces:[]});
              }};""" % (json.dumps(json.dumps(rows)), json.dumps(preferred), PREF))
        self.menu = p.locator('#active-device')
        return base + 'studio.html'

    def tearDown(self):
        self.assertEqual(self.errors, []); self.assertEqual(self.traffic, [])
        self.assertEqual(self.interface_reads, ['GET'] if self.hosted else [])

    def assert_bridge(self, *after_startup):
        calls = self.page.evaluate('calls.map(c => [c.op, c.body])')
        self.assertEqual(calls, [['interfaces', {}], *after_startup])

    def reply_probe(self, device, selection):
        # The startup interface snapshot has its own ID. Even a late reply
        # must address the original probe, not that read or the current peer.
        ids = self.page.evaluate("ip => calls.filter(c => c.op === 'probe' && c.body.ip === ip).map(c => c.id)",
                                 device['ipAddress'])
        self.assertEqual(len(ids), 1)
        self.page.evaluate('([id,reply]) => androidReply(id,reply)',
                           [ids[0], dict(ok=True, device=dict(device, source='device-info'), controlSelection=selection)])

    def closed_text(self):
        # Chromium's own closed combobox value, not the inventory/option texts.
        expect(self.menu).to_be_visible()
        cdp = self.page.context.new_cdp_session(self.page)
        try:
            root = cdp.send('DOM.getDocument')['root']['nodeId']
            node = cdp.send('DOM.querySelector', {'nodeId':root, 'selector':'#active-device'})['nodeId']
            ax = cdp.send('Accessibility.getPartialAXTree', {'nodeId':node,'fetchRelatives':False})['nodes'][0]
            self.assertEqual(ax['role']['value'], 'combobox')
            return ax.get('value',{}).get('value','')
        finally: cdp.detach()

    def test_rc35_forgetting_verified_twin_leaves_closed_prompt_not_other_twin(self):
        url = self.fixture(); p = self.page; p.goto(url)
        expect(p.locator('#power-status')).to_contain_text('Checking Fixture Light')
        self.reply_probe(ROWS[0], 'fixture')
        expect(p.locator('#device-power')).to_be_enabled()
        self.assertEqual(self.closed_text(), 'Fixture Light · ' + A)
        p.get_by_role('tab',name='Settings',exact=True).click()
        p.once('dialog',lambda d:d.accept())
        p.get_by_role('button',name=f'Remove saved device Fixture Light ({A})').click()
        expect(p.locator('.saved-device-row')).to_have_count(1)
        self.assertEqual(self.closed_text(), 'Choose a device…')
        expect(self.menu).to_have_value(''); expect(p.locator('#device-power')).to_be_disabled()
        self.assertIsNone(p.evaluate('k=>localStorage.getItem(k)',PREF))
        self.assert_bridge(['probe', {'ip': A, 'timeoutMs': 3000}], ['interfaces', {}], ['forget', {'ip': A}])
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), [ROWS[1]])

    def test_rc35_android_cold_paint_never_publishes_template_or_cached_authority(self):
        url = self.fixture(hosted=True); p = self.page
        held, probes, posts = {}, [], []
        p.on('request',lambda r:posts.append((r.method,urlsplit(r.url).path)) if r.method!='GET' else None)
        def pause(key):
            def intercept(r): held[key] = r
            return intercept
        p.route('**/studio.js', pause('module'))
        p.route('**/api/saved-tittles', pause('inventory'))
        p.route('**/api/studio/modes', pause('catalog'))
        def probe(r): probes.append(r.request.post_data_json); held['probe'] = r
        p.route('**/api/probe',probe)
        p.goto(url, wait_until='commit')
        # Allow frames before any Studio module runs, and while inventory is pending.
        for phase in ['module','inventory']:
            p.locator('#lamp-count').wait_for(state='attached')
            p.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
            expect(p.get_by_text('Loading Lumatess…',exact=True)).to_be_visible(timeout=700)
            expect(p.locator('#tab-weather')).to_be_hidden(); expect(self.menu).to_be_hidden()
            expect(p.locator('#lamp-count')).to_be_hidden(); expect(p.locator('#device-power')).to_be_disabled()
            self.assertEqual(probes,[])
            if phase=='module':
                with p.expect_request('**/api/saved-tittles'): held['module'].fallback()
        with p.expect_request('**/api/probe'): held['inventory'].fulfill(json={'tittles':ROWS})
        # Do not wait for the remote catalog or imply verification while checking.
        expect(p.locator('#lamp-count')).to_be_visible(); expect(p.locator('#lamp-count')).to_have_text('1 / 6')
        expect(p.locator('#tab-weather')).to_be_hidden(); expect(p.locator('#power-status')).to_contain_text('Checking Fixture Light')
        self.assertEqual(self.closed_text(),'Fixture Light · '+A)
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual(probes,[{'ip':A,'timeoutMs':3000}])
        held['probe'].fulfill(json={'ok':True,'device':{**ROWS[0],'source':'device-info'}})
        expect(p.locator('#device-power')).to_be_enabled(); expect(self.menu).to_have_value(A)
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), ROWS)
        held['catalog'].fulfill(json={'presets':[]})
        self.assertEqual(posts,[('POST','/api/probe')])

    def test_rc35_android_inventory_deadline_releases_ui_ignores_late_snapshot(self):
        url = self.fixture(hosted=True, rows=[]); p = self.page
        held = []; p.route('**/api/saved-tittles',lambda r:held.append(r)); p.clock.install()
        with p.expect_request('**/api/saved-tittles'): p.goto(url)
        p.clock.fast_forward(12000)
        expect(p.locator('#lamp-count')).to_be_visible(timeout=800)
        expect(p.locator('#power-status')).to_contain_text('browser records only')
        self.assertEqual(self.closed_text(),'Not connected')
        # An actual fetch may already be aborted. Deliver the held result if still accepted.
        held[0].fulfill(json={'tittles':ROWS})
        p.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        self.assertEqual(self.closed_text(),'Not connected'); expect(p.locator('#device-power')).to_be_disabled()

    def test_rc35_android_missing_probe_reply_times_out_and_late_success_cannot_arm_power(self):
        url = self.fixture(); p = self.page; p.clock.install(); p.goto(url)
        expect(p.locator('#power-status')).to_contain_text('Checking Fixture Light')
        p.clock.fast_forward(12000)
        expect(p.locator('#power-status')).to_contain_text('Could not connect',timeout=800)
        self.assertEqual(self.closed_text(),'Fixture Light · '+A); expect(p.locator('#device-power')).to_be_disabled()
        p.get_by_role('button',name='Details').click(); expect(p.locator('#status-reason')).to_contain_text('timed out')
        self.reply_probe(ROWS[0], 'late')
        p.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        expect(p.locator('#device-power')).to_be_disabled(); expect(p.locator('#power-status')).to_contain_text('Could not connect')
        self.assert_bridge(['probe', {'ip': A, 'timeoutMs': 3000}])

    def test_rc35_android_timed_out_bridge_read_does_not_block_explicit_retry(self):
        url = self.fixture(); p = self.page; p.clock.install(); p.goto(url)
        expect(p.locator('#power-status')).to_contain_text('Checking Fixture Light')
        p.clock.fast_forward(12000); expect(p.locator('#device-power')).to_be_disabled()
        p.get_by_role('tab',name='Settings',exact=True).click()
        p.get_by_role('button',name=f'Use device Fixture Light ({B})').click()
        p.evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')
        expected = [['probe', {'ip': A, 'timeoutMs': 3000}], ['interfaces', {}],
                    ['probe', {'ip': B, 'timeoutMs': 3000, 'includeCurrentMode': True}]]
        self.assert_bridge(*expected)
        self.reply_probe(ROWS[1], 'second')
        expect(p.locator('#device-power')).to_be_enabled()
        self.reply_probe(ROWS[0], 'late')
        self.assertEqual(self.closed_text(),'Fixture Light · '+B)
        self.assert_bridge(*expected)

    def test_rc35_android_missing_shell_module_reports_failure_without_revealing_defaults(self):
        url = self.fixture(); p = self.page
        p.route('**/studio.js',lambda r:r.abort()); p.goto(url)
        expect(p.get_by_role('status').filter(has_text='Could not load Lumatess')).to_be_visible(timeout=800)
        expect(p.locator('#tab-weather')).to_be_hidden(); expect(self.menu).to_be_hidden()
        expect(p.locator('#lamp-count')).to_be_hidden(); expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual(p.evaluate('calls'),[])

    def test_rc35_android_startup_mask_survives_missing_main_stylesheet(self):
        url = self.fixture(); p = self.page; held = []
        p.route('**/studio.css',lambda r:r.abort()); p.route('**/studio.js',lambda r:held.append(r))
        with p.expect_request('**/studio.js'): p.goto(url,wait_until='commit')
        expect(p.get_by_text('Loading Lumatess…',exact=True)).to_be_visible()
        expect(p.locator('#tab-weather')).to_be_hidden(timeout=500)
        expect(p.locator('#lamp-count')).to_be_hidden(); expect(self.menu).to_be_hidden()
        held[0].abort()

    def test_rc35_android_empty_sole_and_ambiguous_startup_keep_read_only_policy(self):
        for rows, preferred, expected_ip, label in [
            ([], A, None, 'Not connected'),
            (ROWS[1:], None, B, 'Fixture Light · '+B),
            (ROWS, None, None, 'Choose a device…'),
        ]:
            with self.subTest(label=label):
                url = self.fixture(rows=rows, preferred=preferred); p = self.page; p.goto(url)
                self.assertEqual(self.closed_text(),label)
                expect(p.locator('#lamp-count')).to_have_text('1 / 6'); expect(p.locator('#device-power')).to_be_disabled()
                if expected_ip:
                    self.assert_bridge(['probe', {'ip': expected_ip, 'timeoutMs': 3000}])
                else:
                    self.assert_bridge()
                self.assertEqual(self.errors,[]); self.assertEqual(self.traffic,[])
                p.close()
