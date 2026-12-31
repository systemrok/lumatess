"""Mounted Studio + real isolated saved store. All device traffic is intercepted."""
import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
A, B, C = '192.0.2.11', '192.0.2.12', '192.0.2.13'
CURRENT = 'lumatess.studio.current-device.v1'


def cube(ip, mac='02:00:00:00:00:aa'):
    return dict(ipAddress=ip, name='Spin-R', macAddress=mac, source='device-info')


class MountedStore(unittest.TestCase):
    server_args = ['node', 'app/src/server.js']

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        env = {k: v for k, v in os.environ.items() if k.upper() in {'PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR'}}
        env.update(TITTLE_DATA_DIR=directory.name, PORT='0', LUMATESS_HOST='127.0.0.1')
        server = subprocess.Popen(self.server_args, cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True)
        self.addCleanup(server.stdout.close)
        self.addCleanup(server.wait, 5)
        self.addCleanup(server.terminate)
        self.base = server.stdout.readline().strip().split()[-1]
        self.assertEqual(urlsplit(self.base).hostname, '127.0.0.1')
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path,
                                    args=['--disable-background-networking', '--no-proxy-server'])
        self.addCleanup(browser.close)
        self.page = browser.new_page(service_workers='block')
        self.addCleanup(self.page.close)
        self.probe_status, self.reply, self.discovered = 200, cube(A), []
        self.unexpected, self.posts, self.errors, self.probe_bodies = [], [], [], []
        self.renames, self.saves = [], []
        self.page.context.route('**/*', self.route)
        self.page.on('pageerror', lambda e: self.errors.append(str(e)))
        self.page.goto(self.base + '/#device')
        self.rows = self.page.locator('.saved-device-row')
        expect(self.page.get_by_text('No saved devices yet.')).to_be_visible()

    def route(self, route):
        req = route.request
        path = req.url.removeprefix(self.base + '/')
        if req.method == 'POST':
            self.posts.append(path)
        if path == 'api/interfaces':
            return route.fulfill(json={'interfaces': [{'interface':'test0', 'kind':'Ethernet', 'address':'192.0.2.1'}]})
        if path == 'api/probe':
            self.probe_bodies.append(req.post_data_json)
            return route.fulfill(status=self.probe_status, json={'ok':self.probe_status == 200, 'device':self.reply, 'error':'Offline'})
        if path == 'api/scan':
            return route.fulfill(json={'ok':True, 'devices':self.discovered})
        if path == 'api/rename' and req.method == 'POST':
            body = req.post_data_json
            self.renames.append(body)
            return route.fulfill(json={'ok': True, 'verified': True, 'device': {
                'ipAddress':body['ip'], 'macAddress':body['expectedMac'], 'name':body['name'], 'firmwareVersionLabel':'2.10'}})
        if path == 'api/saved-tittles' and req.method == 'PATCH':
            self.unexpected.append((req.method, path))
            return route.abort()
        if path == 'api/saved-tittles' and req.method == 'POST':
            self.saves.append(req.post_data_json)
        if path == 'api/saved-tittles' or (req.url.startswith(self.base + '/') and req.method == 'GET' and not path.startswith('api/')) or (req.method == 'GET' and path in ('api/setup/capabilities','api/studio/scenes','api/studio/modes')):
            return route.continue_()
        self.unexpected.append((req.method, path))
        route.abort()

    def tearDown(self):
        self.assertEqual(self.unexpected, [])
        self.assertEqual(self.errors, [])

    def records(self):
        return self.page.request.get(self.base + '/api/saved-tittles').json()['tittles']

    def assert_no_storage_ui(self):
        self.assertEqual(self.rows.locator('.saved-device-storage, meter, [role="meter"]').count(), 0)
        for text in self.rows.all_text_contents():
            self.assertNotRegex(text, r'(?i)storage|MiB|\d+%')

    def probe(self, ip=A):
        self.page.get_by_label('IP ADDRESS').fill(ip)
        self.page.get_by_role('button', name='Probe and select').click()


class DesktopOrder(MountedStore):
    server_args = ['node', '--input-type=module', '-e', """
        import {createStudioServer} from './app/src/server.js';
        const server=createStudioServer({desktopModes:true,desktopPlatform:'win32',authorizeClient:()=>true});
        server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port));"""]

    def test_browser_only_alias_is_retired_before_startup_verification(self):
        p = self.page
        alias = dict(cube(A), name='Old alias', customName=True)
        other = dict(cube(B, '02:00:00:00:00:bb'), name='Shelf', customName=False)
        pref = dict(ip=A, name=alias['name'], macAddress=alias['macAddress'], customName=True)
        p.evaluate('''([key,choice,rows])=>{
            localStorage[key]=JSON.stringify(choice);localStorage.tittleSavedDevices=JSON.stringify(rows);
        }''', [CURRENT, pref, [alias, other]])
        p.route('**/api/saved-tittles', lambda r: r.fulfill(status=503, json={'error':'Store unavailable'}))
        held = []
        def hold(route):
            held.append(route)
        p.route('**/api/probe', hold)
        p.reload()
        selected = p.locator('#active-device option:checked')
        field = self.rows.filter(has_text=A).locator('input')
        placeholder = f'Tittle @ {A}'
        expect(p.locator('#power-status')).to_contain_text('Checking')
        expect(selected).to_have_text(f'{placeholder} · {A}')
        expect(field).to_have_value(placeholder)
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual([r.request.post_data_json for r in held], [dict(ip=A,timeoutMs=3000)])
        held[0].fulfill(json={'ok':False,'error':'Offline'})
        p.unroute('**/api/probe', hold)
        expect(p.locator('#power-status')).to_have_text(f'Could not connect to {placeholder}.')
        self.probe_status = 503
        p.reload()
        expect(p.locator('#power-status')).to_contain_text('Could not connect')
        expect(selected).to_have_text(f'{placeholder} · {A}')
        expect(field).to_have_value(placeholder)
        expect(self.rows.filter(has_text=B).locator('input')).to_have_value('Shelf')
        cached = p.evaluate('JSON.parse(localStorage.tittleSavedDevices)')
        self.assertEqual([d['name'] for d in cached], [placeholder, 'Shelf'])
        self.assertEqual(cached[0]['macAddress'], alias['macAddress'])
        self.assertFalse(cached[0].get('customName'))
        self.assertEqual(p.evaluate('k=>JSON.parse(localStorage[k])', CURRENT),
                         dict(ip=A, name=placeholder, macAddress=alias['macAddress']))
        self.assertEqual(self.posts, ['api/probe'])
        # Only an explicit, successful selection persists a newly reported name.
        self.probe_status, self.reply = 200, dict(cube(A), name='Office')
        self.rows.filter(has_text=A).get_by_role('button', name='Use device').click()
        expect(p.locator('#power-status')).to_contain_text('in this browser only')
        self.probe_status = 503
        p.reload()
        expect(p.locator('#power-status')).to_contain_text('Could not connect')
        expect(selected).to_have_text(f'Office · {A}')
        expect(field).to_have_value('Office')
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual(self.posts, ['api/probe']*3)

    def test_full_browser_cache_keeps_new_device_at_end_after_store_failure(self):
        p = self.page
        ips = [f'198.51.{i // 256}.{i % 256}' for i in range(512)]
        p.evaluate("ips=>localStorage.tittleSavedDevices=JSON.stringify(ips.map(ipAddress=>({ipAddress})))", ips)
        p.reload(); expect(self.rows).to_have_count(len(ips))
        p.route('**/api/saved-tittles', lambda r: r.fulfill(status=503,json={'error':'Store unavailable'})
                if r.request.method=='POST' else r.fallback())
        self.probe(A)
        expect(p.locator('#power-status')).to_contain_text('in this browser only')
        cached = p.evaluate('JSON.parse(localStorage.tittleSavedDevices).map(d=>d.ipAddress)')
        self.assertEqual(cached[-1], A)
        self.assertEqual(cached[:-1], ips[:-1])

    def test_browser_only_and_server_rows_keep_order_through_failed_then_successful_save(self):
        p = self.page
        devices = [cube(A), cube(B,'02:00:00:00:00:bb'), cube(C,'02:00:00:00:00:cc')]
        p.evaluate("d=>localStorage.setItem('tittleSavedDevices',JSON.stringify(d))", devices)
        p.reload()
        expect(self.rows).to_have_count(3)
        menu = p.locator('#active-device')
        p.route('**/api/saved-tittles',lambda r: r.fulfill(status=503,json={'error':'Store unavailable'})
                if r.request.method=='POST' and r.request.post_data_json['ipAddress']==C else r.fallback())
        for device in (devices[2],devices[1]):
            ip = device['ipAddress']; self.reply = {**device, 'firmwareVersionLabel':'2.10'}
            with p.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method=='POST'):
                menu.select_option(ip)
            expect(self.rows.filter(has_text=ip)).to_contain_text('2.10')
            expect(menu.locator('option[value^="192."]')).to_have_text([f'Spin-R · {d}' for d in [A,B,C]])
            self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices).map(d=>d.ipAddress)'), [A,B,C])
        p.reload(); expect(p.locator('#device-power')).to_be_enabled()
        expect(self.rows.locator('.saved-device-meta')).to_have_text([re.compile(re.escape(ip)) for ip in [A,B,C]])
        expect(menu).to_have_value(B)
        expect(menu.locator('option[value^="192."]')).to_have_text([f'Spin-R · {d}' for d in [A,B,C]])
        self.assertEqual([r['ipAddress'] for r in self.records()], [B])

    def test_windows_discover_shows_progress_until_interfaces_arrive(self):
        p = self.page
        held = []
        p.route('**/api/interfaces', lambda route: held.append(route))
        with p.expect_request('**/api/interfaces'):
            p.reload()
        picker = p.get_by_label('Network interface')
        discover = p.get_by_role('button', name='Discover', exact=True)
        expect(picker).to_be_visible()
        expect(picker).to_be_disabled()
        expect(discover).to_be_disabled()
        self.assertEqual(picker.evaluate('s => s.selectedOptions[0]?.text'), 'Finding network adapters…')
        expect(picker).to_have_value('')
        expect(picker).to_have_attribute('aria-busy', 'true')
        self.assertEqual(len(held), 1)
        held[0].fulfill(json={'interfaces': [dict(interface='Ethernet', kind='Ethernet', address=A)]})
        expect(picker).to_have_value(A)
        expect(picker).to_be_enabled()
        expect(discover).to_be_enabled()
        expect(picker.locator('option')).to_have_count(1)
        self.assertNotEqual(picker.get_attribute('aria-busy'), 'true')
        self.assertNotIn('api/scan', self.posts)

    # Only the desktop shell uses server-side picker logs; Web logs stay in the page.
    def test_discover_picker_logs_default_change_and_use(self):
        rows=[dict(interface=n,kind=k,address=ip) for n,k,ip in [('LAN','Ethernet',A),('Radio','Wi-Fi',B)]]
        events=[]
        self.page.route('**/api/interfaces',lambda r:r.fulfill(json=dict(interfaces=rows,pickerLog=8)))
        def record(r):
            events.append(r.request.post_data_json);r.fulfill(json={'ok':True})
        self.page.route('**/api/setup/picker-log',record);self.page.reload()
        picker=self.page.get_by_label('Network interface');expect(picker).to_have_value(A)
        picker.select_option(B);self.page.get_by_role('button',name='Discover',exact=True).click()
        expect(self.page.locator('#power-status')).to_contain_text('No replies.')
        self.assertEqual(events,[dict(picker=8,event=e,index=i) for e,i in [('displayed',0),('selected',1),('confirmed',1)]])


class StorageLifecycle(MountedStore):
    def setUp(self):
        super().setUp()
        self.reply = dict(cube(A), firmwareVersionLabel='2.10', source='device-status', storageUsedTenthsMiB=42)
        with self.page.expect_response(lambda r:r.url.endswith('api/saved-tittles') and r.request.method=='POST'):
            self.probe(A)
        expect(self.rows.locator('.saved-device-meta')).to_contain_text('Firmware v.2.10')
        self.assert_no_storage_ui()

    def test_automatic_restore_rejects_replacement(self):
        self.reply.update(name='Replacement', macAddress='02:00:00:00:00:cc', firmwareVersionLabel='2.5')
        self.page.reload()
        expect(self.page.locator('#power-status')).to_contain_text('changed', timeout=2000)
        expect(self.page.locator('#device-power')).to_be_disabled()
        expect(self.rows.locator('[aria-pressed=true]')).to_have_count(0)
        self.assert_no_storage_ui()
        self.assertEqual(self.records()[0]['macAddress'], cube(A)['macAddress'])
        self.assertEqual(len(self.saves),1)

    def test_restore_reports_firmware_without_saving(self):
        self.reply.update(firmwareVersionLabel='2.5')
        self.page.reload()
        expect(self.page.locator('#power-status')).to_contain_text('connected')
        expect(self.rows.locator('.saved-device-meta')).to_contain_text('v.2.5', timeout=1200)
        self.assert_no_storage_ui()
        self.assertEqual(len(self.saves),1)

    def test_legacy_storage_is_not_rendered_or_refreshed(self):
        key = 'lumatess.storage.v1.' + A
        self.assertIsNone(self.page.evaluate('k => localStorage.getItem(k)', key))
        old = json.dumps({'mac':cube(A)['macAddress'], 'used':80})
        self.page.evaluate('([k,v]) => localStorage.setItem(k,v)', [key,old])
        self.page.reload()
        expect(self.page.locator('#power-status')).to_contain_text('connected')
        self.assert_no_storage_ui()
        self.probe_status = 503
        self.probe(A)
        expect(self.page.locator('#power-status')).to_contain_text('Could not connect')
        self.assert_no_storage_ui()
        self.assertEqual(self.page.evaluate('k => localStorage.getItem(k)', key), old)

    def test_valid_identity_invalid_usage(self):
        del self.reply['storageUsedTenthsMiB']
        with self.page.expect_response(lambda r:r.url.endswith('api/saved-tittles') and r.request.method=='POST'):
            self.probe(A)
        self.assert_no_storage_ui()

    def test_shared_offline(self):
        p=self.page
        p.route('**/api/saved-tittles',lambda r:r.fulfill(status=503,json={'error':'Offline fixture'}))
        p.evaluate('window.dispatchEvent(new Event("focus"))')
        expect(p.locator('.saved-devices [role=status]')).to_contain_text('Cached inventory')
        self.assert_no_storage_ui()

    def test_other_client_readds_without_reading(self):
        p=self.page
        p.request.delete(self.base+'/api/saved-tittles',data={'ipAddress':A})
        p.evaluate('window.dispatchEvent(new Event("focus"))')
        expect(self.rows).to_have_count(0)
        p.request.post(self.base+'/api/saved-tittles',data={**cube(A),'firmwareVersionLabel':'2.10'})
        p.evaluate('window.dispatchEvent(new Event("focus"))')
        expect(self.rows).to_have_count(1)
        self.assert_no_storage_ui()

    def test_move_keeps_both_identities_without_meters(self):
        self.discovered=[dict(self.reply,ipAddress=C),dict(self.reply,ipAddress=B,
                         macAddress='02:00:00:00:00:bb',storageUsedTenthsMiB=85)]
        self.page.get_by_role('button',name='Discover',exact=True).click()
        expect(self.rows).to_have_count(2)
        expect(self.rows.filter(has_text=B)).to_contain_text('02:00:00:00:00:bb')
        expect(self.rows.filter(has_text=C)).to_have_count(1)
        self.assert_no_storage_ui()

    def test_late_probe_after_discovery(self):
        p=self.page; held=[]
        p.route('**/api/probe',lambda r:held.append(r),times=1)
        with p.expect_request('**/api/probe'):self.probe(A)
        self.discovered=[dict(self.reply,storageUsedTenthsMiB=130)]
        p.get_by_role('button',name='Discover',exact=True).click()
        expect(p.get_by_role('button',name='Discover',exact=True)).to_be_enabled()
        held[0].fulfill(json=dict(ok=True,device=self.reply))
        expect(p.locator('#power-status')).to_contain_text('connected')
        self.assert_no_storage_ui()

    def test_late_discovery_after_probe(self):
        p=self.page; held=[]
        p.route('**/api/scan',lambda r:held.append(r),times=1)
        with p.expect_request('**/api/scan'):p.get_by_role('button',name='Discover',exact=True).click()
        earlier = dict(self.reply)
        self.reply.update(name='Newer', storageUsedTenthsMiB=130)
        with p.expect_response(lambda r:r.url.endswith('api/saved-tittles') and r.request.method=='POST'):
            self.probe(A)
        expect(p.locator('#power-status')).to_contain_text('connected')
        held[0].fulfill(json=dict(ok=True,devices=[earlier]))
        expect(p.get_by_role('button',name='Discover',exact=True)).to_be_enabled()
        expect(self.rows.locator('.saved-device-name')).to_have_value('Newer')
        self.assertEqual(self.records()[0]['name'], 'Newer')
        self.assert_no_storage_ui()


class DeviceAutosave(MountedStore):
    def test_reports_mode_at_selection_in_header_not_tab_or_saved_inventory(self):
        p=self.page
        modes=p.locator('#header-status #selection-mode')
        self.reply={**cube(A),'currentMode':'Music'}
        self.probe()
        expect(p.locator('#power-status')).to_have_text('Spin-R connected · reported mode: Music.', timeout=2000)
        expect(modes).to_have_text('Mode at selection: Music', timeout=3000)
        p.get_by_role('tab',name='Lamp',exact=True).click()
        expect(p.locator('#tab-lamp')).to_have_attribute('aria-selected','true')
        p.get_by_role('tab',name='Clock').click()
        expect(modes).to_be_visible(timeout=6500)
        self.assertNotIn('currentMode',str(self.records()))
        self.assertEqual(self.probe_bodies,[{'ip':A,'timeoutMs':3000,'includeCurrentMode':True}])
        p.set_viewport_size({'width':320,'height':740})
        expect(modes).to_be_visible()
        self.assertFalse(p.evaluate('document.documentElement.scrollWidth > innerWidth'))
        p.get_by_role('tab',name='Settings',exact=True).click()
        self.reply={**cube(B),'currentMode':None}
        self.probe(B)
        expect(p.locator('#power-status')).to_have_text('Spin-R connected · mode check unavailable.')
        expect(modes).to_have_text('Mode not reported')
        expect(p.locator('#device-power')).to_be_enabled()

    def test_exact_unreported_reply_is_distinct_from_a_missing_mode(self):
        self.reply={**cube(A),'currentMode':None,'currentModeResult':'not-reported'}
        self.probe()
        expect(self.page.locator('#power-status')).to_have_text('Spin-R connected · mode not reported.')
        expect(self.page.locator('#selection-mode')).to_have_text('Cube replied; current mode not reported',timeout=3000)
        self.assertEqual(len(self.probe_bodies),1)

    def test_password_visibility_control_masks_on_focus_loss_and_teardown(self):
        # Only exercise the field helper in an isolated document. The old
        # last-character echo was replaced by explicit Show password.
        source=(ROOT/'app/public/setup-wizard.js').read_text(encoding='utf8')
        helper,=re.findall(r'^function passwordVisibility\([\s\S]*?^\}',source,re.M)
        browser=self.page.context.browser
        assert browser is not None
        p=browser.new_page(service_workers='block');self.addCleanup(p.close)
        p.set_content('<input id="field" type="password"><label><input type="checkbox">Show password</label>')
        p.evaluate("""() => {
            const controller=window.lifecycle=new AbortController();
            const field=document.querySelector('#field');
            ("""+helper+""")(field,document.querySelector('[type=checkbox]'),controller.signal);
        }""")
        field=p.locator('#field');toggle=p.get_by_role('checkbox',name='Show password')
        field.fill('fixture');field.evaluate('e=>e.setSelectionRange(1,4)')
        expect(field).to_have_attribute('type','password');expect(toggle).not_to_be_checked()
        expect(p.locator('.password-echo')).to_have_count(0)
        for hide in ["window.dispatchEvent(new Event('blur'))",'window.lifecycle.abort()']:
            toggle.check();expect(field).to_have_attribute('type','text')
            self.assertEqual(field.evaluate('e=>new Promise(done=>requestAnimationFrame(()=>done([e.selectionStart,e.selectionEnd])))'),[1,4])
            p.evaluate(hide);expect(toggle).not_to_be_checked();expect(field).to_have_attribute('type','password')
        self.assertNotIn('api/setup/start',self.posts)

    def test_selecting_c_then_b_keeps_inventory_order_and_targets_b_after_reload(self):
        p = self.page
        devices = {ip: {**cube(ip, '02:00:00:00:00:' + mac), 'name':name}
                   for ip, mac, name in [(A,'aa','Zulu'), (B,'bb','Alpha'), (C,'cc','Mesa')]}
        p.route('**/api/studio/modes', lambda r: r.fulfill(json={'presets':['digital']}))
        # Seed an existing, deliberately non-alphabetical inventory via the real API.
        for device in devices.values():
            self.assertTrue(p.request.post(self.base + '/api/saved-tittles', data={'migration':True, 'device':device}).ok)
        p.reload()
        menu = p.locator('#active-device')
        def assert_order():
            expect(self.rows.locator('.saved-device-meta')).to_have_text([re.compile(re.escape(ip)) for ip in devices])
            expect(menu.locator('option[value^="192."]')).to_have_text([f"{d['name']} · {ip}" for ip,d in devices.items()])
            self.assertEqual([d['ipAddress'] for d in self.records()], list(devices))
        assert_order()
        for ip in (C,B):
            self.reply = devices[ip]
            use = self.rows.filter(has_text=ip).locator('[aria-pressed]')
            with p.expect_response(lambda r: r.url.endswith('/api/saved-tittles') and r.request.method == 'POST'):
                if ip == C: use.click()
                else: menu.focus(); menu.select_option(ip)
            expect(use).to_have_attribute('aria-pressed','true')
            expect(menu).to_have_value(ip)
            assert_order()
            expect(use if ip == C else menu).to_be_focused()
        p.reload()
        expect(p.locator('#device-power')).to_be_enabled()
        expect(menu).to_have_value(B)
        assert_order()
        p.get_by_role('tab', name='Clock').click()
        self.assertEqual([b['ip'] for b in self.probe_bodies], [C,B,B])
        self.assertEqual(self.posts, ['api/probe','api/saved-tittles'] * 2 + ['api/probe'])
        starts = []
        def command(route):
            body = route.request.post_data_json
            starts.append((body['ip'], body['preset']))
            route.fulfill(json={'ok':True, 'modeAckVerified':True, 'preset':body['preset']})
        p.route('**/api/studio/modes/start', command)
        p.get_by_role('button', name='Digital', exact=True).click()
        expect(p.locator('#power-status')).to_contain_text('acknowledged')
        self.assertEqual(starts, [(B,'digital')])

    def test_two_browser_profiles_converge_on_settings_entry_and_tab_focus(self):
        p = self.page
        self.reply = {**cube(A), 'firmwareVersionLabel':'2.10'}
        other = p.context.browser.new_page(service_workers='block')
        self.addCleanup(other.close)
        other.route('**/*', self.route)
        other.goto(self.base + '/')
        expect(other.locator('#active-device option:checked')).to_have_text('Not connected')
        self.probe(); expect(self.rows).to_have_count(1)
        pref = p.evaluate('k=>localStorage[k]',CURRENT)
        other.get_by_role('tab', name='Settings',exact=True).click()
        field = other.locator('.saved-device-name')
        expect(field).to_have_value('Spin-R', timeout=1800)
        other.locator('.saved-device-row [aria-pressed]').click()
        expect(other.locator('#device-power')).to_be_enabled()
        field.fill('Other browser'); other.once('dialog', lambda d:d.accept()); field.press('Enter')
        expect(other.locator('.saved-device-row')).to_contain_text('Rename verified')
        p.evaluate("dispatchEvent(new Event('focus'))")
        expect(self.rows.locator('input')).to_have_value('Other browser', timeout=1800)
        expect(p.locator('#device-tools article').first.get_by_role('status')).to_contain_text('Selected: Other browser')
        expect(p.locator('#device-power')).to_be_enabled()
        other.once('dialog', lambda d:d.accept()); other.locator('.saved-device-remove').click()
        expect(other.locator('.saved-device-row')).to_have_count(0)
        p.get_by_role('tab',name='Lamp',exact=True).click()
        p.get_by_role('tab',name='Settings',exact=True).click()
        expect(self.rows).to_have_count(0, timeout=1800)
        expect(p.locator('#active-device option:checked')).to_have_text('Not connected')
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual(p.evaluate('k=>localStorage[k]',CURRENT),pref)
        self.assertEqual(self.posts, ['api/probe','api/saved-tittles']*2 + ['api/rename','api/saved-tittles'])

    def test_reused_address_does_not_inherit_verified_target_or_draft(self):
        p = self.page
        self.probe(); expect(self.rows).to_have_count(1)
        self.rows.locator('input').fill('Draft for previous device')
        self.assertTrue(p.request.post(self.base + '/api/saved-tittles', data={**cube(A,'02:00:00:00:00:bb'),'name':'Replacement'}).ok)
        p.evaluate("dispatchEvent(new Event('focus'))")
        expect(self.rows.locator('input')).to_have_value('Replacement',timeout=1800)
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual(self.posts,['api/probe','api/saved-tittles'])

    def test_focus_refresh_waits_for_edit_and_preserves_newer_draft(self):
        p = self.page
        self.reply = {**cube(A), 'firmwareVersionLabel':'2.10'}
        self.probe(); expect(self.rows).to_have_count(1)
        held, methods = [], []
        def intercept(route):
            methods.append(route.request.method)
            if route.request.method == 'POST': held.append(route)
            else: route.fallback()
        p.route('**/api/saved-tittles', intercept)
        field = self.rows.locator('input'); field.fill('Committed')
        p.once('dialog', lambda d:d.accept())
        with p.expect_request('**/api/saved-tittles'): field.press('Enter')
        p.evaluate("dispatchEvent(new Event('focus'))")
        field.fill('Next draft'); self.assertEqual(methods, ['POST'])
        with p.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method=='GET',timeout=2000): held[0].fallback()
        expect(field).to_have_value('Next draft')
        self.assertEqual(methods, ['POST','GET'])
        self.assertEqual(len(self.renames),1)
        self.assertEqual(self.records()[0]['name'],'Committed')

    def test_mutations_apply_all_server_rows_in_server_order(self):
        p = self.page
        url = self.base + '/api/saved-tittles'
        self.scan([cube(A), cube(B,'02:00:00:00:00:bb')], 'Found 2 devices.')
        self.reply = {**cube(A), 'firmwareVersionLabel':'2.10'}
        with p.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method=='POST'):
            self.probe()
        self.assertTrue(p.request.delete(url, data={'ipAddress':B}).ok)
        self.assertTrue(p.request.post(url, data=cube(C,'')).ok)
        name = self.rows.filter(has_text=A).locator('input')
        name.fill('Desk'); p.once('dialog', lambda d:d.accept()); name.press('Enter')
        expect(self.rows.filter(has_text=C)).to_have_count(1, timeout=1800)
        expect(self.rows.nth(0)).to_contain_text(A)
        expect(self.rows.nth(1)).to_contain_text(C)
        expect(self.rows.filter(has_text=B)).to_have_count(0)
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), self.records())
        self.assertTrue(p.request.post(url, data=cube(B,'02:00:00:00:00:bb')).ok)
        self.assertTrue(p.request.delete(url, data={'ipAddress':C}).ok)
        p.once('dialog',lambda d:d.accept())
        self.rows.filter(has_text=A).locator('.saved-device-remove').click()
        expect(self.rows).to_have_count(1)
        expect(self.rows.first).to_contain_text(B)
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), self.records())
        self.assertEqual([body['ip'] for body in self.probe_bodies], [A])

    def test_setup_saved_refresh_is_inventory_only_and_preserves_selection_and_edit(self):
        p = self.page
        self.reply = {**cube(A), 'currentMode':'Clock'}
        self.probe()
        menu = p.locator('#active-device')
        expect(menu).to_have_value(A)
        name = self.rows.locator('.saved-device-name')
        expect(name).to_have_count(1)
        name.fill('Unfinished edit')
        selected = p.evaluate('key => localStorage.getItem(key)', CURRENT)
        requests = []
        p.on('request', lambda r: requests.append((r.method, urlsplit(r.url).path)))
        self.assertTrue(p.request.post(self.base + '/api/saved-tittles', data=cube(B, '02:00:00:00:00:bb')).ok)
        p.evaluate("window.dispatchEvent(new CustomEvent('lumatess:setup-saved', {detail:{ip:'not-an-address'}}))")
        expect(self.rows).to_have_count(2, timeout=2500)
        expect(menu).to_have_value(A)
        expect(self.rows.filter(has_text=A).locator('input')).to_have_value('Unfinished edit')
        expect(p.locator('#selection-mode')).to_have_text('Mode at selection: Clock')
        self.assertEqual(p.evaluate('key => localStorage.getItem(key)', CURRENT), selected)
        self.assertEqual(requests, [('GET', '/api/saved-tittles')])

    def test_header_lists_only_server_inventory_without_contacting_devices(self):
        p = self.page
        expect(p.locator('#active-device option:checked')).to_have_text('Not connected')
        self.assertTrue(p.request.post(self.base + '/api/saved-tittles', data={**cube(C, ''), 'name':'Shelf'}).ok)
        self.assertTrue(p.request.post(self.base + '/api/saved-tittles', data={**cube(A), 'name':'Desk'}).ok)
        p.evaluate("d => localStorage.setItem('tittleSavedDevices',JSON.stringify(d))",
                   [{**cube(A), 'name':'Stale alias', 'customName':True}, cube(B, '')])
        p.goto(self.base + '/')  # Fresh mount on Lamp, without mounting the Settings route.
        menu = p.get_by_role('combobox', name='Device', exact=True)
        expect(menu.locator('option')).to_have_text(['Choose a device…', f'Shelf · {C}', f'Desk · {A}', 'Manage devices…'], timeout=2000)
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), self.records())
        expect(menu.locator('option:checked')).to_have_text('Choose a device…')
        for width in (320, 1280):
            p.set_viewport_size({'width':width,'height':840})
            menu.focus(); menu.press('Alt+ArrowDown'); menu.press('Escape')
            expect(p.locator('#panel-lamp')).to_be_visible()
            bounds = menu.bounding_box()
            self.assertGreater(bounds['width'], 0)
            power = p.locator('#device-power').bounding_box()
            if width<=680:
                self.assertLessEqual(bounds['y']+bounds['height'], power['y'])
            else:
                self.assertLessEqual(bounds['x']+bounds['width'], power['x'])
                self.assertEqual(bounds['y'], power['y'])
            self.assertFalse(p.evaluate('document.documentElement.scrollWidth > innerWidth'))
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual(self.posts, [])
        menu.select_option(label='Manage devices…')
        expect(p.locator('#device')).to_be_visible()
        self.assertEqual(self.posts, [])

    def test_startup_shows_sole_saved_before_reply_and_keeps_it_on_failure(self):
        p = self.page
        self.assertTrue(p.request.post(self.base+'/api/saved-tittles',data=cube(A)).ok)
        p.evaluate('k => localStorage.setItem(k,JSON.stringify({ip:"192.0.2.99"}))', CURRENT)
        held=[]
        p.route('**/api/probe',lambda r:held.append(r))
        p.goto(self.base+'/studio.html')
        expect(p.locator('#active-device')).to_have_value(A,timeout=1800)
        expect(p.locator('#power-status')).to_contain_text('Checking Spin-R')
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual([r.request.post_data_json for r in held],[{'ip':A,'timeoutMs':3000}])
        held[0].fulfill(json={'ok':False,'error':'Offline fixture'})
        expect(p.locator('#power-status')).to_contain_text('Could not connect')
        expect(p.locator('#active-device')).to_have_value(A)
        expect(p.locator('#device-power')).to_be_disabled()
        p.get_by_role('button',name='Details').click()
        expect(p.get_by_role('dialog',name='Device status')).to_contain_text('Use device in Settings')
        self.assertEqual(self.posts,[])
        self.assertEqual(json.loads(p.evaluate('k=>localStorage.getItem(k)',CURRENT))['ip'],'192.0.2.99')

    def test_remembered_startup_probe_cannot_replace_explicit_selection(self):
        p=self.page
        for row in [cube(B,'02:00:00:00:00:bb'),cube(A)]:
            self.assertTrue(p.request.post(self.base+'/api/saved-tittles',data=row).ok)
        p.evaluate('(v)=>localStorage.setItem(v[0],JSON.stringify({ip:v[1]}))',[CURRENT,B])
        held=[]
        p.route('**/api/probe',lambda r:held.append(r) if r.request.post_data_json['ip']==B else r.fallback())
        p.goto(self.base+'/studio.html'); menu=p.locator('#active-device')
        expect(menu.locator('option').first).to_have_attribute('value',B)
        expect(menu).to_have_value(B,timeout=1800);expect(p.locator('#device-power')).to_be_disabled()
        menu.select_option(A);expect(p.locator('#device-power')).to_be_enabled()
        with p.expect_response('**/api/probe'):
            held.pop().fulfill(json={'device':cube(B,'02:00:00:00:00:bb')})
        expect(menu).to_have_value(A);expect(p.locator('#device-power')).to_be_enabled()
        self.assertEqual(self.posts,['api/probe','api/saved-tittles'])
        self.assertEqual(json.loads(p.evaluate('k=>localStorage.getItem(k)',CURRENT))['ip'],A)

    def test_header_probe_race_and_failure_leave_only_verified_controls(self):
        p = self.page
        p.route('**/api/studio/modes', lambda r: r.fulfill(json={'presets':['digital'], 'policy':'bundled'}))
        p.reload()
        devices = {A:{**cube(A),'name':'Desk','currentMode':'Lamp'}, B:{**cube(B,'02:00:00:00:00:bb'),'name':'Shelf','currentMode':'Music'}}
        self.scan(list(devices.values()), 'Found 2 devices.')
        p.get_by_role('tab', name='Lamp', exact=True).click()
        p.get_by_role('tab', name='Clock').click()
        menu = p.get_by_role('combobox', name='Device', exact=True)
        power = p.locator('#device-power')
        held, addresses = [], []
        def probe(route):
            ip = route.request.post_data_json['ip']; addresses.append(ip)
            if ip == B: held.append(route)
            else: route.fulfill(json={'device':devices[ip]})
        p.route('**/api/probe', probe)
        menu.select_option(A); expect(power).to_be_enabled()
        with p.expect_request('**/api/probe'):
            menu.select_option(B)
        expect(power).to_be_disabled(timeout=1500)
        expect(p.locator('#header-brightness')).to_be_enabled()
        expect(p.locator('#panel-clock')).to_be_visible()
        menu.select_option(A); expect(power).to_be_enabled()
        with p.expect_response(lambda res: res.url.endswith('/api/saved-tittles') and res.request.method == 'POST'):
            held.pop().fulfill(json={'device':devices[B]})
        expect(menu).to_have_value(A)
        expect(p.locator('#selection-mode')).to_have_text('Mode at selection: Lamp')
        self.assertEqual(json.loads(p.evaluate('key => localStorage.getItem(key)', CURRENT))['ip'], A)
        with p.expect_request('**/api/probe'):
            menu.select_option(B)
        expect(power).to_be_disabled()
        expect(menu.locator('option:checked')).to_have_text(f'Shelf · {B}')
        before = p.evaluate('k => localStorage.getItem(k)', CURRENT)
        writes = list(self.posts)
        held.pop().fulfill(json={'device':devices[A]})  # A reply cannot verify B.
        expect(p.locator('header').get_by_role('status')).to_have_text('Could not connect to Shelf.')
        p.get_by_role('button', name='Details').click()
        notice = p.get_by_role('dialog', name='Device status')
        expect(notice).to_contain_text('different or missing device address'); expect(notice).to_contain_text(B)
        notice.get_by_role('button', name='Close').click()
        expect(menu.locator('option:checked')).to_have_text(f'Shelf · {B}'); expect(power).to_be_disabled()
        expect(p.locator('#control-face button')).to_have_count(1)
        for face in p.locator('#control-face button').all():expect(face).to_be_disabled()
        expect(p.locator('#selection-mode')).to_have_text('')
        expect(p.locator('#panel-clock')).to_be_visible()
        self.assertEqual(self.posts, writes)
        self.assertEqual(p.evaluate('k => localStorage.getItem(k)', CURRENT), before)
        menu.select_option('manage')
        expect(p.locator('#device-tools article').first.get_by_role('status')).to_have_text('')
        expect(p.get_by_label('IP ADDRESS')).to_have_value(B)
        p.get_by_role('button',name=f'Use device Shelf ({B})').click()
        expect(p.locator('#power-status')).to_have_text('Checking Shelf…')
        held.pop().fulfill(json={'device':devices[B]})
        expect(power).to_be_enabled(); expect(menu).to_have_value(B)
        self.assertEqual(json.loads(p.evaluate('k => localStorage.getItem(k)', CURRENT))['ip'], B)
        self.assertEqual(addresses, [A,B,A,B,B])

    def test_saved_address_selects_and_restores_by_probe_not_inventory_mac(self):
        p = self.page
        menu = p.get_by_role('combobox', name='Device', exact=True)
        self.scan([cube(A), cube(B, '02:00:00:00:00:bb')], 'Found 2 devices.')
        starts = []
        p.route('**/api/studio/modes', lambda r: r.fulfill(json={'presets':['digital','glow']}))
        def start(route):
            body = route.request.post_data_json
            starts.append(body)
            route.fulfill(json={'ok':True,'modeAckVerified':True,'preset':body['preset']})
        p.route('**/api/studio/modes/start', start)
        p.get_by_role('tab', name='Lamp', exact=True).click()
        for ip, reply in [(A, cube(A, '02:00:00:00:00:cc')),
                          (B, {'source':'device-status','ipAddress':B,'name':'Other cube'})]:
            self.reply = reply
            before = len(starts)
            menu.select_option(ip)
            expect(menu).to_have_value(ip, timeout=2000)
            for mode, label in [('Clock','Digital'), ('Music','Glow')]:
                p.get_by_role('tab', name=mode).click()
                self.assertEqual(len(starts), before)
                p.get_by_role('button', name=label, exact=True).click()
                expect(p.locator('#power-status')).to_contain_text('acknowledged')
                self.assertEqual((starts[-1]['ip'], starts[-1]['preset']), (ip,label.lower()))
                self.assertNotIn('selection', starts[-1]); self.assertNotIn('macAddress', starts[-1])
                before += 1
            self.assertEqual(len(starts), before)
        # A status-only probe must not promote B's cached MAC to the active device.
        self.assertFalse(json.loads(p.evaluate('k => localStorage.getItem(k)', CURRENT)).get('macAddress'))
        for choice in [dict(ip=A, name='Saved', macAddress='02:00:00:00:00:aa'), {'ip':A}]:
            self.reply = {'source':'device-status','ipAddress':A,'name':'Fresh'}
            p.evaluate('([k,d]) => localStorage.setItem(k,JSON.stringify(d))', [CURRENT,choice])
            p.reload()
            expect(menu).to_have_value(A, timeout=2000)
            expect(p.locator('#device-power')).to_be_enabled()
        self.assertEqual(len(starts), 4)

    def test_header_reflects_rename_and_removal_during_selection(self):
        p = self.page
        menu = p.get_by_role('combobox', name='Device', exact=True)
        self.scan([cube(A),cube(B,'02:00:00:00:00:bb')], 'Found 2 devices.')
        row = self.rows.filter(has_text=B)
        self.reply = {**cube(B,'02:00:00:00:00:bb'), 'firmwareVersionLabel':'2.10'}
        with p.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method=='POST'):
            menu.select_option(B)
        row.locator('input').fill('Shelf'); p.once('dialog', lambda d:d.accept()); row.locator('input').press('Enter')
        expect(menu.locator(f'option[value="{B}"]')).to_have_text(f'Shelf · {B}')
        self.reply = cube(A)
        menu.select_option(A); expect(menu).to_have_value(A)
        held = []
        p.route('**/api/probe', lambda route: held.append(route))
        menu.select_option(B)
        expect(p.locator('#device-power')).to_be_disabled()
        p.once('dialog',lambda dialog:dialog.accept())
        row.get_by_role('button', name=f'Remove saved device Shelf ({B})').click()
        expect(menu.locator(f'option[value="{B}"]')).to_have_count(0)
        with p.expect_response('**/api/probe'):
            held.pop().fulfill(json={'device':cube(B,'02:00:00:00:00:bb')})
        expect(menu.locator('option:checked')).to_have_text('Choose a device…',timeout=1500)
        expect(p.locator('#device')).to_be_visible()
        expect(p.locator('#device-power')).to_be_disabled()
        self.assertEqual([d['ipAddress'] for d in self.records()], [A])

    def test_removing_previous_preference_does_not_clear_offline_choice(self):
        p = self.page
        self.scan([cube(A), {**cube(B, '02:00:00:00:00:bb'), 'name':'Shelf'}], 'Found 2 devices.')
        menu = p.locator('#active-device')
        menu.select_option(A); expect(p.locator('#device-power')).to_be_enabled()
        self.probe_status = 502
        menu.select_option(B)
        expect(p.locator('#power-status')).to_have_text('Could not connect to Shelf.')
        p.once('dialog', lambda d:d.accept())
        self.rows.filter(has_text=A).locator('.saved-device-remove').click()
        expect(menu.locator(f'option[value="{A}"]')).to_have_count(0)
        expect(menu.locator('option:checked')).to_have_text(f'Shelf · {B}')
        expect(p.locator('#device-power')).to_be_disabled()
        expect(p.locator('#power-status')).to_have_text('Could not connect to Shelf.')
        self.assertIsNone(p.evaluate('k => localStorage.getItem(k)', CURRENT))
        self.assertEqual([body['ip'] for body in self.probe_bodies], [A,B])

    def test_settings_labels(self):
        tools = self.page.locator('#device-tools')
        expect(tools.get_by_role('heading')).to_have_text(['Connect', 'Discover', 'Saved devices'], timeout=2000)
        expect(tools.get_by_text('IP ADDRESS', exact=True)).to_be_visible()
        expect(tools.get_by_role('textbox', name='IP ADDRESS', exact=True)).to_be_visible()
        expect(tools.get_by_role('button', name='Discover', exact=True)).to_be_visible()

    def test_probe_persists_without_save_button(self):
        self.probe()
        expect(self.rows).to_have_count(1, timeout=2000)
        expect(self.page.locator('.saved-devices [role=status]')).to_have_text('',timeout=1000)
        self.assertNotIn('03 / SAVED', self.page.locator('.saved-devices h2').evaluate("e=>getComputedStyle(e,'::before').content"))
        for text in ['Enter an IPv4 address. A successful probe saves the device automatically.', 'Discovered devices are saved without changing your selection.']:
            expect(self.page.get_by_text(text,exact=True)).to_have_count(0)
        expect(self.page.get_by_role('button', name='Save selected device')).to_have_count(0)
        self.assertEqual([d['ipAddress'] for d in self.records()], [A])

    def scan(self, results, summary):
        self.discovered = results
        self.page.get_by_role('button', name='Discover').click()
        expect(self.page.locator("#power-status")).to_contain_text(summary,timeout=2000)

    def test_scan_and_probe_omit_storage_at_all_widths(self):
        a = dict(cube(A), firmwareVersionLabel='2.10', firmwareSource='device-status', storageUsedTenthsMiB=42)
        b = dict(cube(B, '02:00:00:00:00:bb'), firmwareVersionLabel='2.10', firmwareSource='device-status', storageUsedTenthsMiB=158)
        self.scan([a, b], 'Found 2 devices.')
        self.assertEqual(self.posts, ['api/scan', 'api/saved-tittles', 'api/saved-tittles'])
        expect(self.rows).to_have_count(2)
        self.assert_no_storage_ui()
        for width in (320, 390, 768, 1240):
            self.page.set_viewport_size({'width':width,'height':840})
            for row in self.rows.all():
                meta = row.locator('.saved-device-meta')
                expect(meta).to_contain_text('Firmware v.2.10')
                self.assertTrue(meta.evaluate('e => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth'))
                expect(row.locator('.saved-device-remove')).to_be_visible()
        self.reply = dict(a, source='device-status', storageUsedTenthsMiB=0)
        self.probe()
        expect(self.page.locator('#power-status')).to_contain_text('connected')
        self.assert_no_storage_ui()
        self.assertEqual(self.posts.count('api/probe'), 1)
        self.assertTrue(all('storageUsedTenthsMiB' not in body for body in self.saves))
        self.probe_status = 503
        self.page.reload()
        expect(self.page.locator('#power-status')).to_contain_text('Could not connect')
        self.assert_no_storage_ui()
        self.scan([dict(a, macAddress='02:00:00:00:00:cc', storageUsedTenthsMiB=None),
                   dict(b, firmwareVersionLabel='2.5')], 'Found 2 devices.')
        expect(self.rows.filter(has_text=B)).to_contain_text('Firmware v.2.5')
        self.assert_no_storage_ui()

    def test_weather_city_survives_verified_header_switches(self):
        p=self.page; devices={A:cube(A),B:cube(B,'02:00:00:00:00:bb')}
        city=[2153391,'Perth','','AU',-41.6,147.2,'Tasmania']
        other=[2063523,'Perth','','AU',-31.9,115.9,'Western Australia',False]
        p.route('**/api/studio/weather/cities?*',lambda r:r.fulfill(json={'rows':[other,city],'total':2}))
        p.route('**/api/studio/weather/current?*',lambda r:r.fulfill(json={'city_id':int(r.request.url.split('id=')[1]),'temp':112,'humidity':40,'weather_description':'clear','updated_at':1796539706,'weather_icon':1}))
        self.scan(list(devices.values()),'Found 2 devices.'); p.get_by_role('tab',name='Weather',exact=True).click()
        menu=p.locator('#active-device'); apply=p.get_by_role('button',name='Use Weather mode')
        location=p.locator('#weather-location'); regions={A:'Tasmania', B:'Western Australia'}
        for i,ip in enumerate([A,B,A,B]):
            if i==2:p.get_by_role('tab',name='Lamp',exact=True).click()
            self.reply={**devices[ip],'modeSelection':'fixture-'+ip,'currentMode':'Clock'}
            with p.expect_response('**/api/probe'):menu.select_option(ip)
            expect(menu).to_have_value(ip);expect(p.locator('#device-power')).to_be_enabled()
            if i==2:p.get_by_role('tab',name='Weather',exact=True).click()
            if i<2:
                expect(location).to_have_text('No city selected');expect(apply).to_be_disabled()
                p.get_by_label('Find a city').fill('perth');p.get_by_role('button',name=f'Perth {regions[ip]}, Australia').click()
            expect(location).to_have_text(f'Perth, {regions[ip]}, AU');expect(apply).to_be_enabled()
        self.assertEqual([b['ip'] for b in self.probe_bodies],[A,B,A,B]);p.reload()
        p.get_by_role('tab',name='Weather',exact=True).click();expect(location).to_have_text('Perth, Western Australia, AU')
        self.assertFalse(set(self.posts)-{'api/scan','api/probe','api/saved-tittles'})

    def test_scan_saves_verified_results_without_selecting_or_probing(self):
        replies = [cube(A), cube(B, '02:00:00:00:00:bb'), cube(A),
                   dict(ipAddress=C, source='manual-probe'), dict(ipAddress='192.0.2.14')]
        # The discovery parser returns IP + MAC without a source discriminator.
        del replies[1]['source']
        self.scan(replies, 'Found 2 devices.')
        expect(self.rows).to_have_count(2)
        self.assertEqual({d['ipAddress'] for d in self.records()}, {A, B})
        self.assertNotIn('api/probe', self.posts)
        self.assertIsNone(self.page.evaluate('key => localStorage.getItem(key)', CURRENT))
        self.scan(replies, 'Found 2 devices.')
        self.scan([], 'No replies.')
        expect(self.rows).to_have_count(2)
        self.page.evaluate('localStorage.clear()')
        self.page.reload()
        expect(self.rows).to_have_count(2)
        self.assertEqual({d['ipAddress'] for d in self.records()}, {A, B})

    def test_only_status_or_identity_probe_is_saved(self):
        self.page.route('**/api/probe', lambda r: r.fulfill(json={'ok':'false','device':cube(A)}))
        self.probe()
        expect(self.page.locator('#header-status')).to_have_attribute('data-state', 'error', timeout=1500)
        self.page.unroute('**/api/probe')
        for reply in [dict(ipAddress=A, source='manual-probe'), dict(ipAddress=A),
                      {**cube(A), 'port':1234}, cube(B)]:
            self.reply = reply
            self.probe()
            expect(self.page.locator('#device-tools article').first.get_by_role('status')).to_contain_text('No device selected.', timeout=2000)
            self.assertEqual(self.records(), [])
        self.probe_status = 502
        self.probe()
        expect(self.page.locator('#device-tools article').first.get_by_role('status')).to_contain_text('Offline')
        self.assertNotIn('api/saved-tittles', self.posts)

    def test_renamed_cube_moves_without_changing_selected_address(self):
        self.reply = {**cube(A, '02:00:00:00:00:AA'), 'firmwareVersionLabel':'2.10'}
        self.probe()
        field = self.rows.locator('input')
        expect(field).to_have_value('Spin-R')
        field.fill('Shelf')
        self.assertEqual(self.renames, [])
        self.page.once('dialog', lambda d:d.accept())
        field.press('Enter')
        expect(self.rows).to_contain_text('Rename verified', timeout=1800)
        self.assertEqual(self.renames,[dict(ip=A,expectedMac='02:00:00:00:00:aa',name='Shelf')])
        self.assertEqual(self.saves[-1], dict(ipAddress=A,macAddress='02:00:00:00:00:aa',name='Shelf',firmwareVersionLabel='2.10'))
        self.assertEqual(self.posts,['api/probe','api/saved-tittles','api/rename','api/saved-tittles'])
        self.assertEqual(json.loads(self.page.evaluate('key=>localStorage[key]', CURRENT))['name'], 'Shelf')
        self.reply['name'] = 'Shelf'
        with self.page.expect_response(lambda res: res.url.endswith('/api/saved-tittles') and res.request.method == 'POST'):
            self.probe()
        expect(self.page.locator('.saved-devices [role=status]')).to_have_text('')
        self.assertEqual([d['name'] for d in self.records()], ['Shelf'])
        selected = self.page.evaluate('key => localStorage.getItem(key)', CURRENT)
        self.scan([{**cube(B, '02:00:00:00:00:AA'), 'name':'Shelf'}], 'Found 1 device.')
        self.assertEqual([(d['ipAddress'],d['name']) for d in self.records()], [(B,'Shelf')])
        expect(field).to_have_count(1)
        expect(field).to_have_value('Shelf')
        expect(self.rows).to_contain_text(B)
        self.assertEqual(self.page.evaluate('key => localStorage.getItem(key)', CURRENT), selected)
        self.assertEqual(self.posts.count('api/probe'), 2)
        expect(self.page.locator('#device-tools article').first.get_by_role('status')).to_contain_text('not connected', timeout=1500)
        self.page.get_by_role('navigation').get_by_text('Lamp', exact=True).click()
        expect(self.page.locator('#device-power')).to_be_disabled(timeout=2000)
        self.page.get_by_role('navigation').get_by_text('Settings', exact=True).click()
        self.page.evaluate('key => localStorage.removeItem(key)', CURRENT)
        self.page.reload()
        expect(self.rows.locator('input')).to_have_value('Shelf')
        expect(self.rows).to_contain_text(B)

    def test_failed_inventory_edits_leave_only_labeled_cached_rows(self):
        p = self.page
        self.reply = {**cube(A), 'firmwareVersionLabel':'2.10'}
        self.probe(); expect(self.rows).to_have_count(1)
        initial = self.records()
        for method in ('POST','DELETE'):
            p.route('**/api/saved-tittles',lambda r: r.fulfill(status=503,json={'error':'Store refused'}) if r.request.method==method else r.fallback())
            if method == 'POST':
                p.once('dialog',lambda d:d.accept())
                self.rows.locator('input').fill('New name'); self.rows.locator('input').press('Enter')
                expect(self.rows).to_contain_text('Rename verified: New name.')
                expect(self.rows).to_contain_text('Store refused')
            else:
                p.once('dialog',lambda d:d.accept()); self.rows.locator('.saved-device-remove').click()
            expect(p.locator('.saved-devices [role=status]')).to_contain_text('read-only', timeout=1500)
            expect(p.locator('#device-power')).to_be_disabled()
            expect(self.rows.locator('input')).to_be_disabled()
            self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'),initial)
            p.unroute('**/api/saved-tittles')
            p.evaluate("dispatchEvent(new Event('focus'))")
            expect(self.rows.locator('input')).to_be_enabled()
            expect(p.locator('#power-status')).not_to_contain_text('Store refused')
        self.assertEqual(self.records(),initial)
        self.assertEqual(self.posts,['api/probe','api/saved-tittles','api/rename'])

    def test_server_save_failure_is_reported(self):
        self.page.route('**/api/saved-tittles', lambda route: route.fulfill(status=503, json={'error':'Store unavailable'}))
        self.probe()
        expect(self.page.locator('#power-status')).to_contain_text('Store unavailable')
        self.assertEqual(self.records(), [])
        expect(self.rows).to_have_count(0)
        expect(self.page.locator('.saved-devices [role=status]')).to_contain_text('read-only')
        self.assertEqual(self.page.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), [])

    def test_offline_cache_is_labeled_read_only_without_probes_or_reimport(self):
        p = self.page
        p.evaluate("([k,d])=>{localStorage.tittleSavedDevices=JSON.stringify([d]);localStorage[k]=JSON.stringify({ip:d.ipAddress})}", [CURRENT,cube(A)])
        p.route('**/api/saved-tittles', lambda r:r.fulfill(status=503,json={'error':'Inventory unavailable'}))
        p.reload()
        status = p.locator('.saved-devices [role=status]')
        expect(status).to_contain_text('Cached',timeout=1800)
        expect(status).to_contain_text('read-only')
        expect(self.rows.locator('input')).to_be_disabled()
        expect(self.rows.locator('.saved-device-remove')).to_be_disabled()
        expect(self.rows.get_by_role('button',name='Use device',exact=False)).to_be_disabled()
        expect(p.get_by_role('button',name='Probe and select')).to_be_disabled()
        expect(p.get_by_role('button',name='Discover',exact=True)).to_be_disabled()
        p.get_by_role('tab',name='Lamp',exact=True).click()
        expect(p.locator('#active-device option:checked')).to_contain_text('Cached')
        expect(p.locator('#device-power')).to_be_disabled()
        p.unroute('**/api/saved-tittles')
        p.evaluate("dispatchEvent(new CustomEvent('lumatess:setup-saved'))")
        expect(p.locator('#active-device option:checked')).to_have_text('Not connected')
        self.assertEqual(json.loads(p.evaluate('k=>localStorage[k]',CURRENT)),{'ip':A})
        self.assertEqual(self.posts, [])
        self.assertEqual(self.records(), [])

    def test_late_probe_and_readd_keep_storage_out_of_settings(self):
        held = []
        self.page.route('**/api/probe', lambda route: held.append(route), times=1)
        with self.page.expect_request('**/api/probe'):
            self.probe(A)
        self.reply = dict(cube(A), source='device-status', firmwareVersionLabel='2.10', storageUsedTenthsMiB=128)
        self.probe(A)
        expect(self.rows).to_have_count(1)
        self.assert_no_storage_ui()
        with self.page.expect_response(lambda r: r.url.endswith('/api/saved-tittles') and r.request.method=='POST'):
            held[0].fulfill(json={'ok':True,'device':dict(self.reply, storageUsedTenthsMiB=11)})
        self.assert_no_storage_ui()
        self.reply = dict(self.reply, macAddress='', storageUsedTenthsMiB=9)
        with self.page.expect_response(lambda r:r.url.endswith('api/probe')):
            self.probe(A)
        self.assert_no_storage_ui()
        self.page.once('dialog',lambda dialog: dialog.accept())
        self.rows.locator('.saved-device-remove').click()
        expect(self.rows).to_have_count(0)
        self.reply = dict(cube(A), firmwareVersionLabel='2.10')
        self.probe(A)
        expect(self.rows).to_have_count(1)
        self.assert_no_storage_ui()

    def test_late_valid_probe_is_saved_but_cannot_replace_selection(self):
        held = []
        self.page.route('**/api/probe', lambda route: held.append(route) if route.request.post_data_json['ip'] == A else route.fallback())
        with self.page.expect_request('**/api/probe'):
            self.probe(A)
        self.reply = cube(B, '02:00:00:00:00:bb')
        self.probe(B)
        expect(self.rows).to_have_count(1)
        held[0].fulfill(json={'ok':True,'device':cube(A)})
        expect(self.rows).to_have_count(2, timeout=2000)
        self.assertEqual(json.loads(self.page.evaluate('key => localStorage.getItem(key)', CURRENT))['ip'], B)
        self.assertEqual({d['ipAddress'] for d in self.records()}, {A,B})

    def test_restore_from_control_drops_browser_only_rows(self):
        self.probe(A)
        expect(self.rows).to_have_count(1)
        self.page.evaluate("d => localStorage.setItem('tittleSavedDevices', JSON.stringify([...JSON.parse(localStorage.tittleSavedDevices),d]))", cube(C,'02:00:00:00:00:cc'))
        self.page.get_by_role('navigation').get_by_text('Lamp', exact=True).click()
        with self.page.expect_response('**/api/probe'):
            self.page.reload()
        self.page.get_by_role('navigation').get_by_text('Settings', exact=True).click()
        expect(self.rows).to_have_count(1, timeout=2000)
        self.assertEqual(self.page.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), self.records())
        self.assertEqual([d['ipAddress'] for d in self.records()], [A])

    def test_empty_server_clears_stale_cache_without_clearing_preference_or_probing(self):
        p = self.page
        p.evaluate("([k,d])=>{localStorage.tittleSavedDevices=JSON.stringify([d]);localStorage[k]=JSON.stringify({ip:d.ipAddress})}", [CURRENT,cube(A)])
        p.reload()
        expect(p.locator('.saved-devices [role=status]')).to_have_text('No saved devices yet.',timeout=2000)
        expect(self.rows).to_have_count(0)
        expect(p.locator('#active-device option:checked')).to_have_text('Not connected')
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), [])
        self.assertEqual(json.loads(p.evaluate('k=>localStorage[k]',CURRENT)), {'ip':A})
        self.assertEqual(self.posts, [])

    def test_status_only_probe_does_not_move_a_cached_mac_back_to_its_old_address(self):
        self.probe()
        expect(self.rows).to_have_count(1)
        # A different browser observed the move while this tab retained its old list.
        response = self.page.request.post(self.base + '/api/saved-tittles', data=cube(B))
        self.assertTrue(response.ok)
        self.reply = dict(ipAddress=A, name='Other', source='device-status', macAddress='')
        with self.page.expect_response(lambda res: res.url.endswith('/api/saved-tittles') and res.request.method == 'POST'):
            self.probe()
        self.assertEqual({(d['ipAddress'],d['macAddress']) for d in self.records()},
                         {(A,''), (B,cube(B)['macAddress'])})
        expect(self.rows).to_have_count(2, timeout=2000)
