"""Offline UI regression. Requires Python Playwright + Chromium (or Windows Edge).
Run: python tools/setup-wizard-ui-test.py
"""
import os
import re
import json
import subprocess
from pathlib import Path
import unittest
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
AP = 'AP setup (requires wifi)'
SMART = 'Smart setup (experimental)'


class Wizard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start()
        edge = Path('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
        exe = os.environ.get('CHROMIUM_PATH') or (str(edge) if edge.is_file() else None)
        cls.browser = cls.pw.chromium.launch(executable_path=exe, args=['--disable-background-networking'])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.ctx = self.browser.new_context(has_touch=self._testMethodName=='test_dismiss_logs', service_workers='block')
        self.addCleanup(self.ctx.close)
        self.p = self.ctx.new_page()
        self.p.set_default_timeout(2000)
        self.calls, self.unexpected, self.errors = [], [], []
        self.p.on('pageerror', lambda e: self.errors.append(str(e)))
        self.responses: dict = {'setup/capabilities': {'enabled': True}}
        self.ctx.route('**/*', self.route)

    def route(self, route):
        req = route.request
        url = urlsplit(req.url)
        if url.hostname == 'studio.invalid' and url.path in ('/base/mode-log-fields.js','/base/studio-completion.js'):
            return route.fulfill(content_type='text/javascript',path=ROOT/'app/public'/Path(url.path).name)
        if url.hostname == 'studio.invalid' and url.path == '/base/studio.html':
            return route.fulfill(content_type='text/html', body='<!doctype html><html><head><title>Studio</title></head><body><section id="device" class="collection"><h1>Device</h1><div id="device-tools"></div></section></body></html>')
        if url.hostname == 'studio.invalid' and url.path.startswith('/base/api/'):
            key = url.path.removeprefix('/base/api/')
            self.calls.append((key, req.method, req.post_data_json, parse_qs(url.query)))
            if key in self.responses:
                result = self.responses[key]
                if callable(result):  # Hold a fixture response until the test releases it.
                    return result(route)
                return route.fulfill(json=result, status=503 if result is None else 200)
        self.unexpected.append(req.method + ' ' + url.path)
        route.abort()

    def open(self):
        self.p.goto('http://studio.invalid/base/studio.html')
        self.p.evaluate("localStorage.setItem('lumatess.studio.current-device.v1', 'original')")
        script = ROOT / 'app/public/setup-wizard.js'
        if script.exists():
            self.p.add_script_tag(content=script.read_text(encoding='utf8'), type='module')
        self.p.wait_for_timeout(80)

    def button(self, name):
        return self.p.get_by_role('button', name=name, exact=True)

    def tearDown(self):
        self.assertEqual(self.unexpected, [])
        self.assertEqual(self.errors, [])
        self.assertEqual(self.p.evaluate('Object.entries(localStorage)'), [['lumatess.studio.current-device.v1', 'original']])
        self.assertEqual(self.p.evaluate('sessionStorage.length'), 0)

    def test_dismiss_logs(self):
        from log_dialog_checks import check_log_dismissal
        self.responses['setup/capabilities']['networkLog'] = True
        self.responses['setup/network-log'] = dict(startup=[], events=[], discarded=0)
        self.open()
        check_log_dismissal(self.p)
        self.assertEqual([c[0] for c in self.calls], ['setup/capabilities'] + ['setup/network-log'] * 4)

    def test_review_and_copy_local_ap_log_without_device_access(self):
        self.ctx.new_cdp_session(self.p).send('Emulation.setTimezoneOverride', {'timezoneId':'America/Los_Angeles'})
        self.responses['setup/capabilities']['networkLog'] = True
        self.responses['setup/network-log'] = dict(app='Lumatess', version='fixture', build=1, platform='win32', firmware=None, capacity=10000, discarded=0, startup=[dict(time='2026-01-01T00:00:00.000Z',operation='Interface',interface='Ethernet',address='192.0.2.3',family='IPv4',internal=False)], events=[dict(time='2026-01-01T00:00:00.000Z', direction='local', operation='AP setup', step='finish', peer='192.168.1.1', ssid='Tittle-AP', outcome='socket-error', code='ECONNREFUSED'), dict(time='2026-01-01T00:00:01.000Z',direction='local',operation='Discover',step='Network interface',outcome='User selected',interface='Wi-Fi',address='192.0.2.7')])
        self.open()
        # Exercise Chromium's trusted copy command under desktop's denied Clipboard API.
        # Intercept only the final system write in CI; never overwrite the operator's clipboard.
        self.p.evaluate("""() => {
          Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw new Error('permission denied')}}});
          document.addEventListener('copy',e=>{
            const field=document.activeElement;
            if(e.isTrusted && field instanceof HTMLTextAreaElement)window.copied=field.value.slice(field.selectionStart,field.selectionEnd);
            e.preventDefault();
          });
        }""")
        self.button('Logs').click(timeout=1500)
        field=self.p.get_by_role('textbox',name='Log entries');expect(field).to_have_value(re.compile('ECONNREFUSED'))
        expect(field).to_have_value(re.compile(r'^16:00:00\.000 \| Interface'));self.assertGreater(field.bounding_box()['height'],300)
        self.assertGreater(self.p.get_by_role('dialog',name='Logs').bounding_box()['width'],850)
        expect(field).to_have_value(re.compile('Ethernet.*192.0.2.3'));self.button('Copy log').click();expect(self.button('Copied')).to_be_visible(timeout=1500);self.assertEqual(self.p.evaluate('window.copied'),field.input_value())
        self.assertIn('Discover | Network interface | User selected | Wi-Fi | 192.0.2.7',field.input_value())
        self.assertTrue(all(re.match(r'^\d{2}:\d{2}:\d{2}\.\d{3} \|',line) for line in field.input_value().splitlines()))
        expect(self.p.get_by_text(re.compile(r'^(Startup and|This session only)'))).to_have_count(0)
        self.assertEqual([c[0] for c in self.calls],['setup/capabilities','setup/network-log'])

    def test_decoded_music_without_hex(self):
        self.responses['setup/capabilities']['networkLog']=True
        self.responses['setup/network-log']=dict(startup=[],events=[dict(time='2026-01-01T00:00:00Z',direction='local',operation='Probe',step='current mode',outcome='Current mode: Music',modeFields=dict(presetId=2251,presetVersion=5,brightness=32,micSensitivity=63,frameCount=0,frameInterval=0))])
        self.open();self.button('Logs').click();field=self.p.get_by_label('Log entries')
        expect(field).to_have_value(re.compile(re.escape('Preset ID: 2251 | Preset version: 5 | Brightness: 32 | Mic sensitivity: 63 | Frame count: 0 | Frame interval (raw): 0')));self.assertNotIn('Reply:',field.input_value())

    def test_release_reply_policy_local_summer_time_and_hex(self):
        self.ctx.new_cdp_session(self.p).send('Emulation.setTimezoneOverride', {'timezoneId':'America/Los_Angeles'})
        self.responses['setup/capabilities']['networkLog']=True
        data=dict(app='Lumatess',version='1.0.0-rc.1',capacity=10000,discarded=0,startup=[],replyDiagnostics=True,
                  events=[dict(time='2026-07-01T00:00:00.045Z',direction='local',operation='Probe',step='current mode',outcome='Current mode: Clock',replyHex='70053000000000001300042000ffffffffff0d0a')])
        self.responses['setup/network-log']=data
        self.open();self.button('Logs').click()
        expect(self.p.get_by_role('dialog',name='Logs').get_by_role('checkbox')).to_have_count(0)
        field=self.p.get_by_label('Log entries');expect(field).to_have_value(re.compile(r'^17:00:00\.045 \| LOCAL.*Current mode: Clock.*70 05 30'))
        self.button('Close').click();data['version']='1.0.0';self.button('Logs').click()
        expect(field).to_have_value(re.compile('Current mode: Clock'));self.assertNotIn('Reply:',field.input_value())
        self.assertFalse(any(call[0]=='setup/reply-diagnostics' for call in self.calls))

    def test_smart_picker_logs_only_rendered_options_and_explicit_choice(self):
        self.responses['setup/capabilities']['networkLog']=True
        self.responses['setup/smart-networks']={'networks':[self.association(),dict(self.association(),choice='other',localIp='10.0.0.9')],'pickerLog':7}
        self.responses['setup/picker-log']={'ok':True}
        self.pick(SMART)
        events=lambda:[c[2] for c in self.calls if c[0]=='setup/picker-log']
        self.assertEqual(events(),[])  # prefetch is not a rendered picker
        self.button('Continue').click()
        self.p.get_by_label('Connected Wi-Fi adapter').select_option('other');self.button('Continue').click()
        expect(self.p.get_by_label('Access point radio BSSID')).to_be_visible()
        self.assertEqual(events(),[dict(picker=7,event=e,index=i) for e,i in [('displayed',-1),('selected',1),('confirmed',1)]])

    def test_launch_and_escape_without_device_access(self):
        self.open()
        launch = self.button('Set up a new Tittle')
        expect(self.p.locator('#device').get_by_role('button', name='Set up a new Tittle')).to_be_visible(timeout=1000)
        launch.click()
        expect(self.p.get_by_role('dialog').get_by_role('heading')).to_have_text('Set up a new Tittle')
        expect(self.button(AP)).to_be_visible()
        expect(self.button(SMART)).to_be_visible()
        self.p.keyboard.press('Escape')
        expect(launch).to_be_focused()
        self.assertEqual(self.calls, [('setup/capabilities', 'GET', None, {})])

    def pick(self, method):
        self.open()
        self.button('Set up a new Tittle').click()
        self.button(method).click()

    def test_mac_redacted_bssid_stays_editable_with_local_manual_source(self):
        self.responses['setup/capabilities']={'enabled':True,'methods':['ap','smart'],'host':'mac'}
        self.responses['setup/smart-networks']={'networks':[dict(self.association(bssid=''), bssidReason='authorized-no-bssid')]}
        self.pick(SMART);self.button('Continue').click();self.button('Continue').click()
        radio=self.p.get_by_label('Access point radio BSSID',exact=True)
        expect(radio).to_have_value('');expect(radio).to_be_editable()
        expect(self.p.get_by_role('dialog')).to_contain_text('Option-click')
        expect(self.p.locator('#setup-bssid-hint')).to_contain_text('already authorized')
        expect(self.p.locator('#setup-bssid-hint')).not_to_contain_text('Allow Wi-Fi Autofill')
        radio.fill('02:00:00:00:00:19');self.button('Cancel').click()
        self.assertTrue(all(c[1]=='GET' for c in self.calls))

    def test_mac_smart_choice_requests_autofill_without_blocking_manual_entry(self):
        pending = []
        self.mac_fixture([self.undecided()])
        self.responses['setup/mac-wifi-autofill'] = pending.append
        self.open(); self.button('Set up a new Tittle').click()
        self.button(SMART).evaluate('(b) => b.click()')
        expect(self.button(SMART)).to_be_visible(timeout=500)
        self.assertEqual(len(self.calls), 1)
        with self.p.expect_request('**/mac-wifi-autofill', timeout=1500):
            self.button(SMART).click()
        expect(self.p.get_by_role('dialog')).to_contain_text('Location Services')
        self.button('Continue').click(); self.button('Continue').click()
        ssid = self.p.get_by_label('Target Wi-Fi name (SSID)')
        ssid.fill('manual'); ssid.fill('')  # An intentionally cleared field stays cleared.
        self.p.get_by_label('Wi-Fi password').fill('fixture only')
        self.responses['setup/smart-networks'] = {'networks':[self.association()]}
        pending.pop().fulfill(json={'state':'allowed'})
        expect(self.p.get_by_label('Access point radio BSSID')).to_have_value(self.association()['bssid'])
        expect(ssid).to_have_value(''); expect(self.p.get_by_label('Wi-Fi password')).to_have_value('fixture only')
        expect(self.p.locator('#setup-bssid-hint')).to_contain_text('2.4 GHz')
        self.assertEqual(self.calls[1:], [('setup/smart-networks','GET',None,{}),
            ('setup/mac-wifi-autofill','POST',{},{}), ('setup/smart-networks','GET',None,{})])

    def mac_fixture(self, rows, **caps):
        self.responses['setup/capabilities'] = dict({'enabled':True, 'host':'mac', 'macWifiAutofill':True}, **caps)
        self.responses['setup/smart-networks'] = {'networks':rows}

    def undecided(self):
        return dict(self.association(ssid='', bssid=''), bssidReason='location-undecided')

    def test_mac_native_decision_at_90000ms_fills_the_same_live_form(self):
        # Only the OS binding is simulated; use the real HTTP, adapter and wizard code.
        proc = subprocess.Popen(['node', str(ROOT/'test/fixtures/mac-consent-visit.mjs')],
                                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        def finish():
            proc.stdin.close()
            try: proc.wait(timeout=3)
            finally:
                if proc.poll() is None: proc.kill(); proc.wait()
                proc.stdout.close()
        self.addCleanup(finish)
        elapsed = 0
        prompts = []
        def forward(route):
            path, method, body, _ = self.calls[-1]
            proc.stdin.write(json.dumps(dict(path=path, method=method, body=body, ms=elapsed))+'\n'); proc.stdin.flush()
            res = json.loads(proc.stdout.readline()); prompts.append(res['requests'])
            route.fulfill(status=res['status'], json=res['data'])
        for key in ['setup/capabilities','setup/smart-networks','setup/picker-log','setup/mac-wifi-autofill']:
            self.responses[key] = forward
        self.p.clock.install(); self.pick(SMART); self.button('Continue').click(); self.button('Continue').click()
        radio = self.p.get_by_label('Access point radio BSSID'); expect(radio).to_have_value('')
        radio.evaluate('el => window.originalRadio = el'); name = self.p.get_by_label('Target Wi-Fi name (SSID)')
        name.fill('manual'); name.fill(''); self.p.get_by_label('Wi-Fi password').fill('not sent')
        for at in [45000,50000,60000,89999,90000,95000,100000]:
            delta, elapsed = at-elapsed, at
            self.p.clock.fast_forward(delta); self.p.wait_for_timeout(40)
            if at < 90000: expect(radio).to_have_value('')
        expect(radio).to_have_value('02:00:00:00:fe:03',timeout=1000)
        self.assertTrue(radio.evaluate('el => el === window.originalRadio')); expect(name).to_have_value('')
        expect(self.p.get_by_label('Wi-Fi password')).to_have_value('not sent')
        after = len(self.calls); self.p.clock.fast_forward(60000); self.p.wait_for_timeout(50)
        self.assertEqual(len(self.calls), after); self.assertEqual(prompts[0],0); self.assertEqual(max(prompts),1)
        self.assertEqual([c for c in self.calls if c[1]!='GET'], [('setup/mac-wifi-autofill','POST',{}, {}),
            ('setup/picker-log','POST',dict(picker=1,event='displayed',index=0),{}),
            ('setup/picker-log','POST',dict(picker=1,event='confirmed',index=0),{})])

    def test_mac_permission_scope_and_already_readable_hints(self):
        for caps, method, rows in [({}, AP, []), ({'host':'android'}, SMART, [self.undecided()]),
                ({'host':'windows'}, SMART, [self.undecided()]), ({'macWifiAutofill':'true'}, SMART, [self.undecided()]),
                ({}, SMART, [self.association()]), ({}, SMART, [dict(self.undecided(), bssidReason='authorized-no-bssid')])]:
            with self.subTest(caps=caps, method=method, rows=rows):
                self.mac_fixture(rows, **caps); self.pick(method)
                if method == SMART:
                    self.button('Continue').click(); self.button('Continue').click()
                    expect(self.p.get_by_label('Target Wi-Fi name (SSID)')).to_have_value(rows[0]['ssid'])
                    expect(self.p.get_by_label('Access point radio BSSID')).to_have_value(rows[0]['bssid'])
                self.button('Cancel').click()
                self.assertTrue(all(c[1] == 'GET' for c in self.calls))

    def test_mac_allow_with_partial_hints_preserves_manual_radio_until_explicit_send(self):
        pending = []; self.mac_fixture([self.undecided()]); self.responses['setup/mac-wifi-autofill'] = pending.append
        self.pick(SMART); self.button('Continue').click(); self.button('Continue').click()
        radio = self.p.get_by_label('Access point radio BSSID'); manual = '02:00:00:00:00:20'
        radio.fill(manual); self.p.get_by_label('Wi-Fi password').fill('fixture-only')
        self.responses['setup/smart-networks'] = {'networks':[dict(self.undecided(), ssid='Only SSID')]}
        pending.pop().fulfill(json={'state':'allowed'})
        expect(self.p.get_by_label('Target Wi-Fi name (SSID)')).to_have_value('Only SSID'); expect(radio).to_have_value(manual)
        self.assertEqual([c[0] for c in self.calls[1:]], ['setup/smart-networks','setup/mac-wifi-autofill','setup/smart-networks'])
        self.responses['setup/start'] = {'id':'fixture', 'state':'sent'}
        self.button('Send Wi-Fi credentials').click(); expect(self.button('Done')).to_be_visible()
        self.assertEqual(self.calls[-1], ('setup/start','POST',{'method':'smart','choice':'sender/1','ssid':'Only SSID',
            'bssid':manual,'password':'fixture-only','confirmed':True},{}))

    def test_mac_retry_after_connecting_still_autofills_once_for_the_trusted_visit(self):
        self.mac_fixture([])
        self.responses['setup/mac-wifi-autofill'] = {'state':'allowed'}
        self.pick(SMART); self.button('Continue').click()
        expect(self.button('Retry')).to_be_visible()
        replies = [[self.undecided()], [self.association()]]
        self.responses['setup/smart-networks'] = lambda r: r.fulfill(json={'networks':replies.pop(0)})
        self.button('Retry').click(); self.button('Continue').click()
        expect(self.p.get_by_label('Target Wi-Fi name (SSID)')).to_have_value(' Fixture ', timeout=1000)
        expect(self.p.get_by_label('Access point radio BSSID')).to_have_value(self.association()['bssid'])
        self.assertEqual([c for c in self.calls if c[1]=='POST'], [('setup/mac-wifi-autofill','POST',{}, {})])
        self.assertEqual(replies, [])

    def test_mac_non_allowed_results_leave_editable_manual_fields_without_retry(self):
        for reply, reason in [({'state':'denied'},'denied'), ({'state':'restricted'},'restricted'),
                ({'state':'disabled'},'off'), ({'state':'undecided'},'without waiting'), (None,'unavailable')]:
            with self.subTest(reply=reply):
                self.calls.clear(); self.mac_fixture([self.undecided()])
                self.responses['setup/mac-wifi-autofill'] = reply
                self.pick(SMART); self.button('Continue').click(); self.button('Continue').click()
                expect(self.p.locator('#setup-bssid-hint')).to_contain_text(reason)
                for name in ['Target Wi-Fi name (SSID)', 'Access point radio BSSID']:
                    field = self.p.get_by_label(name); expect(field).to_have_value(''); expect(field).to_be_editable()
                self.button('Cancel').click()
                self.assertEqual([c[0] for c in self.calls], ['setup/capabilities', 'setup/smart-networks', 'setup/mac-wifi-autofill'])

    def test_mac_late_authorization_after_escape_or_cancel_cannot_refresh_a_different_visit(self):
        for leave in ['Escape', 'Cancel']:
            with self.subTest(leave=leave):
                self.calls.clear(); self.mac_fixture([self.undecided()]); pending = []
                self.responses['setup/mac-wifi-autofill'] = pending.append
                self.pick(SMART); self.button('Continue').click(); self.button('Continue').click()
                if leave == 'Escape': self.p.keyboard.press('Escape')
                else: self.button('Cancel').click()
                expect(self.p.get_by_role('dialog')).to_have_count(0)
                self.responses['setup/smart-networks'] = {'networks':[self.association('2', 'Next visit')]}
                self.button('Set up a new Tittle').click(); self.button(SMART).click(); self.button('Continue').click()
                self.button('Continue').click(); name = self.p.get_by_label('Target Wi-Fi name (SSID)')
                expect(name).to_have_value('Next visit')
                pending.pop().fulfill(json={'state':'allowed'}); self.p.wait_for_timeout(100)
                expect(name).to_have_value('Next visit')
                self.assertEqual(sum(c[0]=='setup/smart-networks' for c in self.calls), 2)
                self.assertEqual(sum(c[1]=='POST' for c in self.calls), 1)
                self.button('Cancel').click()

    def test_mac_pending_read_cannot_update_a_form_after_escape_or_cancel(self):
        for leave in ['Escape','Cancel']:
            with self.subTest(leave=leave):
                self.calls.clear(); self.p.clock.install(); self.mac_fixture([self.undecided()])
                self.responses['setup/mac-wifi-autofill'] = {'state':'undecided'}
                self.pick(SMART); self.button('Continue').click(); self.button('Continue').click()
                pending = []; self.responses['setup/smart-networks'] = pending.append
                with self.p.expect_request('**/smart-networks'):
                    self.p.clock.fast_forward(90000)
                if leave == 'Escape': self.p.keyboard.press('Escape')
                else: self.button('Cancel').click()
                expect(self.p.get_by_role('dialog')).to_have_count(0)
                self.responses['setup/smart-networks'] = {'networks':[self.association('2','New visit')]}
                self.button('Set up a new Tittle').click(); self.button(SMART).click(); self.button('Continue').click()
                self.button('Continue').click(); before = len(self.calls)
                pending.pop().fulfill(json={'networks':[self.association()]})
                self.p.clock.fast_forward(90000); self.p.wait_for_timeout(50)
                self.assertEqual(len(self.calls), before)
                expect(self.p.get_by_label('Target Wi-Fi name (SSID)')).to_have_value('New visit')
                self.assertEqual([c for c in self.calls if c[1]!='GET'], [('setup/mac-wifi-autofill','POST',{}, {})])
                self.button('Cancel').click()

    def test_mac_pending_checks_stop_on_deny_wrong_interface_or_user_edits(self):
        for outcome in ['denied','wrong interface','both edited']:
            with self.subTest(outcome=outcome):
                self.calls.clear(); self.p.clock.install(); self.mac_fixture([dict(self.undecided(),ssid='Original')])
                self.responses['setup/mac-wifi-autofill'] = {'state':'undecided'}
                self.pick(SMART); self.button('Continue').click(); self.button('Continue').click()
                radio = self.p.get_by_label('Access point radio BSSID'); name = self.p.get_by_label('Target Wi-Fi name (SSID)')
                radio.fill('02:00:00:00:00:20')
                if outcome=='both edited': name.fill('edited')
                row = dict(self.association(),interface='other') if outcome=='wrong interface' else dict(self.undecided(),bssidReason='location-denied')
                self.responses['setup/smart-networks'] = {'networks':[row]}
                self.p.clock.fast_forward(90000); self.p.wait_for_timeout(50)
                if outcome!='both edited': expect(self.p.locator('#setup-bssid-hint')).to_contain_text('did not match' if outcome=='wrong interface' else 'denied')
                expect(name).to_have_value('edited' if outcome=='both edited' else 'Original'); expect(radio).to_have_value('02:00:00:00:00:20')
                self.p.clock.fast_forward(90000); self.p.wait_for_timeout(50)
                self.assertEqual(sum(c[0]=='setup/smart-networks' for c in self.calls), 1 if outcome=='both edited' else 2)
                self.assertEqual([c for c in self.calls if c[1]!='GET'], [('setup/mac-wifi-autofill','POST',{}, {})])
                self.button('Cancel').click()

    def test_mac_late_refresh_does_not_apply_to_changed_sender(self):
        first = self.undecided(); second = self.association('2', 'Second sender')
        self.mac_fixture([first,second]); pending = []
        self.responses['setup/mac-wifi-autofill'] = pending.append
        self.pick(SMART); self.button('Continue').click()
        sender = self.p.get_by_role('combobox'); sender.select_option(first['choice'])
        refresh = []; self.responses['setup/smart-networks'] = refresh.append
        with self.p.expect_request('**/smart-networks'):
            pending.pop().fulfill(json={'state':'allowed'})
        sender.select_option(second['choice']); self.button('Continue').click()
        refresh.pop().fulfill(json={'networks':[dict(second, ssid='Stale')]}); self.p.wait_for_timeout(100)
        expect(self.p.get_by_label('Target Wi-Fi name (SSID)')).to_have_value('Second sender')
        self.assertEqual([c[0] for c in self.calls[1:]], ['setup/smart-networks','setup/mac-wifi-autofill','setup/smart-networks'])

    def test_mac_ap_requires_manual_join_without_windows_copy(self):
        self.responses['setup/capabilities']={'enabled':True,'methods':['ap','smart'],'host':'mac'}
        self.responses['setup/ap-check']={'ready':False}
        self.pick(AP);dialog=self.p.get_by_role('dialog');expect(dialog).to_contain_text('connect this Mac to Tittle-AP')
        self.button('Continue').click();expect(dialog.get_by_role('status')).to_contain_text('Mac');expect(dialog).not_to_contain_text('Windows')
        expect(dialog.locator('input')).to_have_count(0);self.assertTrue(all(c[1]=='GET' for c in self.calls))

    def ap_details(self):
        self.responses['setup/ap-check'] = {'ready': True}
        self.pick(AP)
        self.button('Continue').click()
        self.p.get_by_label('Target Wi-Fi name (SSID)').fill(' fixture network ')
        self.p.get_by_label('Wi-Fi password').fill(' demo only ')

    def test_power_and_confirmed_smart_result_explain_dark_without_sending_again(self):
        self.responses['setup/smart-networks']={'networks':[self.association()]}
        self.pick(SMART)
        expect(self.p.get_by_role('dialog')).to_contain_text('Switch the Tittle on')
        self.button('Continue').click();self.button('Continue').click()
        self.p.get_by_label('Wi-Fi password').fill('fictional-only')
        self.p.evaluate("window.saves=0;window.addEventListener('lumatess:setup-saved',()=>window.saves++)")
        self.responses['setup/start']={'id':'fixture','state':'completed','ip':'192.168.1.30','saved':True}
        self.button('Send Wi-Fi credentials').click()
        expect(self.p.get_by_role('dialog')).to_contain_text('usually goes dark')
        expect(self.p.get_by_role('dialog')).to_contain_text('Saved devices')
        self.assertEqual(self.p.evaluate('saves'),1)
        self.assertEqual(sum(c[0]=='setup/start' for c in self.calls),1)

    def test_windows_ap_checks_receiver_before_accepting_credentials(self):
        self.responses['setup/capabilities']={'enabled':True,'winAPPrepare':True}
        self.responses['setup/ap-prepare']={'ready':False}
        self.pick(AP); self.button('Continue').click()
        expect(self.p.get_by_label('Wi-Fi password')).to_have_count(0)
        expect(self.p.get_by_role('dialog').get_by_role('status')).to_contain_text('receiver')
        self.responses['setup/ap-prepare']={'ready':True};self.button('Continue').click()
        expect(self.p.get_by_label('Wi-Fi password')).to_be_visible()
        self.assertEqual(self.calls[1:],[('setup/ap-prepare','POST',{},{}),('setup/ap-prepare','POST',{},{})])

    def test_ap_requires_manual_switch_and_explicit_send(self):
        self.responses['setup/ap-check'] = {'ready': False}
        self.pick(AP)
        expect(self.p.get_by_role('dialog')).to_contain_text('5 seconds')
        expect(self.p.get_by_role('dialog')).to_contain_text('3 seconds')
        expect(self.button('Check Tittle-AP connection')).to_have_count(0)
        self.button('Continue').click()
        expect(self.p.get_by_role('status')).to_contain_text('not ready')
        expect(self.p.get_by_label('Wi-Fi password')).to_have_count(0)
        self.responses['setup/ap-check'] = {'ready': True}
        self.button('Continue').click()
        self.p.get_by_label('Target Wi-Fi name (SSID)').fill(' fixture network ')
        self.p.get_by_label('Wi-Fi password').fill(' demo only ')
        self.assertEqual(self.calls, [('setup/capabilities','GET',None,{}), ('setup/ap-check','GET',None,{}), ('setup/ap-check','GET',None,{})])
        self.p.keyboard.press('Enter')
        self.assertNotIn('setup/start', [c[0] for c in self.calls])
        self.responses['setup/ap-find'] = self.find_reply()
        self.responses['setup/start'] = {'id':'session1', 'state':'sent'}
        self.button('Send Wi-Fi credentials').click()
        expect(self.p.get_by_role('dialog')).to_contain_text('rejoin', ignore_case=True)
        expect(self.p.locator('input[type=password]')).to_have_count(0)
        self.assertEqual([c for c in self.calls if c[0]=='setup/start'][0], ('setup/start','POST',{'method':'ap','ssid':' fixture network ','password':' demo only ','confirmed':True},{}))

    def test_ap_purple_not_yet_keeps_listening_for_late_completion(self):
        self.ap_details()
        self.responses['setup/start'] = {'id':'job', 'state':'ap-await-purple'}
        self.responses['setup/status'] = self.responses['setup/start']
        self.button('Send Wi-Fi credentials').click()
        expect(self.button('Yes, finish setup')).to_be_visible(timeout=1500)
        self.button('Not yet').click()
        expect(self.p.get_by_role('status')).to_contain_text('waiting', ignore_case=True)
        self.assertFalse(any(c[0]=='setup/ap-purple' for c in self.calls))
        self.responses['setup/status'] = {'id':'job', 'state':'ap-completed'}
        self.responses['setup/ap-find'] = self.find_reply(found=True)
        expect(self.button('Done')).to_be_visible()
        expect(self.p.get_by_role('dialog')).to_contain_text('acknowledged')
        self.assertEqual([c[0] for c in self.calls if c[1]=='POST'], ['setup/start','setup/ap-find'])

    def association(self, digit='1', ssid=' Fixture ', bssid='02:00:00:00:00:01'):
        return {'choice':'sender/'+digit, 'interface':'Demo '+digit, 'localIp':'192.0.2.'+digit, 'ssid':ssid, 'bssid':bssid}

    def smart_details(self):
        self.responses['setup/smart-networks'] = {'networks':[self.association()]}
        self.pick(SMART)
        self.button('Continue').click()
        expect(self.p.get_by_role('combobox')).to_have_value('sender/1')
        expect(self.p.get_by_role('dialog').locator('input')).to_have_count(0)
        self.button('Continue').click()
        expect(self.p.get_by_label('Target Wi-Fi name (SSID)')).to_have_value(' Fixture ')
        self.p.get_by_label('Wi-Fi password').fill('fixture-pass')

    def test_smart_unknown_result_is_terminal(self):
        self.smart_details()
        self.responses['setup/start'] = {'id':'session1','state':'unverified'}
        self.button('Send Wi-Fi credentials').click()
        self.assert_smart_done('unknown')
        self.assertEqual(sum(c[1]=='POST' for c in self.calls),1)

    def completion_result(self,state,expected):
        self.smart_details()
        self.responses['setup/start']={'id':'fixture','state':state,'ip':'192.168.1.30'}
        self.button('Send Wi-Fi credentials').click()
        dialog=self.p.get_by_role('dialog');expect(dialog.get_by_role('status')).to_have_text(expected)
        expect(dialog).to_contain_text('192.168.1.30');expect(dialog).not_to_contain_text('Lumatess has not confirmed')
        expect(dialog.get_by_role('button')).to_have_text(['Done']);self.button('Done').click()
        self.assertEqual(sum(c[1]=='POST' for c in self.calls),1)

    def test_smart_finish_verified(self):
        self.completion_result('completed','Tittle confirmed setup completion.')

    def test_saved_notice_requires_confirmed_setup_and_distinguishes_save_failure(self):
        self.p.add_init_script("window.saves=0;window.addEventListener('lumatess:setup-saved',()=>window.saves++)")
        for state,saved in [('completion-unconfirmed',True),('completed',False)]:
            self.smart_details()
            self.responses['setup/start']={'id':'fixture','state':state,'ip':'192.168.1.30','saved':saved}
            self.button('Send Wi-Fi credentials').click();dialog=self.p.get_by_role('dialog')
            expect(dialog).not_to_contain_text('Added to Saved devices')
            if saved: expect(dialog).not_to_contain_text('usually goes dark')
            else: expect(dialog).to_contain_text('could not be saved')
            self.assertEqual(self.p.evaluate('saves'),0)
            self.button('Done').click()

    def test_smart_finish_no_matching_reply(self):
        self.completion_result('completion-unconfirmed','Finish attempted. The Tittle did not confirm completion.')

    def assert_smart_done(self, outcome):
        dialog = self.p.get_by_role('dialog')
        expect(dialog.get_by_role('status')).to_contain_text(outcome, ignore_case=True)
        expect(dialog).not_to_contain_text('Rejoin')
        expect(dialog).to_contain_text('not confirmed')
        expect(dialog.locator('input')).to_have_count(0)
        expect(dialog.get_by_role('button')).to_have_text(['Done'])

    def test_smart_resolves_automatically_and_only_sends_explicitly(self):
        self.smart_details()
        dialog = self.p.get_by_role('dialog')
        expect(dialog).not_to_contain_text('Warning:')
        expect(dialog.get_by_role('combobox')).to_have_count(0)
        radio = dialog.get_by_label('Access point radio BSSID')
        expect(radio).to_have_value('02:00:00:00:00:01')
        radio.fill('02:00:00:00:00:AB')
        dialog.get_by_label('Target Wi-Fi name (SSID)').fill(' Manual network ')
        self.assertTrue(all(c[1]=='GET' for c in self.calls))
        self.responses['setup/start'] = {'id':'session2','state':'reported','ip':'192.0.2.3'}
        self.button('Send Wi-Fi credentials').evaluate('(el) => {el.click(); el.click()}')
        self.assert_smart_done('reported 192.0.2.3')
        self.assertEqual(self.calls, [('setup/capabilities','GET',None,{}),('setup/smart-networks','GET',None,{}),('setup/start','POST',{'method':'smart','ssid':' Manual network ','bssid':'02:00:00:00:00:AB','password':'fixture-pass','choice':'sender/1','confirmed':True},{})])

    def test_smart_unavailable_then_multiple_need_a_choice(self):
        self.responses['setup/smart-networks'] = {'networks':[]}
        self.pick(SMART)
        self.button('Continue').click()
        expect(self.p.get_by_role('status')).to_contain_text('2.4 GHz')
        expect(self.p.get_by_role('status')).to_contain_text('AP setup')
        advance = self.button('Continue')
        expect(advance).to_be_disabled()
        expect(self.p.get_by_role('dialog').locator('input')).to_have_count(0)
        self.responses['setup/smart-networks'] = {'networks':[self.association(),self.association('2','Different')]}
        self.button('Retry').click()
        adapter = self.p.get_by_role('combobox')
        expect(adapter).to_have_value('')
        expect(advance).to_be_disabled()
        adapter.select_option('sender/2')
        expect(self.button('Send Wi-Fi credentials')).to_have_count(0)
        advance.click()
        expect(self.p.get_by_label('Target Wi-Fi name (SSID)')).to_have_value('Different')
        self.assertTrue(all(c[1]=='GET' for c in self.calls))

    def test_late_discovery_after_cancel_never_opens_details(self):
        waiting=[]
        self.responses['setup/smart-networks']=waiting.append
        self.pick(SMART)
        self.button('Continue').click()
        expect(self.button('Continue')).to_be_disabled()
        expect(self.p.get_by_role('dialog').locator('input')).to_have_count(0)
        self.button('Cancel').click()
        waiting.pop().fulfill(json={'networks':[self.association()]})
        expect(self.p.get_by_role('dialog')).to_have_count(0)
        expect(self.p.get_by_role('combobox')).to_have_count(0)
        self.assertTrue(all(c[1]=='GET' for c in self.calls))

    def test_sender_change_replaces_hints_without_carrying_credentials(self):
        first=self.association(bssid='');second=self.association('2',ssid='',bssid='02:00:00:00:00:02');third=self.association('3',ssid='',bssid='')
        self.responses['setup/smart-networks']={'networks':[first,second,third]}
        self.pick(SMART);self.button('Continue').click()
        for n in (first,second,third):
            adapter=self.p.get_by_role('combobox');adapter.select_option(n['choice'])
            expect(self.p.get_by_role('dialog').locator('input')).to_have_count(0)
            self.button('Continue').click()
            expect(adapter).to_have_count(0)
            ssid=self.p.get_by_label('Target Wi-Fi name (SSID)');radio=self.p.get_by_label('Access point radio BSSID');pw=self.p.get_by_label('Wi-Fi password')
            for field,value in ((ssid,n['ssid']),(radio,n['bssid']),(pw,'')):
                expect(field).to_be_editable();expect(field).to_have_value(value)
            ssid.fill('manual target');radio.fill('02:00:00:00:00:20');pw.fill('fixture-pass')
            if n is not third:
                self.button('Cancel').click()
                self.button('Set up a new Tittle').click();self.button(SMART).click();self.button('Continue').click()
        self.assertTrue(all(c[1]=='GET' for c in self.calls))
        self.responses['setup/start']={'id':'test','state':'sent'}
        self.button('Send Wi-Fi credentials').click()
        self.assertEqual(self.calls[-1],('setup/start','POST',{'method':'smart','choice':third['choice'],'ssid':'manual target','bssid':'02:00:00:00:00:20','password':'fixture-pass','confirmed':True},{}))

    def test_invalid_manual_targets_do_not_send(self):
        self.smart_details()
        ssid = self.p.get_by_label('Target Wi-Fi name (SSID)')
        radio = self.p.get_by_label('Access point radio BSSID')
        send = self.button('Send Wi-Fi credentials')
        ssid.fill('é'*17)
        send.click()
        expect(ssid).to_be_focused()
        ssid.fill('valid target')
        for bad in ['', 'not a MAC', '00:00:00:00:00:00', '01:00:00:00:00:01', 'FF:FF:FF:FF:FF:FF']:
            with self.subTest(bssid=bad):
                radio.fill(bad)
                send.click()
                expect(radio).to_be_focused()
                expect(self.p.get_by_role('status')).to_contain_text('BSSID')
        self.assertTrue(all(c[1]=='GET' for c in self.calls))

    def speed_up_polls(self):
        self.p.add_init_script('''const later = window.setTimeout.bind(window);
            window.setTimeout = (fn, ms, ...args) => later(fn, ms >= 500 && ms <= 5000 ? 5 : ms, ...args);''')

    def test_smart_timeout_ends_without_resend_or_probe(self):
        self.speed_up_polls()
        self.smart_details()
        self.responses['setup/start'] = {'id':'job','state':'sending'}
        self.responses['setup/status'] = {'id':'job','state':'timed-out'}
        self.button('Send Wi-Fi credentials').click()
        self.assert_smart_done('timed out')
        self.p.keyboard.press('Escape')
        self.button('Set up a new Tittle').click()
        expect(self.button(SMART)).to_be_visible()
        self.assertEqual(sum(c[1]=='POST' for c in self.calls),1)
        self.assertEqual(self.calls[-1],('setup/status','GET',None,{'id':['job']}))

    def assert_ap_done(self, outcome):
        dialog = self.p.get_by_role('dialog')
        expect(dialog.get_by_role('status')).to_contain_text(outcome, ignore_case=True)
        expect(dialog).to_contain_text('Rejoin your home Wi-Fi.')
        expect(dialog).not_to_contain_text('has not confirmed')
        expect(dialog.locator('input')).to_have_count(0)
        expect(dialog.get_by_role('button')).to_have_text(['Done'])

    def start_ap(self, state, **extra):
        self.ap_details()
        self.p.evaluate("window.saves=0;window.addEventListener('lumatess:setup-saved',()=>window.saves++)")
        self.responses['setup/start'] = dict(id='job', state=state, **extra)
        self.button('Send Wi-Fi credentials').click()

    def find_reply(self, ready=True, found=False, choices=(), **extra):
        return dict(networkReady=ready, found=found, choices=list(choices), **extra)

    def test_handoff_matches_every_terminal_ap_status_without_an_address(self):
        self.responses['setup/capabilities'] = {'enabled':True,'winAPPrepare':True}
        self.responses['setup/ap-prepare'] = {'ready':True}
        for state, label in [('ap-completed','acknowledged'), ('ap-finish-unconfirmed','no completion reply'),
                             ('ap-not-sent','not sent'), ('sent','credentials sent'),
                             ('ap-unconfirmed','not acknowledged'), ('reported','reported')]:
            with self.subTest(state=state):
                self.responses['setup/ap-find'] = self.find_reply()
                self.start_ap(state, ip='192.0.2.4')  # Legacy payload; never prompt for or display this.
                dialog = self.p.get_by_role('dialog')
                expect(self.button('Purple stopped')).to_be_visible(timeout=1500)
                self.assertEqual(self.calls[-1][0], 'setup/start')
                expect(dialog).to_contain_text(label, ignore_case=True)
                expect(dialog).to_contain_text('purple', ignore_case=True)
                expect(dialog).to_contain_text('home Wi-Fi', ignore_case=True)
                expect(dialog).not_to_contain_text('192.0.2.4')
                expect(dialog.locator('input')).to_have_count(0)
                self.button('Purple stopped').click()
                expect(self.button('Search again')).to_be_visible()
                self.assertEqual(self.calls[-1], ('setup/ap-find','POST',{'id':'job'},{}))
                self.assertEqual(self.p.evaluate('saves'),0)
                self.button('Close').click()

    def test_ap_closed_while_sending_reads_outcome_on_reopen_without_resend(self):
        self.start_ap('sending')
        self.button('Close').click()
        self.responses['setup/status'] = {'id':'job','state':'sent'}
        self.responses['setup/ap-find'] = self.find_reply(found=True)
        self.p.evaluate('Date.now = () => 300000 + performance.timeOrigin + performance.now()')
        self.button('Set up a new Tittle').click()
        expect(self.button('Done')).to_be_visible()
        self.assertEqual([c[0] for c in self.calls], ['setup/capabilities','setup/ap-check','setup/start','setup/status','setup/ap-find'])

    def test_confirm_after_sending_prompts_once_and_trusts_only_status(self):
        self.responses['setup/status'] = {'id':'job','state':'ap-await-purple'}
        self.start_ap('sending')
        yes = self.button('Yes, finish setup')
        expect(yes).to_be_visible()
        self.responses['setup/ap-purple'] = {'ok':True,'saved':True}
        self.responses['setup/status'] = {'id':'job','state':'ap-completed'}
        self.responses['setup/ap-find'] = self.find_reply(found=True)
        yes.evaluate('(b) => {b.click(); b.click()}')
        expect(self.button('Done')).to_be_visible()
        self.assertEqual(self.p.evaluate('saves'),0)
        self.assertEqual(self.calls[-3:], [('setup/ap-purple','POST',{'id':'job','confirmed':True},{}),
                                          ('setup/status','GET',None,{'id':['job']}),
                                          ('setup/ap-find','POST',{'id':'job'},{})])

    def test_purple_confirmation_survives_lost_reply_and_reopens_without_replay(self):
        waiting = []
        self.responses['setup/ap-purple'] = waiting.append
        self.responses['setup/status'] = {'id':'job','state':'ap-await-purple'}
        self.start_ap('ap-await-purple')
        with self.p.expect_request('**/ap-purple'):
            self.button('Yes, finish setup').evaluate('(b) => {b.click(); b.click()}')
        self.button('Close').click()
        self.button('Set up a new Tittle').click()
        expect(self.button('Yes, finish setup')).to_have_count(0)
        waiting.pop().fulfill(status=503,json={'ok':False})
        expect(self.p.get_by_role('status')).to_contain_text('will not be repeated')
        self.responses['setup/status'] = {'id':'job','state':'ap-finish-unconfirmed'}
        self.responses['setup/ap-find'] = self.find_reply(found=True)
        expect(self.button('Done')).to_be_visible()
        self.assertEqual(self.p.evaluate('saves'),0)
        self.assertEqual([c for c in self.calls if c[0]=='setup/ap-purple'], [('setup/ap-purple','POST',{'id':'job','confirmed':True},{})])
        self.assertEqual(sum(c[0]=='setup/start' for c in self.calls),1)

    def test_purple_close_reopen_cancel_never_submits_confirmation(self):
        self.responses['setup/status'] = {'id':'job','state':'ap-await-purple'}
        self.responses['setup/cancel'] = {'id':'job','state':'cancelled'}
        self.start_ap('ap-await-purple')
        self.button('Not yet').click(); self.p.keyboard.press('Escape')
        self.button('Set up a new Tittle').click(); self.button('Cancel setup').click()
        expect(self.p.get_by_role('status')).to_contain_text('cancelled')
        self.assertEqual([c[0] for c in self.calls if c[1]=='POST'], ['setup/start','setup/cancel'])

    def test_network_wait_is_bounded_and_only_search_is_retried(self):
        self.speed_up_polls()
        self.responses['setup/ap-find'] = self.find_reply(ready=False,found=True,saved=True)
        self.start_ap('ap-not-sent')
        retry = self.button('Search again')
        expect(retry).to_be_visible()
        self.assertEqual(self.p.evaluate('saves'),0)
        prior = sum(c[0]=='setup/ap-find' for c in self.calls)
        self.assertGreater(prior,1); self.assertLessEqual(prior,30)
        self.p.wait_for_timeout(100)
        self.assertEqual(sum(c[0]=='setup/ap-find' for c in self.calls),prior)
        self.responses['setup/ap-find'] = self.find_reply(found=True,saved=False)
        retry.evaluate('(b) => {b.click(); b.click()}')
        expect(self.button('Done')).to_be_visible()
        expect(self.p.get_by_role('dialog')).to_contain_text('could not be saved')
        self.assertEqual(sum(c[0]=='setup/ap-find' for c in self.calls),prior+1)
        self.assertEqual(self.p.evaluate('saves'),0)

    def test_closed_find_cannot_change_the_new_screen(self):
        waiting = []
        self.responses['setup/ap-find'] = waiting.append
        self.start_ap('ap-unconfirmed')
        self.button('Close').click(); self.button('Set up a new Tittle').click()
        self.button(AP).click()
        waiting.pop().fulfill(json=self.find_reply(found=True,saved=True))
        expect(self.p.get_by_role('dialog')).to_contain_text('5 seconds')
        self.assertEqual(self.p.evaluate('saves'),0)


    def test_windows_unsent_finish_allows_explicit_home_search_without_claiming_purple_stopped(self):
        self.responses['setup/capabilities'] = {'enabled':True,'winAPPrepare':True}
        self.responses['setup/ap-prepare'] = {'ready':True}
        self.responses['setup/ap-find'] = self.find_reply()
        self.start_ap('ap-not-sent')
        self.button('Still blinking purple').click()
        expect(self.p.get_by_role('status')).to_contain_text('Tittle-AP')
        self.assertFalse(any(c[0]=='setup/ap-find' for c in self.calls))
        self.button('Search home Wi-Fi instead').click()
        expect(self.button('Search again')).to_be_visible()
        expect(self.p.get_by_role('dialog')).not_to_contain_text('Once the purple light is off')
        expect(self.p.get_by_role('dialog')).to_contain_text('was not sent', ignore_case=True)

    def test_failed_home_identity_recheck_can_choose_a_fresh_result_without_reprovisioning(self):
        results=[self.find_reply(choices=[{'choice':c,'name':'Desk'}]) for c in ['first','second']]
        self.responses['setup/ap-find']=lambda route: route.fulfill(json=results.pop(0))
        self.responses['setup/ap-choose']=self.find_reply(found=False)
        self.start_ap('sent'); self.p.get_by_role('combobox').select_option(label='Desk'); self.button('Use selected Tittle').click()
        self.button('Search again').click()
        select=self.p.get_by_role('combobox'); expect(select).to_have_value(''); select.select_option(label='Desk')
        self.responses['setup/ap-choose']=self.find_reply(found=True,saved=True); self.button('Use selected Tittle').click()
        expect(self.button('Done')).to_be_visible()
        self.assertEqual([c[2]['choice'] for c in self.calls if c[0]=='setup/ap-choose'],['first','second'])
        self.assertEqual(sum(c[0]=='setup/start' for c in self.calls),1)

    def test_uncertain_choice_can_only_retry_search(self):
        self.responses['setup/ap-find'] = self.find_reply(choices=[{'choice':'one','name':'Desk'}])
        self.responses['setup/ap-choose'] = None
        self.start_ap('sent')
        self.p.get_by_role('combobox').select_option(label='Desk')
        self.button('Use selected Tittle').click()
        self.button('Search again').click()
        expect(self.p.get_by_role('status')).to_contain_text('already been submitted')
        expect(self.p.get_by_role('combobox')).to_have_count(0)
        self.assertEqual([c[0] for c in self.calls if c[1]=='POST'], ['setup/start','setup/ap-find','setup/ap-choose','setup/ap-find'])
        self.assertEqual(self.p.evaluate('saves'),0)

    def test_ap_status_window_allows_a_report_at_170_seconds(self):
        self.responses['setup/status'] = {'id':'job','state':'sending'}
        self.responses['setup/ap-find'] = self.find_reply(found=True)
        self.start_ap('sending')
        self.p.evaluate('Date.now = () => 170000 + performance.timeOrigin + performance.now()')
        with self.p.expect_request('**/setup/status?*'):
            self.p.wait_for_timeout(1600)
        self.responses['setup/status'] = {'id':'job','state':'ap-completed'}
        expect(self.button('Done')).to_be_visible()
        expect(self.p.get_by_role('dialog')).to_contain_text('found',ignore_case=True)

    def test_unready_network_polls_then_offers_opaque_choices_without_preselection(self):
        self.speed_up_polls()
        choices = [{'choice':'opaque/1','name':'Desk'},{'choice':'opaque/2','name':'Shelf'}]
        replies = [self.find_reply(ready=False), self.find_reply(choices=choices,ambiguous=True)]
        self.responses['setup/ap-find'] = lambda route: route.fulfill(json=replies.pop(0))
        self.responses['setup/ap-choose'] = {'found':True,'saved':True}
        self.start_ap('ap-finish-unconfirmed')
        select = self.p.get_by_role('combobox')
        expect(select).to_have_value('')
        expect(self.button('Use selected Tittle')).to_be_disabled()
        self.assertEqual(self.p.evaluate('saves'),0)
        select.select_option(label='Shelf')
        self.button('Use selected Tittle').evaluate('(el) => {el.click();el.click()}')
        expect(self.button('Done')).to_be_visible()
        expect(self.p.get_by_role('dialog')).to_contain_text('Added to Saved devices')
        self.assertEqual(self.p.evaluate('saves'),1)
        self.assertEqual([c for c in self.calls if c[0]=='setup/ap-choose'], [('setup/ap-choose','POST',{'id':'job','choice':'opaque/2'}, {})])
        self.assertFalse(replies)

    def test_indistinguishable_devices_are_not_an_empty_discovery(self):
        self.responses['setup/ap-find'] = self.find_reply(ambiguous=True)
        self.start_ap('ap-not-sent')
        expect(self.p.get_by_role('dialog')).to_contain_text('same name')
        expect(self.button('Search again')).to_be_visible()
        expect(self.p.get_by_role('combobox')).to_have_count(0)
        self.assertEqual(self.p.evaluate('saves'),0)

    def test_ap_lost_status_is_unknown_and_does_not_retry(self):
        self.speed_up_polls()
        self.ap_details()
        self.responses['setup/start'] = {'id':'job','state':'sending'}
        self.responses['setup/status'] = None
        self.button('Send Wi-Fi credentials').click()
        self.assert_ap_done('outcome is unknown')
        self.p.wait_for_timeout(100)
        self.assertEqual([c[0] for c in self.calls], ['setup/capabilities','setup/ap-check','setup/start','setup/status'])

    def test_ap_poll_budget_ends_with_unknown_outcome(self):
        self.speed_up_polls()
        self.ap_details()
        self.responses['setup/start'] = self.responses['setup/status'] = {'id':'job','state':'sending'}
        self.button('Send Wi-Fi credentials').click()
        self.assert_ap_done('outcome is unknown')
        n = len([c for c in self.calls if c[0] == 'setup/status'])
        self.assertGreater(n, 0)
        self.assertLessEqual(n, 130)
        self.button('Done').click()
        self.button('Set up a new Tittle').click()
        expect(self.button(AP)).to_be_visible()
        self.p.wait_for_timeout(150)
        self.assertEqual(len(self.calls), 3+n)

    def test_ap_terminal_errors_do_not_claim_send_or_offer_verify(self):
        for state, text in [('failed','failed'), ('timed-out','timed out'), ('unverified','unknown')]:
            with self.subTest(state=state):
                self.ap_details()
                self.responses['setup/start'] = {'id':'job','state':state}
                self.button('Send Wi-Fi credentials').click()
                self.assert_ap_done(text)
                expect(self.p.get_by_role('status')).not_to_contain_text('credentials sent', ignore_case=True)
                self.button('Done').click()

    def test_ap_unknown_start_never_resends_on_reopen(self):
        self.ap_details()
        self.responses['setup/start'] = None
        self.button('Send Wi-Fi credentials').click()
        self.assert_ap_done('unknown')
        self.button('Done').click()
        self.button('Set up a new Tittle').click()
        self.assert_ap_done('unknown')
        self.assertEqual([c[0] for c in self.calls], ['setup/capabilities','setup/ap-check','setup/start'])

    def test_unsent_credentials_discarded_on_cancel_and_pagehide(self):
        self.ap_details()
        self.button('Cancel').click()
        expect(self.p.get_by_role('dialog')).to_have_count(0)
        self.button('Set up a new Tittle').click()
        self.button(AP).click()
        self.button('Continue').click()
        expect(self.p.get_by_label('Wi-Fi password')).to_have_value('')
        self.p.get_by_label('Target Wi-Fi name (SSID)').fill('fixture')
        self.p.get_by_label('Wi-Fi password').fill('not real')
        self.p.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}))")
        self.assertFalse(self.p.locator('input').evaluate_all('els => els.some(el => el.value !== "")'))
        self.assertTrue(all(c[1] == 'GET' for c in self.calls))

    def test_known_rejection_allows_safe_retry_without_retaining_credentials(self):
        self.ap_details()
        self.p.route('**/api/setup/start',lambda r:r.fulfill(status=422,json={'error':'mock refusal'}))
        self.button('Send Wi-Fi credentials').click()
        expect(self.p.get_by_role('status')).to_contain_text('rejected')
        self.button('Continue').click()
        expect(self.p.get_by_label('Wi-Fi password')).to_have_value('')

    def test_smart_only_desktop_excludes_ap_and_its_retry_guidance(self):
        self.responses['setup/capabilities']={'enabled':True,'methods':['smart']}
        self.open();self.button('Set up a new Tittle').click();expect(self.button(AP)).to_have_count(0)
        self.responses['setup/smart-networks']={'networks':[]};self.button(SMART).click();self.button('Continue').click()
        expect(self.button('Retry')).to_be_visible();expect(self.p.get_by_role('status')).not_to_contain_text('AP setup')
        self.assertTrue(all(c[1]=='GET' for c in self.calls))

    def test_capability_fails_closed(self):
        for reply in ({'enabled': False}, {'enabled': 'true'}, None):
            self.responses['setup/capabilities'] = reply
            self.open()
            expect(self.button('Set up a new Tittle')).to_have_count(0)
        self.assertEqual(len(self.calls), 3)


if __name__ == '__main__':
    unittest.main(verbosity=2)