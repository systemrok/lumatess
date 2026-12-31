"""Mounted wizard → real session and sender, with all cube I/O in memory."""
import json
from pathlib import Path
import runpy
import subprocess
import unittest
from playwright.sync_api import expect

fixture = runpy.run_path(str(Path(__file__).with_name('setup-wizard-ui-test.py')))


class Handoff(fixture['Wizard']):
    def begin(self, scenario):
        proc = subprocess.Popen(['node', 'test/fixtures/ap-handoff-session.mjs', scenario], cwd=fixture['ROOT'],
                                text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        def cleanup():
            proc.stdin.close(); proc.wait(timeout=5); proc.stdout.close()
        self.addCleanup(cleanup)
        def request(action, body=None):
            proc.stdin.write(json.dumps(dict(action=action, body=body))+'\n'); proc.stdin.flush()
            return json.loads(proc.stdout.readline())
        self.counts = lambda: request('counts')
        self.fin_connects = lambda: request('connects')
        for action in ['start','status','ap-find','ap-purple']:
            self.responses['setup/'+action] = lambda route, a=action: route.fulfill(json=request(a,
                route.request.post_data_json or {'id':route.request.url.split('id=')[-1]}))
        self.responses['setup/capabilities']={'enabled':True,'winAPPrepare':True}
        self.responses['setup/ap-prepare']={'ready':True}
        self.ap_details(); self.button('Send Wi-Fi credentials').click()
        return self.p.get_by_role('dialog')

    def check_wait(self, scenario, receipt, writes):
        dialog=self.begin(scenario)
        expect(dialog).to_contain_text(receipt, ignore_case=True)
        self.assertEqual(self.counts(), {'writes':writes,'searches':0}, dialog.inner_text())
        self.assertEqual(self.fin_connects(),1)
        self.button('Still blinking purple').click()
        expect(dialog.get_by_role('status')).to_contain_text('Tittle-AP')
        expect(dialog).not_to_contain_text('No Tittle found')
        self.button('Close').click(); self.button('Set up a new Tittle').click(); self.button('Resume AP setup').click()
        expect(dialog.get_by_role('status')).to_contain_text('Tittle-AP')
        self.assertEqual(self.counts(), {'writes':writes,'searches':0})
        button='Purple stopped' if scenario=='ack' else 'Search home Wi-Fi instead'
        self.button(button).evaluate('(b)=>{b.click();b.click()}')
        expect(dialog.get_by_role('status')).to_have_text('No Tittle found on home Wi-Fi.')
        self.assertEqual(self.counts(), {'writes':writes,'searches':1})
        expect(dialog).to_contain_text(receipt, ignore_case=True)
        self.button('Check setup light').click()
        expect(self.button('Still blinking purple')).to_be_visible()
        self.assertEqual(self.counts(), {'writes':writes,'searches':1})

    def test_ack_is_not_an_observation(self):
        self.check_wait('ack','acknowledged',[7,9])

    def test_unconfirmed_finish_never_repeats(self):
        self.check_wait('unconfirmed','No completion reply',[7,9])

    def test_refused_binding_did_not_send_finish(self):
        self.check_wait('not-sent','was not sent',[7])

    def test_manual_confirmation_without_report_is_one_shot(self):
        dialog=self.begin('manual')
        self.button('Not yet').click();self.assertEqual(self.counts(), {'writes':[7],'searches':0})
        self.button('Yes, finish setup').evaluate('(b)=>{b.click();b.click()}')
        expect(dialog).to_contain_text('acknowledged');self.button('Still blinking purple').click()
        self.assertEqual(self.counts(), {'writes':[7,9],'searches':0})
        self.assertEqual(sum(c[0]=='setup/ap-purple' for c in self.calls),1)

    def test_expired_manual_window_cannot_be_rearmed_by_an_led_observation(self):
        dialog=self.begin('expired');expect(dialog).to_contain_text('was not sent')
        self.button('Still blinking purple').click()
        expect(self.button('Yes, finish setup')).to_have_count(0)
        self.button('Search home Wi-Fi instead').click();expect(self.button('Search again')).to_be_visible()
        self.assertEqual(self.counts(),{'writes':[7],'searches':1});self.assertEqual(self.fin_connects(),0)

    def test_report_without_initial_ack_releases_config_connection_before_fin(self):
        dialog=self.begin('report-first')
        expect(dialog).to_contain_text('acknowledged')
        self.assertEqual(self.counts(), {'writes':[7,9],'searches':0})

    def test_windows_native_route_checks_do_not_consume_the_fin_reply_budget(self):
        dialog=self.begin('slow-checks')
        expect(dialog).to_contain_text('acknowledged', timeout=10000)
        self.assertEqual(self.counts(), {'writes':[7,9],'searches':0})


    def test_refused_connection_before_write_allows_one_rechecked_connection(self):
        dialog=self.begin('refused-once')
        expect(dialog).to_contain_text('acknowledged')
        self.assertEqual(self.counts(),{'writes':[7,9],'searches':0});self.assertEqual(self.fin_connects(),2)

    def test_second_refusal_ends_without_fin(self):
        dialog=self.begin('refused-twice');expect(dialog).to_contain_text('was not sent')
        self.assertEqual(self.counts(),{'writes':[7],'searches':0});self.assertEqual(self.fin_connects(),2)

    def test_refused_connection_then_changed_route_never_reconnects(self):
        dialog=self.begin('refused-moved');expect(dialog).to_contain_text('was not sent')
        self.assertEqual(self.counts(),{'writes':[7],'searches':0});self.assertEqual(self.fin_connects(),1)

    def test_lost_local_status_resumes_same_job_without_replay(self):
        dialog=self.begin('ack'); real_status=self.responses['setup/status'];self.responses['setup/status']=None
        expect(dialog.get_by_role('status')).to_contain_text('unknown')
        expect(dialog).not_to_contain_text('Rejoin your home Wi-Fi.')
        self.button('Close').click();self.button('Set up a new Tittle').click();self.button('Resume AP setup').click()
        self.responses['setup/status']=real_status
        self.button('Check setup status').evaluate('(b)=>{b.click();b.click()}')
        expect(dialog).to_contain_text('acknowledged')
        self.assertEqual(self.counts(),{'writes':[7,9],'searches':0})
        self.assertEqual(sum(c[0]=='setup/status' for c in self.calls),2)


    def test_recovered_terminal_status_replaces_the_old_unknown_result(self):
        dialog=self.begin('ack'); self.responses['setup/status']=None
        expect(dialog.get_by_role('status')).to_contain_text('unknown')
        job_id=next(c[3]['id'][0] for c in self.calls if c[0]=='setup/status')
        self.responses['setup/status']={'state':'failed','id':job_id}
        self.button('Check setup status').click();expect(dialog.get_by_role('status')).to_contain_text('failed')
        self.button('Done').click(); self.button('Set up a new Tittle').click()
        expect(self.button('Resume AP setup')).to_have_count(0)
        self.assertEqual(self.counts(),{'writes':[7,9],'searches':0})


def load_tests(loader, tests, pattern):
    return unittest.TestSuite(Handoff(n) for n in Handoff.__dict__ if n.startswith('test_'))

if __name__=='__main__': unittest.main(verbosity=2)
