"""Offline source UI: Android's real shell, fetch adapter and saved-device flow; no APK."""

import os
import sys
import unittest
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

ANDROID = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ANDROID))
from studio_assets import PUBLIC, public_bytes

A = dict(ipAddress='10.88.254.19', name='Desk', macAddress='02:00:00:00:fe:01', source='device-info')
B = dict(ipAddress='10.88.254.20', name='Shelf', macAddress='02:00:00:00:fe:02', source='device-info')
PREF = 'lumatess.studio.current-device.v1'


class DiscoveryFeedback(unittest.TestCase):
    def setUp(self):
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM_EXECUTABLE') or pw.chromium.executable_path,
                                     args=['--disable-background-networking'])
        self.addCleanup(browser.close)
        p = self.page = browser.new_page(viewport={'width':390, 'height':844}, service_workers='block')
        errors = []
        p.on('pageerror', lambda err: errors.append(str(err)))
        self.addCleanup(self.assertEqual, errors, [])
        def serve(route):
            url = urlsplit(route.request.url)
            name = url.path.lstrip('/')
            if url.hostname != 'offline.lumatess.invalid' or name not in [*PUBLIC, 'android.js']:
                errors.append(route.request.url)
                return route.abort()
            mime = {'js':'text/javascript', 'html':'text/html', 'css':'text/css', 'svg':'image/svg+xml'}
            body = (ANDROID/'studio/android.js').read_bytes() if name == 'android.js' else public_bytes(name)
            route.fulfill(body=body, content_type=mime[name.split('.')[-1]])
        p.route('**/*', serve)
        p.add_init_script('''window.calls=[];window.pending={};window.AndroidStudio={
          legacy:()=>'{"names":{}}', forget:()=>{}, leaveSettings:()=>{}, modeCatalog:()=>'[]',
          request(id,op,raw){calls.push(op);if(op==='interfaces') androidReply(id,{interfaces:[{kind:'Wi-Fi',interface:'fixture',address:'10.88.254.18'}]});
            else if(['probe','scan'].includes(op)) pending[op]=id;else throw Error('Unexpected command: '+op);}
        };''')
        p.goto('https://offline.lumatess.invalid/studio.html#settings')
        self.scan = p.get_by_role('button', name='Discover', exact=True)
        self.header = p.locator('header #power-status')
        self.rows = p.locator('.saved-device-row')
        self.menu = p.locator('#active-device')
        self.power = p.locator('#device-power')

    def reply(self, op, data):
        self.page.wait_for_function('op=>op in pending', arg=op)
        self.page.evaluate('([op,data])=>{androidReply(pending[op],data);delete pending[op]}', [op,data])

    def discover(self, devices):
        self.scan.click()
        self.reply('scan', {'devices':devices})
        expect(self.scan).to_be_enabled()

    def choose(self, device):
        self.menu.select_option(device['ipAddress'])
        self.reply('probe', {'device':device, 'controlSelection':'fixture-selection'})
        expect(self.power).to_be_enabled()

    def test_remove_both_then_rediscover(self):
        self.discover([A,B]); self.choose(A)
        for device in [A,B]:
            row = self.rows.filter(has_text=device['ipAddress'])
            self.page.once('dialog', lambda d:d.accept())
            row.locator('.saved-device-remove').click()
            expect(row).to_have_count(0)
        self.discover([A,B,A])
        expect(self.rows).to_have_count(2)
        expect(self.page.get_by_text('Device removed', exact=False)).to_have_count(0, timeout=1000)
        expect(self.header).to_have_text('Found 2 devices. Choose a device.')
        expect(self.menu.locator('option:checked')).to_have_text('Choose a device…')
        expect(self.power).to_be_disabled()
        self.assertIsNone(self.page.evaluate('k=>localStorage.getItem(k)', PREF))
        self.assertEqual(self.page.evaluate('calls'), ['interfaces','scan','probe','scan'])

    def test_singular_and_empty_keep_verified_selection_and_preference(self):
        self.discover([A,A])
        expect(self.header).to_have_text('Found 1 device. Choose a device.')
        self.choose(A)
        pref = self.page.evaluate('k=>localStorage.getItem(k)', PREF)
        for devices, message in [([B], 'Found 1 device.'), ([], 'No replies. Try another interface or probe an address directly.')]:
            self.discover(devices)
            expect(self.header).to_have_text(message)
            expect(self.menu).to_have_value(A['ipAddress'])
            expect(self.power).to_be_enabled()
            expect(self.rows).to_have_count(2)
            self.assertEqual(self.page.evaluate('k=>localStorage.getItem(k)', PREF), pref)
        self.assertEqual(self.page.evaluate('calls'), ['interfaces','scan','probe','scan','scan'])

    def test_late_scan_cannot_replace_newer_selection_failure(self):
        self.discover([A,B]); self.choose(A)
        pref = self.page.evaluate('k=>localStorage.getItem(k)', PREF)
        self.scan.click()
        self.menu.select_option(B['ipAddress'])
        self.reply('probe', {'ok':False,'error':'Fixture offline'})
        expect(self.header).to_have_text('Could not connect to Shelf.')
        self.reply('scan', {'devices':[A,B]})
        expect(self.scan).to_be_enabled()
        expect(self.header).to_have_text('Could not connect to Shelf.', timeout=1000)
        expect(self.menu).to_have_value(B['ipAddress'])
        expect(self.power).to_be_disabled()
        self.assertEqual(self.page.evaluate('k=>localStorage.getItem(k)', PREF), pref)
        self.assertEqual(self.page.evaluate('calls'), ['interfaces','scan','probe','scan','probe'])

    def test_scan_during_pending_selection_preserves_checking_status(self):
        self.discover([A]); self.menu.select_option(A['ipAddress'])
        expect(self.header).to_have_text('Checking Desk…')
        self.discover([A,B])
        expect(self.rows).to_have_count(2)
        expect(self.header).to_have_text('Checking Desk…', timeout=1000)
        expect(self.power).to_be_disabled()
        self.reply('probe', {'device':A, 'controlSelection':'fixture-selection'})
        # Identity confirmed the target; neither the scan nor this probe reported a mode.
        expect(self.header).to_have_text('Desk connected · mode check unavailable.')
        expect(self.page.locator('#selection-mode')).to_have_text('Mode not reported')
        expect(self.menu).to_have_value(A['ipAddress'])
        expect(self.power).to_be_enabled()
        self.assertEqual(self.page.evaluate('calls'), ['interfaces','scan','probe','scan'])


if __name__ == '__main__':
    unittest.main()
