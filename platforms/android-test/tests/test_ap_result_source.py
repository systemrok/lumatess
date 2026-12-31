"""AP receipt source contracts only; no Activity, setup flow or transport execution."""
from pathlib import Path
import re
import unittest

SRC = Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview'
AP = (SRC / 'ApSetupActivity.java').read_text(encoding='utf-8')
PROVISION = (SRC / 'ApProvision.java').read_text(encoding='utf-8')


class ApResultSource(unittest.TestCase):
    def test_all_settings_shortcuts_have_manual_fallbacks(self):
        self.assertEqual(AP.count('startActivity('), 1)
        for action in ('WIFI_SETTINGS', 'APPLICATION_DETAILS_SETTINGS', 'LOCATION_SOURCE_SETTINGS'):
            self.assertIn('openSettings(new Intent(Settings.ACTION_' + action, AP)
        self.assertIn('catch(android.content.ActivityNotFoundException | SecurityException', AP)
        self.assertIn('manually, then return to Lumatess.', AP)

    def test_focused_purple_and_legacy_home_source(self):
        purple=AP.split('button("Yes, finish setup",()->{',1)[1].split('run.purple();',1)[0]
        self.assertIn('!hasWindowFocus()',purple)
        self.assertGreaterEqual(AP.count('obs.current(home,true)'),2)
        observation=(SRC/'ApWifiObservation.java').read_text(encoding='utf-8')
        current=observation.split('Radio current(',1)[1].split('return new Radio(',1)[0]
        self.assertIn('if(defaultOnly && ip!=null)',current)
        self.assertIn('WifiPeer.source(WifiPeer.link(cm,n))',current)
        self.assertIn('ApLinkProof.matchesIp(source,ip)',current)
        self.assertIn('Reason.SOURCE_MISMATCH',current)

    def test_save_only_pending_flags_and_result_code(self):
        save = AP.split('void onSaveInstanceState(', 1)[1].split('\n    }', 1)[0]
        self.assertEqual(re.findall(r'state\.(put\w+\([^;]+\));', save), [
            'putBoolean("apPending",job!=null&&saved==null)',
            'putString("apReceipt",saved.code())'])
        self.assertIn('completed=run.terminal(outcome)',AP)
        self.assertIn('terminal!=null?terminal:completed',AP)
        self.assertNotRegex(AP, r'getSharedPreferences|putExtra\(|getPreferences\(')
        self.assertIn('terminal=completed', AP)
        self.assertIn('run.receipt(outcome)', AP)

    def test_stale_pending_or_unknown_is_not_a_claim_of_interruption(self):
        create = AP.split('void onCreate(', 1)[1].split('void onSaveInstanceState(', 1)[0]
        self.assertIn('getLastNonConfigurationInstance()', create)
        self.assertIn('onRetainNonConfigurationInstance(){return savedReceipt();}', AP)
        self.assertIn('getBoolean("apPending")', create)
        self.assertIn('getBoolean("submitted")', create)  # old saved states
        self.assertIn('ApProvision.Receipt.UNKNOWN', create)
        self.assertNotIn('Previous AP setup interrupted', AP)
        self.assertIn('A later result may have been shown', PROVISION)
        self.assertNotRegex(create, r'watchHome\(|\.send\(|\.purple\(|\bcheck\(|\bform\(|WifiDiscovery')
        self.assertIn('Settings → Discover', create)
        self.assertIn('if(home==null)return;', AP)
        self.assertLess(AP.index('obs.current(home,true),()->stopped(gen)'), AP.index('WifiDiscovery.discoverForRecovery('))
        self.assertIn('if(job!=null)job.cancel()', AP)
        self.assertEqual(AP.count('.send('), 1)

    def test_typed_receipt_separates_first_reply_join_and_finish(self):
        self.assertIn('static final class Receipt', PROVISION)
        receipt = PROVISION.split('static final class Receipt', 1)[1].split('\n    }', 1)[0]
        for label in ('enum Details', 'enum Join', 'enum Finish', 'cancelled',
                      'Details.valueOf(', 'Join.valueOf(', 'Finish.valueOf(',
                      'return UNKNOWN', 'AP finish acknowledged.', 'AP finish attempted',
                      'AP finish was not sent.', 'Wait cancelled.'):
            self.assertIn(label, receipt)
        self.assertNotRegex(receipt, r'\b(?:ssid|homeDeadline|link|job|Socket|Intent)\b|setup complete')
        self.assertIn('finishAttempted&&"finish-acknowledged".equals(outcome)', PROVISION)
        self.assertIn('finish!=Finish.NOT_SENT', receipt)
        self.assertIn('join==Join.NONE', receipt)
        self.assertIn('details==Details.UNEXPECTED', receipt)


if __name__ == '__main__':
    unittest.main()
