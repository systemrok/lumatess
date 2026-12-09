"""Standalone, fully intercepted browser fixtures: python tools/setup-smart-early-ui-test.py"""
from pathlib import Path
import runpy
import unittest
from playwright.sync_api import expect

fixture = runpy.run_path(str(Path(__file__).with_name('setup-wizard-ui-test.py')))
SMART = fixture['SMART']


class EarlyAdapters(fixture['Wizard']):
    def test_receiver_check_is_selected_once_before_password_and_can_retry(self):
        pending = []
        self.responses['setup/capabilities'] = {'enabled': True, 'smartReceiverCheck': True}
        self.responses['setup/smart-networks'] = {'networks':[self.association(), self.association('2')]}
        self.responses['setup/smart-prepare'] = pending.append
        self.pick(SMART)
        self.button('Continue').click()
        expect(self.p.get_by_role('dialog')).to_contain_text('Private')
        self.p.get_by_role('combobox').select_option('sender/2')
        self.assertNotIn('setup/smart-prepare', [c[0] for c in self.calls])
        self.button('Continue').evaluate('(b) => {b.click(); b.click()}')
        expect(self.button('Continue')).to_be_disabled()
        expect(self.p.get_by_label('Wi-Fi password')).to_have_count(0)
        self.assertEqual(self.calls[-1], ('setup/smart-prepare','POST',{'choice':'sender/2'},{}))
        self.assertEqual(len(pending), 1)
        pending.pop().fulfill(json={'ready': False})
        expect(self.button('Continue')).to_be_enabled()
        expect(self.p.get_by_role('status')).to_contain_text('Private')
        expect(self.p.get_by_label('Wi-Fi password')).to_have_count(0)
        self.responses['setup/smart-prepare'] = {'ready': True}
        self.button('Continue').click()
        expect(self.p.get_by_label('Wi-Fi password')).to_be_visible()
        self.assertNotIn('setup/start', [c[0] for c in self.calls])

    def test_leaving_held_receiver_check_does_not_reopen_password_page(self):
        pending = []
        self.responses['setup/capabilities'] = {'enabled': True, 'smartReceiverCheck': True}
        self.responses['setup/smart-networks'] = {'networks':[self.association()]}
        self.responses['setup/smart-prepare'] = pending.append
        self.pick(SMART)
        self.button('Continue').click()
        with self.p.expect_request('**/smart-prepare', timeout=1500):
            self.button('Continue').click()
        self.button('Back').click()
        pending[0].fulfill(json={'ready':True})
        expect(self.p.get_by_role('dialog')).to_contain_text('5 seconds')
        expect(self.p.get_by_label('Wi-Fi password')).to_have_count(0)

    def test_failed_prefetch_retries_once_and_check_can_be_skipped_explicitly(self):
        self.responses['setup/capabilities'] = {'enabled': True, 'smartReceiverCheck': True}
        self.responses['setup/smart-networks'] = None
        self.responses['setup/smart-prepare'] = {'ready':False}
        self.pick(SMART)
        self.button('Continue').click()
        expect(self.button('Retry')).to_be_visible()
        self.assertEqual(sum(c[0]=='setup/smart-networks' for c in self.calls), 1)
        self.responses['setup/smart-networks'] = {'networks':[self.association()]}
        self.button('Retry').click()
        self.button('Continue').click()
        expect(self.p.get_by_label('Wi-Fi password')).to_have_count(0)
        self.button('Continue without receiver check').click()
        expect(self.p.get_by_label('Wi-Fi password')).to_be_visible()
        self.assertEqual([c[0] for c in self.calls], ['setup/capabilities','setup/smart-networks','setup/smart-networks','setup/smart-prepare'])

    def test_early_inventory_is_single_flight_and_refreshes_after_reopen(self):
        pending = []
        self.responses['setup/smart-networks'] = pending.append
        self.open()
        self.button('Set up a Tittle').click()
        self.assertEqual([c[0] for c in self.calls], ['setup/capabilities'])
        with self.p.expect_request('**/smart-networks', timeout=1500):
            self.button(SMART).click()
        self.button('Continue').click()
        expect(self.button('Continue')).to_be_disabled()
        self.button('Back').click()
        self.button('Continue').click()
        self.assertEqual(len(pending), 1)
        self.button('Cancel').click()
        self.responses['setup/smart-networks'] = {'networks': [self.association('2')]}
        self.button('Set up a Tittle').click()
        self.button(SMART).click()
        self.button('Continue').click()
        expect(self.p.get_by_role('combobox')).to_have_value('sender/2')
        pending[0].fulfill(json={'networks': [self.association()]})
        expect(self.p.get_by_role('combobox')).to_have_value('sender/2')
        self.assertEqual(sum(c[0]=='setup/smart-networks' for c in self.calls), 2)


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(EarlyAdapters(k) for k in vars(EarlyAdapters) if k.startswith('test_'))


if __name__ == '__main__':
    unittest.main()
