"""Fully intercepted Windows first-run fixtures. No OS or cube requests."""
import runpy
from pathlib import Path
import unittest
from playwright.sync_api import expect

fixture = runpy.run_path(str(Path(__file__).with_name('setup-wizard-ui-test.py')))
AP = fixture['AP']

class EarlyAP(fixture['Wizard']):
    def setUp(self):
        super().setUp()
        self.responses['setup/capabilities'] = {'enabled':True,'winAPPreflight':True,'winAPPrepare':True}

    def test_first_run_checks_home_wifi_before_instructions_then_independently_checks_ap(self):
        held=[]
        self.responses['setup/ap-preflight']=held.append
        self.responses['setup/ap-prepare']={'ready':False}
        self.open();self.button('Set up a new Tittle').click()
        self.assertEqual([c[0] for c in self.calls],['setup/capabilities'])
        with self.p.expect_request('**/ap-preflight',timeout=1500):
            self.button(AP).evaluate('(b)=>{b.click();b.click()}')
        d=self.p.get_by_role('dialog'); expect(d).not_to_contain_text('Tittle-AP');expect(d).not_to_contain_text('purple');expect(d.locator('input')).to_have_count(0)
        expect(d).to_contain_text('leave Public unchecked');expect(self.button('Continue')).to_have_count(0)
        self.assertEqual(len(held),1);held[0].fulfill(json={'ready':True,'profile':'Private','reason':'checked'})
        expect(d).to_contain_text('opened and closed');self.button('Continue').click();expect(d).to_contain_text('manually connect to Tittle-AP')
        self.button('Continue').click();expect(d.get_by_role('status')).to_contain_text('Could not prepare');expect(d.locator('input')).to_have_count(0)
        self.responses['setup/ap-prepare']={'ready':True};self.button('Continue').click();expect(self.p.get_by_label('Wi-Fi password')).to_be_visible()
        self.assertEqual(self.calls[1:],[('setup/'+op,'POST',{},{}) for op in ['ap-preflight','ap-prepare','ap-prepare']])

    def test_public_unknown_no_wifi_busy_and_explicit_skip(self):
        self.responses['setup/ap-preflight']={'ready':False,'profile':'Public','reason':'profile'};self.pick(AP)
        d=self.p.get_by_role('dialog');expect(d.get_by_role('status')).to_contain_text('Public');expect(d).not_to_contain_text('Tittle-AP')
        for profile,reason,text in [('unknown','no-wifi','No connected'),('unknown','profile','not verify'),('Private','port-busy','already in use')]:
            self.responses['setup/ap-preflight']={'ready':False,'profile':profile,'reason':reason};self.button('Retry').click();expect(d.get_by_role('status')).to_contain_text(text)
        expect(self.button('Continue without early check')).to_have_count(0)
        self.responses['setup/ap-preflight']={'ready':False,'profile':'unknown','reason':'no-wifi'};self.button('Retry').click()
        self.button('Continue without early check').click();expect(d).to_contain_text('Tittle-AP');expect(d.locator('input')).to_have_count(0)
        self.assertTrue(all(c[0]=='setup/ap-preflight' for c in self.calls[1:]))

    def test_cancel_reopen_does_not_advance_from_stale_success(self):
        held=[];self.responses['setup/ap-preflight']=held.append;self.pick(AP);d=self.p.get_by_role('dialog');expect(d).to_contain_text('Windows')
        self.button('Cancel').click();self.button('Set up a new Tittle').click();self.assertEqual(len(held),1)
        self.responses['setup/ap-preflight']={'ready':False,'profile':'Public','reason':'profile'};self.button(AP).click()
        held[0].fulfill(json={'ready':True,'profile':'Private','reason':'checked'});expect(d.get_by_role('status')).to_contain_text('Public');expect(self.button('Continue')).to_have_count(0)
        self.assertEqual(len(self.calls),3)

def load_tests(loader, tests, pattern):
    return unittest.TestSuite(EarlyAP(k) for k in vars(EarlyAP) if k.startswith('test_'))

if __name__=='__main__':
    unittest.main()
