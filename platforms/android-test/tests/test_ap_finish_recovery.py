"""Decision and wiring only: never start an Activity, open a socket or transmit."""
import os, subprocess, tempfile, unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'src/local/lumatess/preview'

def java(name):
    return (SRC/(name+'.java')).read_text(encoding='utf8')

class Recovery(unittest.TestCase):
    def test_no_reply_is_not_a_finish_ack_or_permission_to_resend(self):
        self.assertTrue('boolean mayCheckHome(' in java('ApProvision'), 'missing separate unconfirmed Finish gate')
        with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR')) as d:
            fixture=Path(d)/'CheckHome.java'
            fixture.write_text(r'''package local.lumatess.preview;
class CheckHome {
    static long now;
    static void set(ApProvision job,String key,Object value)throws Exception{
        java.lang.reflect.Field f=ApProvision.class.getDeclaredField(key);
        f.setAccessible(true);f.set(job,value);
    }
    static ApProvision lost()throws Exception{
        now=0;
        ApProvision job=new ApProvision(null,()->now);
        for(String key:new String[]{"submitted","wroteDetails","readerStopped","credentialAck","recovering","yes","finishAttempted","missingFinishReply"})set(job,key,true);
        return job;
    }
    public static void main(String[] args)throws Exception{
        String lost="finish-unconfirmed";
        ApProvision job=lost();
        assert job.mayCheckHome(lost);
        assert !job.mayHandoff(lost) && !job.mayHandoff("finish-acknowledged") && !job.canRejoin();
        assert !job.mayCheckHome("finish-not-sent") && !job.mayCheckHome("finish-acknowledged");
        assert job.terminal(lost).code().equals("ACK:PURPLE:UNCONFIRMED:0");
        now=300000;assert !job.mayCheckHome(lost);
        for(String field:new String[]{"submitted","wroteDetails","readerStopped","credentialAck","yes","finishAttempted","missingFinishReply"}){
            job=lost();set(job,field,false);assert !job.mayCheckHome(lost):field;
        }
        for(String field:new String[]{"cancelled","finishAcknowledged","unexpectedAck","reported"}){
            job=lost();set(job,field,true);assert !job.mayCheckHome(lost):field;
        }
        job=lost();set(job,"pendingReports",1);assert !job.mayCheckHome(lost);
        job=lost();set(job,"recovering",false);assert !job.mayCheckHome(lost);
        set(job,"checkedReport",true);assert job.mayCheckHome(lost);
        set(job,"finishAcknowledged",true);assert job.mayHandoff("finish-acknowledged");
    }
}''',encoding='utf8')
            subprocess.run(['javac','--release','8','-Xlint:-options','-encoding','UTF-8','-d',d,
                            '-sourcepath',SRC.parents[2],fixture],check=True)
            subprocess.run(['java','-ea','-cp',d,'local.lumatess.preview.CheckHome'],check=True)

    def test_recovery_uses_normal_continue_and_one_focused_home_return(self):
        ap=java('ApSetupActivity')
        flow=ap.split('if(run.mayCheckHome(outcome))')[1].split('private boolean stillHome')[0]
        self.assertIn('recovery=true',flow)
        self.assertIn('watchLights();return;',flow)
        self.assertIn('button("Continue",this::returnHome)',flow)
        self.assertNotIn('Discover and save',ap)
        self.assertNotIn('finish wasn’t confirmed',flow)
        self.assertIn('!hasWindowFocus()',flow)
        self.assertIn('budget.returnBy(now)',flow)
        self.assertNotRegex(flow,r'\.finishOnly\(|\.send\(|\.purple\(')
        self.assertIn('if(returning){resumeHome();return;}',ap)
        self.assertIn('if(focused && homeResumed)resumeHome();',ap)
        self.assertIn('if(!returning || !visible || !hasWindowFocus())return;',ap)
        self.assertIn('if(recovery)AP.record(HOME_RECOVERY_REQUESTED);',ap)
        self.assertIn('if((recovery || report==null) && !ApHomeMatch.paired(hotspot,fresh.mac))',ap)
        self.assertIn('complete(device,link,recovery)',ap)
        self.assertIn('if(!onHome && !stopped(gen) && permitted())',ap)
        self.assertIn('recovery?"Check your Tittle":"Setup confirmed"',ap)
        self.assertIn('if((recovery || report==null) && !hasWindowFocus()',ap)

    def test_no_report_uses_one_pinned_discovery_even_after_finish_ack(self):
        # B4-015: the Pixel had a Finish ACK but no report on a wide home LAN.
        # Inspect only the routing decision. Never open an Activity or a socket.
        ap=java('ApSetupActivity')
        home=ap.split('private void findHome()',1)[1].split('private void cancelHomeCheck()',1)[0]
        direct,missing=home.split('if(report!=null){',1)[1].split('}else',1)
        self.assertTrue(missing.lstrip().startswith('{'),
                        'An acknowledged Finish must not gate no-report discovery on subnet size')
        self.assertNotIn('WifiDiscovery.',direct)
        self.assertNotIn('fromNeighbor(',home)
        self.assertEqual(home.count('WifiDiscovery.'),1)
        self.assertIn('found=WifiDiscovery.discoverForRecovery(this,changed,wifi,rows);',missing)
        self.assertLess(missing.index('HOME_DISCOVERY'),missing.index('rows.match(hotspot)'))
        self.assertLess(missing.index('!found.contains(address)'),missing.index('SetupCompletion.identify('))
        self.assertIn('complete(device,link,recovery)',missing)  # preserve the real Finish outcome

    def test_return_discovery_is_complete_and_link_bound_even_on_large_lan(self):
        wifi=java('WifiDiscovery');ap=java('ApSetupActivity')
        watch=ap.split('private void watchLights()',1)[1].split('private String homeResultTitle',1)[0]
        self.assertIn('if(recovery || report==null)text("Continue lets Lumatess find',watch)
        self.assertLess(watch.index('Continue lets'),watch.index('button("Continue"'))
        self.assertIn('home.local.getHostAddress(),rows,null,home',wifi)
        self.assertIn('boolean requireComplete=home!=null;',wifi)
        self.assertIn('!home.network.equals(network)',wifi)
        self.assertIn('!home.iface.equals(io.iface)',wifi)
        self.assertIn('home.prefix!=io.prefix',wifi)
        self.assertIn('!expectedLocal.equals(io.local.getHostAddress())',wifi)
        self.assertIn('!direct(broadcast)',wifi)
        self.assertIn('!found.contains(address)',ap)
        self.assertLess(ap.index('if(report!=null){'),ap.index('WifiDiscovery.discoverForRecovery'))

    def test_recovery_requires_native_selection_and_ack_to_claim_ready(self):
        gate=java('SetupCompletion');host=java('StudioActivity');screen=java('SetupScreen')
        self.assertIn('final boolean recovery;',gate)
        self.assertIn('recovery && log!=SetupLog.AP',gate)
        self.assertIn('device,wifi,log,recovery',screen)
        self.assertIn('!recovery && "light".equals(op)',gate)
        self.assertIn('recovery && !nativeRecoveryLamp',gate.split('void markLightWrite')[1].split('attempted=true')[0])
        self.assertIn('recovery && !nativeRecoveryLamp',gate.split('byte[] light(')[1])
        self.assertIn('device.matches(selected)',gate.split('boolean recoveredSelection()')[1].split('}')[0])
        self.assertIn('!run.recoveredSelection()',host)
        self.assertIn('success?"Tittle connected and ready"',host)
        self.assertIn('boolean acknowledged=verified && run.acknowledged;',host)
        self.assertIn('showReceipt(run,acknowledged?"ok":',host)
        self.assertNotIn('AP finish was not confirmed',host)
        self.assertIn('run.recovery',host.split('window.lumatessAndroidSetup(JSON.parse(')[1].split('ignored->')[0])
        adapter=(ROOT/'studio/android.js').read_text('utf8')
        self.assertIn('recovery===true',adapter)
        self.assertIn('window.lumatessCompleteSetup(device,true)',adapter)
        app=ROOT.parents[1]/'app/public'
        self.assertIn("nativeHost === 'android' && recovery === true",(app/'studio.js').read_text('utf8'))
        finish=(app/'studio-device.js').read_text('utf8').split('async function completeSetup(')[1].split('function show()')[0]
        mark=finish.index("if (host === 'android' && recovery === true) return 'recovered';")
        self.assertLess(finish.index('if (!stillSelected())'),mark)
        self.assertLess(mark,finish.index('control.setupLamp('))

    def test_only_native_focused_receipt_can_spend_one_recovery_lamp(self):
        host=java('StudioActivity');gate=java('SetupCompletion');local=java('LocalStudio')
        self.assertNotIn('"Check green Lamp"',host)
        self.assertEqual(host.count('.claimRecoveryLamp('),1)
        self.assertEqual(host.count('.checkRecoveryLamp('),1)
        self.assertIn('if(recoveryReceipt)startRecoveryLamp(run);',host)
        self.assertLess(host.index('run.log.record(SELECT_VERIFIED)'),host.index('startRecoveryLamp(run);'))
        button=host.split('private void startRecoveryLamp(')[1].split('private void showReceipt(')[0]
        order=['completion!=run','!recoveryReceipt','checkingLamp','!live(run)','!local.recoveryTarget(run)',
               'claimRecoveryLamp()', 'new Thread(', 'checkRecoveryLamp(', 'runOnUiThread(']
        positions=[button.index(k) for k in order]
        self.assertEqual(positions,sorted(positions))
        self.assertNotRegex(button,r'JavascriptInterface|evaluateJavascript|finishOnly|\.send\(')
        self.assertIn('if(completion!=run)return;',button)
        self.assertIn('if(!recoveredSelection())return false;',gate)
        self.assertEqual(gate.count('nativeRecoveryLamp=true'),1)
        self.assertIn('!recovery && "light".equals(op)',gate)
        self.assertNotIn('nativeRecoveryLamp',gate.split('void authorize(')[1].split('long remainingMs')[0])
        native=local.split('boolean recoveryTarget(')[1].split('private JSONObject handle(')[0]
        for proof in ['setup==completion','modes.currentAttempt(controlGeneration)','selected.getHostAddress()',
                      'selectedStatus.name','selectedStatus.firmware','selectedMac','controlToken',
                      'SystemClock.elapsedRealtime()<expires','busy.compareAndSet(false,true)',
                      'setup.check(bound,ip)','setup.track(socket)','connectBound(', 'setup.markLightWrite(',
                      'TittlePackets.light(0,255,0,32)','ControlTarget.verify(','busy.set(false)']:
            self.assertIn(proof,native)
        self.assertEqual(native.count('setup.light('),1)
        self.assertNotRegex(native,r'JavascriptInterface|while\s*\(|handle\(')
        self.assertIn('if(recoveryReceipt)',host.split('private void done()')[1])
        self.assertIn('if(recoveryReceipt)',host.split('private void stopCompletion()')[1])
        self.assertIn('RECOVERY_LAMP_REQUESTED',host)
        self.assertIn('RECOVERY_LAMP_SKIPPED',host)
        result=host.split('private void finishRecovery(')[1].split('private void startRecoveryLamp(')[0]
        # Revoke before reading attempt state; a concurrent write cannot slip
        # between a not-sent result and socket cancellation.
        self.assertLess(result.index('releaseRecovery(run)'),result.index('run.attempted'))
        self.assertIn('recoveryEpoch==discoveryEpoch',native)
        self.assertIn('recoveryEpoch=epoch',local)
        self.assertIn('if(!run.attempted)',button)
        self.assertIn('private void abandonDocument()',host)
        self.assertIn('abandonDocument()',host.split('void onPageStarted(')[1].split('void onPageFinished(')[0])
        self.assertIn('abandonDocument()',host.split('void doUpdateVisitedHistory(')[1].split('boolean shouldOverrideUrlLoading(')[0])
        self.assertNotIn('dispose()',host.split('if(recoveryReceipt){')[1].split('return;')[0])
        adapter=(ROOT/'studio/android.js').read_text('utf8')
        self.assertIn("if(setupState==='recovered')",adapter)
        self.assertIn("'cancel-setup'",adapter.split('const invalidate=')[1].split('import(')[0])

    def test_disconnect_diagnostics_distinguish_callback_and_missing_reply(self):
        obs=java('ApWifiObservation')
        self.assertIn('new ApWifiObservation(ctx,network)',java('ApWifiLink'))
        self.assertIn('if(n.equals(watched))',obs)
        self.assertIn('AP_NETWORK_LOST',obs)
        self.assertIn('modern.stopWatching()',obs)
        self.assertNotIn('requestNetwork(',obs)
        p=java('ApProvision')
        self.assertLess(p.index('write(s,FIN,null)'),p.index('finishAcknowledged=ack('))
        self.assertIn('if(count==0)missingFinishReply=true;',p)
        self.assertIn('FINISH_REPLY_PARTIAL',p)
        self.assertIn('FINISH_READ_LOST',p)
        self.assertIn('FINISH_REPLY_EOF',p)

    def test_recovery_stops_on_lost_focus(self):
        focus=java('ApSetupActivity').split('void onWindowFocusChanged')[1].split('void onResume')[0]
        self.assertIn('!focused && watch && (recovery || report==null)',focus)
        self.assertIn('cancelHomeCheck()',focus)
