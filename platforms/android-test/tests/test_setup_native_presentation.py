"""Native presentation contracts. Never construct a wizard or run setup."""
from pathlib import Path
import unittest

SRC = Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'

def source(name):
    return (SRC/(name+'.java')).read_text('utf-8')

screen = source('SetupScreen')
smart = source('SmartSetupActivity')
ap = source('ApSetupActivity')


class NativePresentation(unittest.TestCase):
    def test_wifi_first_and_explicit_connect(self):
        for ui in (smart, ap):
            self.assertTrue('step(1);title("Your Wi-Fi")' in ui)
            first, rest = ui.split('private void prepare(', 1)
            prepare, connect = rest.split('button("Connect",', 1)
            self.assertLess(first.index('input("Wi-Fi name (SSID)",false)'), first.index('input("Wi-Fi password",true)'))
            self.assertLess(first.index('warning();'), first.index('button("Continue",'))
            self.assertIn('button("Check Wi-Fi",', first)
            self.assertIn('step(%d);title("Prepare your Tittle")' % (3 if ui==smart else 2), prepare)
            self.assertNotIn('"Back"', ui)
            self.assertNotIn('"Back"', screen)
            self.assertIn('button("Cancel",this::finish)', rest.split('\n    }',1)[0])
            self.assertIn('5 seconds', prepare)
            self.assertIn('white waterfall animation', prepare)
            if ui == smart:
                self.assertNotIn('summary(draftSsid,edit)',prepare)
                self.assertIn('Home Wi-Fi', prepare)
                self.assertNotIn('accessPoint(wifi',prepare)
                self.assertIn('step(4);busy("Connecting to your Tittle',connect)
                self.assertIn('step(5);title(receipt.heading)',connect)
                self.assertIn('instanceof SmartSetupActivity?5:6',screen)
                self.assertNotIn('button("Edit"',prepare)
            else:
                self.assertNotIn('summary(',prepare)
                self.assertNotIn('this::yourWifi',prepare)
                self.assertNotIn('"Edit"',ui)
                self.assertIn('summary(home);',connect)
                self.assertIn('button("Cancel",this::finish)',connect.split('private void connectionGuide()')[0])
            self.assertNotRegex(first + prepare, r'run[.]send[(]|new (Smart|Ap)Provision[(]')
            self.assertEqual(ui.count('run.send('), 1)
            self.assertIn('!hasWindowFocus()', connect.split('new Thread(')[0])
            self.assertIn('!draftLive()', connect.split('new Thread(')[0])
            self.assertLess(connect.index('clearDraft();'), connect.index('run.send('))
            self.assertNotRegex(ui, r'(?i)Hyper-V|\bVPN\b|blinking|SharedPreferences|putExtra[(]')
        self.assertIn('Turn on your Tittle.', smart)
        self.assertEqual(smart.count('warning();'), 2)
        self.assertNotIn('button("Edit",', screen)
        self.assertIn('Enter your 2.4 GHz home Wi-Fi details first"', ap)
        self.assertEqual(ap.count('warning();'), 1)
        prepare = ap.split('private void prepare(', 1)[1].split('button("Connect",', 1)[0]
        sequence = ['5 seconds', '3 seconds', 'yellow waterfall animation', 'Open Wi-Fi settings',
                    'ApWifiLink.check(', 'step(3);title("Connect your Tittle")', 'details("Tittle-AP",', 'final int formEpoch=epoch;']
        self.assertEqual(sorted(sequence, key=prepare.index), sequence)
        self.assertNotIn('input(', prepare)
        self.assertNotRegex(source('ApNetworkCheck'), r'"[^"\n]*\bVPN\b')
        for method, phase in [('Smart', '5 of 5'), ('AP', '6 of 6')]:
            self.assertIn(method+' setup · '+phase, source('StudioActivity'))

    def test_draft_is_bounded_and_not_a_receipt(self):
        self.assertTrue('DRAFT_MS=300_000' in screen)
        self.assertEqual(screen.count('draftDeadline=SystemClock.elapsedRealtime()+DRAFT_MS'), 1)
        self.assertIn('if(draftDeadline!=0)return;', screen)
        self.assertIn('SystemClock.elapsedRealtime()>=draftDeadline', screen)
        self.assertIn('removeCallbacks(expireDraft)', screen)
        self.assertIn('Arrays.fill(draftSecret', screen)
        self.assertIn('if(drafting())panel.removeAllViews();', screen)
        self.assertIn('if(name!=null){name.setText("");name=null;}',ap)
        self.assertIn('if(!draftLive())return;',ap.split('void yourWifi()')[1].split('step(1)',1)[0])
        self.assertIn('if(!draftLive())return;',smart.split('void form(')[1].split('step(1)',1)[0])
        self.assertIn('clearDraft();super.finish()', screen)
        self.assertIn('clearDraft();super.onDestroy()', screen)
        for ui in (smart, ap):
            saved = ui.split('void onSaveInstanceState(',1)[1].split('\n    }',1)[0]
            self.assertNotRegex(saved, r'(?i)draft|secret|password|ssid|pendingCheck')
            self.assertNotRegex(ui, r'(?:record|observed|blocked)\([^;]*(?:draft|pass|secret|[.]getText)')
        self.assertNotIn('getBoolean("pendingCheck")',ap)
        self.assertIn('if(!draftLive())return;',ap.split('void onResume()')[1])

    def test_method_and_in_progress_states(self):
        title = screen.split('final void title(', 1)[1].split('final TextView text', 1)[0]
        for label in ('"Smart setup"', '"AP setup"', 'setAccessibilityHeading(true)', 'setAccessibilityPaneTitle'):
            self.assertIn(label, title)
        self.assertIn('new ProgressBar(', screen)
        self.assertIn('setIndeterminate(true)', screen)
        for ui in (smart, ap):
            for stage in ('Checking Wi-Fi…', 'Connecting to your Tittle…', 'Finishing setup…'):
                self.assertIn('busy("'+stage+'")', ui)
            self.assertNotIn('busy("Get ready")', ui)
            self.assertIn('button("Cancel",run::cancel)', ui)
        self.assertIn('clearPassword();panel.removeAllViews()', title)

    def test_network_details_are_grouped_and_accessible(self):
        self.assertIn('details(wifi.ssid,', smart)
        self.assertIn('details("Tittle-AP",', ap)
        card = screen.split('final void details(',1)[1].split('final boolean complete',1)[0]
        for token in ('setBackground(', 'View.GONE', 'View.VISIBLE', 'setContentDescription(',
                      'Hide network details', 'Show network details', 'setFilterTouchesWhenObscured(true)'):
            self.assertIn(token, card)
        self.assertNotRegex(card, r'password|secret|\.send\(|SetupLog|\.getText\(')
        self.assertIn('if(v.getParent()==panel', screen)

    def test_phase_labels_have_no_setup_authority(self):
        cue = screen.split('final void waterfall(',1)[1].split('final void warning()',1)[0]
        for token in ('setPhaseListener', '"Blue"', '"Orange"', '"Purple"', 'setStroke(', 'measureText(', '180'):
            self.assertIn(token, cue)
        self.assertNotRegex(cue, r'Provision|Activity|onClick|finish[(]|\.send[(]|SetupLog|postDelayed')
        self.assertNotIn('Blue   →   Orange   →   Purple', ap)
        watch = ap.split('if(run.mayHandoff(outcome))',1)[1].split('private void returnHome',1)[0]
        self.assertIn('button("Continue",this::returnHome)', watch)
        self.assertNotIn('wifiSettings', watch)
        self.assertIn('on your Tittle, choose Continue', watch)

    def test_recovery_distinguishes_a_moving_waterfall_from_a_solid_light(self):
        receipt = source('ApProvision').split('String guidance(',1)[1].split('private Receipt.Details',1)[0]
        question = ap.split('private void purpleQuestion(',1)[1].split('private void result(',1)[0]
        self.assertNotRegex(ap + receipt, r'(?i)blinking|purple to go out|purple goes out')
        for token in ('purple waterfall animation', 'solid purple', 'Not yet', 'Yes, finish setup',
                      'Stay connected to Tittle-AP', 'run.awaitingPurple()', '!hasWindowFocus()'):
            self.assertIn(token, question)
        self.assertEqual(question.count('run.purple();'), 1)
        self.assertNotIn('waterfall("purple")', question)
        self.assertIn('blue waterfall', receipt)
        self.assertIn('AP finish acknowledged.', receipt)

    def test_width_is_measured_again_after_rotation_without_recreating_the_form(self):
        manifest = (SRC.parents[3]/'AndroidManifest.xml').read_text('utf-8')
        self.assertIn('orientation|screenSize', manifest)
        self.assertNotIn('getConfiguration().screenWidthDp', screen)
        # A layout listener runs after child placement. Changing padding there clips
        # the initial frame on tablets and reuses the previous width after rotation.
        panel = screen.split('panel=new LinearLayout(this)',1)[1].split('scroll.addView(panel',1)[0]
        self.assertNotIn('addOnLayoutChangeListener', panel)
        self.assertIn('void onMeasure(',panel)
        measure = panel.split('void onMeasure(',1)[1]
        self.assertIn('MeasureSpec.getSize(widthSpec)',measure)
        self.assertIn('dp(480)',measure)
        self.assertIn('dp(20)',measure)
        self.assertLess(measure.index('setPadding('),measure.index('super.onMeasure('))
        self.assertNotRegex(panel,r'clearPassword|removeAllViews|title[(]|finish[(]')
        self.assertIn('scroll.setFillViewport(true)',screen)
        self.assertIn('scroll.addView(panel,new ScrollView.LayoutParams(-1,-2))',screen)
        self.assertIn('v.setPadding(b.left,b.top,b.right,b.bottom)',screen)


if __name__ == '__main__':
    unittest.main()
