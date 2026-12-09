"""Mounted Studio + real isolated saved store. All device traffic is intercepted."""
import json
import os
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


class DeviceAutosave(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        env = {k: v for k, v in os.environ.items() if k.upper() in {'PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR'}}
        env.update(TITTLE_DATA_DIR=directory.name, PORT='0', LUMATESS_HOST='127.0.0.1')
        server = subprocess.Popen(['node', 'app/src/server.js'], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True)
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
        if path == 'api/saved-tittles' or (req.url.startswith(self.base + '/') and req.method == 'GET' and not path.startswith('api/')) or (req.method == 'GET' and path in ('api/setup/capabilities','api/studio/scenes','api/studio/modes')):
            return route.continue_()
        self.unexpected.append((req.method, path))
        route.abort()

    def tearDown(self):
        self.assertEqual(self.unexpected, [])
        self.assertEqual(self.errors, [])

    def probe(self, ip=A):
        self.page.get_by_label('IP ADDRESS').fill(ip)
        self.page.get_by_role('button', name='Probe and select').click()

    def test_reports_mode_at_selection_in_header_not_tab_or_saved_inventory(self):
        p=self.page
        modes=p.locator('#header-status #selection-mode')
        self.reply={**cube(A),'currentMode':'Music'}
        self.probe()
        expect(modes).to_have_text('Mode at selection: Music', timeout=3000)
        p.get_by_role('tab',name='Lamp',exact=True).click()
        expect(p.locator('#tab-lamp')).to_have_attribute('aria-selected','true')
        p.get_by_role('tab',name='Clock').click()
        expect(modes).to_be_visible(timeout=3500)
        self.assertNotIn('currentMode',str(self.records()))
        self.assertEqual(self.probe_bodies,[{'ip':A,'timeoutMs':3000,'includeCurrentMode':True}])
        p.set_viewport_size({'width':320,'height':740})
        expect(modes).to_be_visible()
        self.assertFalse(p.evaluate('document.documentElement.scrollWidth > innerWidth'))
        p.get_by_role('tab',name='Settings',exact=True).click()
        self.reply={**cube(B),'currentMode':None}
        self.probe(B)
        expect(modes).to_have_text('Mode not reported')
        expect(p.locator('#device-power')).to_be_enabled()

    def test_password_echo_only_latest_typed_character_never_unmasks_field(self):
        p=self.page
        p.route('**/api/setup/capabilities', lambda r:r.fulfill(json={'enabled':True,'methods':['ap','smart']}))
        p.route('**/api/setup/ap-check', lambda r:r.fulfill(json={'ready':True}))
        p.route('**/api/setup/smart-networks', lambda r:r.fulfill(json={'networks':[{'choice':'demo','interface':'Fixture','localIp':'192.0.2.9'}]}))
        p.reload(); dialog=p.get_by_role('dialog'); peek=p.locator('.password-echo'); field=dialog.get_by_label('Wi-Fi password')
        for method in ['AP setup (requires wifi)','Smart setup (experimental)']:
            p.get_by_role('button',name='Set up a Tittle').click()
            dialog.get_by_role('button',name=method,exact=True).click()
            dialog.get_by_role('button',name='Continue').click()
            if method.startswith('Smart'): dialog.get_by_role('button',name='Continue').click()
            field.focus(); field.press_sequentially('abc')
            expect(field).to_have_attribute('type','password')
            expect(peek).to_have_text('c',timeout=450);expect(peek).to_be_visible()
            expect(peek).to_have_attribute('aria-hidden','true');expect(field).to_have_value('abc')
            expect(peek).to_have_count(0,timeout=1600)
            field.press('ArrowLeft');field.press_sequentially('K');expect(peek).to_have_text('K')
            field.press('Backspace');expect(peek).to_have_count(0)
            field.evaluate("e=>e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:'fixture paste'}))")
            expect(peek).to_have_count(0);field.press_sequentially('x');field.blur();expect(peek).to_have_count(0)
            field.focus();field.press_sequentially('y');p.keyboard.press('Escape');expect(peek).to_have_count(0)
        self.assertNotIn('api/setup/start', self.posts)

    def records(self):
        return self.page.request.get(self.base + '/api/saved-tittles').json()['tittles']

    def test_two_browser_profiles_converge_on_settings_entry_and_tab_focus(self):
        p = self.page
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
        field.fill('Other browser'); field.press('Enter')
        expect(other.locator('#power-status')).to_contain_text('Saved name')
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
        self.assertEqual(self.posts, ['api/probe','api/saved-tittles'])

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
        self.probe(); expect(self.rows).to_have_count(1)
        held, methods = [], []
        def intercept(route):
            methods.append(route.request.method)
            if route.request.method == 'PATCH': held.append(route)
            else: route.fallback()
        p.route('**/api/saved-tittles', intercept)
        field = self.rows.locator('input'); field.fill('Committed')
        with p.expect_request('**/api/saved-tittles'): field.press('Enter')
        p.evaluate("dispatchEvent(new Event('focus'))")
        field.fill('Next draft'); self.assertEqual(methods, ['PATCH'])
        with p.expect_response(lambda r:r.url.endswith('/api/saved-tittles') and r.request.method=='GET',timeout=2000): held[0].fallback()
        expect(field).to_have_value('Next draft')
        self.assertEqual(methods, ['PATCH','GET'])
        self.assertEqual(self.records()[0]['name'],'Committed')

    def test_mutations_apply_all_server_rows_in_server_order(self):
        p = self.page
        url = self.base + '/api/saved-tittles'
        self.scan([cube(A), cube(B,'02:00:00:00:00:bb')], 'Found 2 devices.')
        self.assertTrue(p.request.delete(url, data={'ipAddress':B}).ok)
        self.assertTrue(p.request.post(url, data=cube(C,'')).ok)
        name = self.rows.filter(has_text=A).locator('input')
        name.fill('Desk'); name.press('Enter')
        expect(self.rows.filter(has_text=C)).to_have_count(1, timeout=1800)
        expect(self.rows.nth(0)).to_contain_text(C)
        expect(self.rows.filter(has_text=B)).to_have_count(0)
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), self.records())
        self.assertTrue(p.request.post(url, data=cube(B,'02:00:00:00:00:bb')).ok)
        self.assertTrue(p.request.delete(url, data={'ipAddress':C}).ok)
        p.once('dialog',lambda d:d.accept())
        self.rows.filter(has_text=A).locator('.saved-device-remove').click()
        expect(self.rows).to_have_count(1)
        expect(self.rows.first).to_contain_text(B)
        self.assertEqual(p.evaluate('JSON.parse(localStorage.tittleSavedDevices)'), self.records())
        self.assertEqual(self.probe_bodies, [])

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
        expect(menu.locator('option')).to_have_text(['Choose a device…', f'Desk · {A}', f'Shelf · {C}', 'Manage devices…'], timeout=2000)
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
        expect(menu.locator('option').first).to_have_attribute('value',A)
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
        row.locator('input').fill('Shelf'); row.locator('input').press('Enter')
        expect(menu.locator(f'option[value="{B}"]')).to_have_text(f'Shelf · {B}')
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
        self.probe()
        field = self.rows.locator('input')
        expect(field).to_have_value('Spin-R')
        field.fill('Shelf')
        field.press('Enter')
        expect(self.page.get_by_text('Saved name for', exact=False)).to_be_visible()
        with self.page.expect_response(lambda res: res.url.endswith('/api/saved-tittles') and res.request.method == 'POST'):
            self.probe()
        expect(self.page.locator('.saved-devices [role=status]')).to_have_text('')
        self.assertEqual([d['name'] for d in self.records()], ['Shelf'])
        selected = self.page.evaluate('key => localStorage.getItem(key)', CURRENT)
        self.scan([cube(B, '02:00:00:00:00:AA')], 'Found 1 device.')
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
        self.probe(); expect(self.rows).to_have_count(1)
        initial = self.records()
        for method in ('PATCH','DELETE'):
            p.route('**/api/saved-tittles',lambda r: r.fulfill(status=503,json={'error':'Store refused'}) if r.request.method==method else r.fallback())
            if method == 'PATCH':
                self.rows.locator('input').fill('New name'); self.rows.locator('input').press('Enter')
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
        self.assertEqual(self.posts,['api/probe','api/saved-tittles'])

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
