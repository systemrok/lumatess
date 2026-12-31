"""Native receipt source contracts only. Never start an Activity, wizard or build."""
from pathlib import Path
import re
import unittest


SOURCE = Path(__file__).resolve().parents[1] / 'src/local/lumatess/preview/StudioActivity.java'
HOST = SOURCE.read_text(encoding='utf-8')
RECEIPT = HOST.split('private void showReceipt(', 1)[1].split('\n    }', 1)[0]


class SetupReceiptUI(unittest.TestCase):
    def test_setup_and_first_light_have_separate_evidence(self):
        self.assertIn('if("ok".equals(status) && !run.acknowledged)status="stale";', HOST)
        self.assertIn('showReceipt(run,run.attempted?"lamp-unconfirmed":"stale")', HOST)
        self.assertIn('showReceipt(null,"stale")', HOST)
        self.assertIn('boolean success=run!=null && "ok".equals(status) && run.acknowledged;', RECEIPT)
        self.assertRegex(RECEIPT, r'if\(success\)\s*\{[^{}]*"✓"[^{}]*IMPORTANT_FOR_ACCESSIBILITY_NO\);')
        self.assertIn('else if(success)message="Your Tittle should now glow green.";', RECEIPT)
        self.assertEqual(RECEIPT.count('green'), 1)
        # Saved outcomes may get artwork; only a verified green ACK earns the title.
        saved = re.search(r'boolean saved=(.*?);', RECEIPT, re.S)
        if saved is None:
            raise AssertionError("Missing saved state")
        self.assertEqual(re.findall(r'"([^"]+)"\.equals\(status\)', saved[1]),
                         ['select-failed', 'lamp-not-sent', 'lamp-unconfirmed'])
        self.assertIn('success ||', saved[1])
        self.assertIn('status==null?"Finishing setup…":success?"Setup complete":"Setup confirmed"', RECEIPT)
        for status, detail in [('save-failed', 'Use Discover in Settings to add it. Don’t repeat setup.'),
                               ('select-failed', 'Your Tittle is saved but couldn’t be selected. No Lamp command was sent. Use Probe and select in Settings.'),
                               ('lamp-not-sent', 'before the Lamp command was sent.'),
                               ('lamp-unconfirmed', 'wasn’t confirmed. Check your Tittle. Nothing was resent.')]:
            self.assertRegex(RECEIPT, rf'case "{status}":message="[^"]*{re.escape(detail)}";break;')
        self.assertIn('default:message="The connection check didn’t finish. Check your Tittle in Settings. Don’t repeat setup.";', RECEIPT)
        self.assertIn('setAccessibilityHeading(true)', RECEIPT)
        self.assertIn('setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE)', RECEIPT)

    def test_manual_smart_receipt_shows_verified_identity_without_restoring_it(self):
        smart = SOURCE.with_name('SmartSetupActivity.java').read_text(encoding='utf-8')
        self.assertIn('result(receipt,run.verified());', smart)
        self.assertIn('result(outcome,null)', smart)
        result = smart.split('private void result(',1)[1].split('@Override',1)[0]
        self.assertIn('if(device!=null)',result)
        for field in ('name','address','mac','firmware'):
            self.assertIn('device.'+field,result)
        self.assertNotRegex(result,r'complete\(|\.send\(|\.publish\(')

    def test_verified_identity_is_one_wrapping_card(self):
        self.assertRegex(RECEIPT, r'if\(run!=null\)\s*\{\s*SmartPolicy.Device d=run.device;\s*LinearLayout details=')
        self.assertIn('details.setBackground(surface(PAPER))', RECEIPT)
        self.assertIn('card.addView(details', RECEIPT)
        self.assertEqual(re.findall(r'detail\(details,"([^"]+)",d\.(\w+)', RECEIPT),
                         [('Tittle name', 'name'), ('IP address', 'address'),
                          ('MAC address', 'mac'), ('Firmware', 'firmware')])
        row = HOST.split('private void detail(', 1)[-1].split('private void showReceipt(', 1)[0]
        self.assertIn('row.setScreenReaderFocusable(true)', row)
        self.assertIn('details.addView(row', row)
        self.assertNotRegex(row, r'setSingleLine|setEllipsize|setMaxLines')
        self.assertIn('setCornerRadius(dp(14))', HOST)
        self.assertIn('setStroke(dp(1),LINE)', HOST)
        for color in ('9cebd9', '10171c', '172025', 'a6b8bb', 'edf2f0', '354449'):
            self.assertIn('0xff' + color, HOST)

    def test_only_finishing_has_a_named_indeterminate_progress_bar(self):
        self.assertEqual(RECEIPT.count('new ProgressBar('), 1)
        busy = re.search(r'if\(status==null\)\s*\{([^{}]*new ProgressBar\([^{}]+)\}', RECEIPT)
        if busy is None:
            raise AssertionError("Missing busy state")
        self.assertLess(RECEIPT.index('card.removeAllViews()'), busy.start())
        self.assertIn('setIndeterminate(true)', busy[1])
        self.assertIn('setContentDescription(title)', busy[1])
        self.assertIn('card.addView(progress', busy[1])
        self.assertNotRegex(busy[1], r'setVisibility|setProgress\(')
        self.assertIn('if(status==null)message="Your Tittle confirmed setup. Please wait.";', RECEIPT)

    def test_scrollable_actions_keep_cancellation_and_done_guards(self):
        self.assertIn('cover=new ScrollView(this)', RECEIPT)
        self.assertIn('cover.addView(card)', RECEIPT)
        self.assertIn('cover.setOnApplyWindowInsetsListener', RECEIPT)
        self.assertIn('cover.scrollTo(0,0)', RECEIPT)
        self.assertIn('heading.requestFocus()', RECEIPT)
        self.assertIn('action.setMinHeight(dp(50))', RECEIPT)
        self.assertIn('action.setText(status==null?"Cancel":"Done")', RECEIPT)
        self.assertIn('action.setFilterTouchesWhenObscured(true)', RECEIPT)
        self.assertIn('if(action.getParent()==card){if(status==null)cancelCompletion();else done();}', RECEIPT)
        self.assertIn('card.addView(action', RECEIPT)
        self.assertIn('if(cover!=null){if(completion!=null)cancelCompletion();else done();return;}', HOST)
        self.assertNotRegex(RECEIPT, r'\.record\(|evaluateJavascript|\.prepare\(|\.light\(|\.send\(')

    def test_followup_warnings_stand_out_without_a_success_cue(self):
        warning = re.search(r'if\(status!=null && !success\)\s*\{([^{}]+)\}', RECEIPT)
        if warning is None:
            raise AssertionError("Missing warning state")
        self.assertIn('note.setBackground(surface(PAPER))', warning[1])
        self.assertIn('note.setTypeface(android.graphics.Typeface.DEFAULT_BOLD)', warning[1])
        self.assertIn('note.setText(message)', RECEIPT)
        self.assertEqual(RECEIPT.count('"✓"'), 1)


if __name__ == '__main__':
    unittest.main()
