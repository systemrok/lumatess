"""Read-only release input checks. No setup screens, permissions, peers or sockets."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'src/local/lumatess/preview'

def source(name):
    return (SRC / (name + '.java')).read_text(encoding='utf-8')

class AndroidSetupSource(unittest.TestCase):
    def test_return_is_an_observation_not_a_submission(self):
        ap = source('ApSetupActivity')
        resume = ap.split('void onResume()', 1)[1].split('@Override', 1)[0]
        self.assertIn('pendingCheck', resume)
        self.assertIn('pendingCheck=false', resume)
        self.assertIn('check();', resume)
        self.assertNotRegex(resume, r'[.]send\(|[.]purple\(|requestPermissions')
        self.assertIn('WifiPeer.idleP2p(', source('ApWifiObservation'))
        self.assertIn('!n.equals(', source('ApWifiObservation'))
        self.assertIn('obs.current("Tittle-AP",false)', source('ApWifiLink'))

    def test_smart_is_native_bound_and_one_shot(self):
        self.assertTrue((SRC / 'SmartProvision.java').is_file(), 'Missing Smart session')
        impl = source('SmartProvision')
        self.assertNotRegex(impl, r'android.util.Log|printStackTrace|SharedPreferences|JavascriptInterface')
        for guard in ('network.bindSocket(rx)', 'network.bindSocket(tx)', 'network.bindSocket(socket)',
                      'tx.setTimeToLive(1)', 'rx.setReuseAddress(false)', 'WifiPeer.require(',
                      'compareAndSet(false,true)', 'deviceInfo(', 'DiscoveryScan.requestedMac(',
                      'TittleStatus.parse(', 'Arrays.equals(', 'SmartEncoding', 'finally'):
            self.assertIn(guard, impl)
        self.assertEqual(impl.count('tx.send('), 1)
        self.assertEqual(impl.count('exchangeExact('), 1)
        self.assertLess(impl.index('deviceInfo('), impl.index('exchangeExact('))
        self.assertNotIn('bindProcessToNetwork', impl + source('SmartWifi'))

    def test_smart_entry_is_standalone_and_native_only(self):
        from xml.etree import ElementTree as ET
        android='{http://schemas.android.com/apk/res/android}'
        private={a.get(android+'name') for a in ET.parse(ROOT/'AndroidManifest.xml').findall('application/activity')
                 if a.get(android+'exported')=='false'}
        self.assertIn('.SmartSetupActivity',private)
        self.assertIn('public void openSmartSetup()',source('LocalStudio'))
        self.assertNotIn('openSmartSetup',source('LanServer'))
        shell=(ROOT/'studio/android.js').read_text(encoding='utf-8')
        self.assertIn("local && typeof bridge?.openSmartSetup==='function'",shell)
        self.assertIn('bridge.openSmartSetup()',shell)
        html=(ROOT/'studio/setup-help.html').read_text(encoding='utf-8')
        self.assertNotRegex(html,r'<(input|form|textarea)')
        self.assertIn('id="setup-smart-native" hidden',html)
        activity=source('SmartSetupActivity')
        self.assertIn('hasWindowFocus()',activity)
        self.assertIn('job.cancel()',activity)
        self.assertIn('warning();',activity)
        self.assertIn("Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area",source('SetupScreen'))
        self.assertNotIn('experimental',activity)
        self.assertNotRegex(activity,r'getSharedPreferences|JavascriptInterface|putExtra|android.util.Log')
        self.assertEqual(activity.count('.send('),1)
        self.assertIn('FLAG_SECURE',source('SetupScreen'))
        self.assertIn('setSaveEnabled(false)',source('SetupScreen'))

    def test_ap_expected_settings_return_and_abandonment(self):
        ap = source('ApSetupActivity')
        pause = ap.split('void onPause()',1)[1].split('@Override',1)[0]
        self.assertIn('job.cancel()',pause)
        self.assertNotIn('pendingCheck=true',pause)
        launch=ap.split('private void openSettings(',1)[1].split('catch(',1)[0]
        self.assertLess(launch.index('startActivity(intent)'),launch.index('if(drafting() && draftSsid!=null)pendingCheck=true'))
        self.assertIn('expectedPause(){return pendingCheck || checkRequested!=0;}',ap)
        self.assertIn('drafting() && !expectedPause() && !isFinishing())finish()',source('SetupScreen'))
        self.assertIn('FLAG_KEEP_SCREEN_ON',ap)
        self.assertIn('checkRequested',ap)

    def test_radio_is_rechecked_before_each_smart_datagram(self):
        impl=source('SmartProvision')
        write=impl.split('DatagramPacket packet=',1)[1].split('tx.send(packet)',1)[0]
        self.assertIn('wifi.checkRadio()',write)
        self.assertIn('live()',write)
        self.assertIn('System.nanoTime()>=stop',write)
        self.assertIn('wifi.verify()',impl)
        self.assertIn('TOTAL_MS=60_000',impl)
        self.assertIn('TX_MS=45_000',impl)
        self.assertIn('stop=Math.min(deadline,start+TX_MS*MS)',impl)
        self.assertIn('timer.schedule(tx::close,stop-System.nanoTime(),TimeUnit.NANOSECONDS)',impl)
        self.assertIn('timer.schedule(this::cancel,deadline-System.nanoTime(),TimeUnit.NANOSECONDS)',impl)

    def test_smart_inspection_and_rechecks_reject_unsupported_identity(self):
        wifi=source('SmartWifi')
        self.assertIn('SmartPolicy.observe(info.getSSID(),info.getBSSID())',wifi)
        self.assertEqual(wifi.count('.getSSID()'),1)
        self.assertEqual(wifi.count('.getBSSID()'),1)
        parser=wifi.split('SmartPolicy.Observed observe(WifiInfo info)',1)[1].split('\n    }',1)[0]
        self.assertIn('if(seen==null)throw new Failure(Reason.UNSUPPORTED_IDENTITY);',parser)
        self.assertIn('return seen;',parser)
        initial=wifi.split('private SmartWifi(',1)[1].split('void verify()',1)[0]
        self.assertIn('SmartPolicy.Observed seen=observe(w);',initial)
        self.assertIn('ssid=seen.ssid;radio=seen.radio;',initial)
        recheck=wifi.split('void checkRadio()',1)[1].split('\n    }',1)[0]
        self.assertIn('SmartPolicy.Observed seen=observe(info);',recheck)
        self.assertIn('!ssid.equals(seen.ssid) || !radio.equals(seen.radio)',recheck)
        self.assertRegex(source('ApNetworkCheck'),r'UNSUPPORTED_IDENTITY\("[^"\n]+"\)')

    def test_sender_must_match_observed_network(self):
        ui=source('SmartSetupActivity')
        self.assertIn('2.4 GHz BSSID',ui)
        self.assertIn('if(manual',ui)
        self.assertIn('wifi.ssid',ui)
        self.assertIn('wifi.radio',ui)
        self.assertNotIn('CheckBox',ui)
        self.assertIn('button("Connect"',ui)
        self.assertLess(ui.index('SmartPolicy.matches('),ui.index('submitted=true'))
        worker=source('SmartProvision')
        self.assertLess(worker.index('SmartPolicy.matches('),worker.index('broadcast(code,'))

    def test_reconnect_is_before_status_only_and_checks_link_and_conflicts(self):
        worker=source('SmartProvision')
        self.assertIn('new SmartPolicy.Verification(first==null,System.nanoTime(),deadline)',worker)
        self.assertIn('try(Socket socket=connectPeer(window))',worker)
        connect=worker.split('private Socket connectPeer(',1)[1].split('private SmartPolicy.Device inspect(',1)[0]
        self.assertNotRegex(connect,r'\.write\(|exchange|broadcast\(|markFinishWrite|new ModeSocket')
        self.assertEqual(connect.count('socket.connect('),1)
        self.assertIn('window.initial?window.connectMs(System.nanoTime()):TittleStatus.remaining(window.end)',connect)
        self.assertIn('if(timeout<=0)throw new SocketTimeoutException()',connect)
        self.assertIn('if(!connected)socket.close()',connect)
        self.assertLess(connect.index('socket.close()'),connect.index('drainReports(500)'))
        self.assertIn('checkPeer();',connect.split('drainReports(500)',1)[1])
        self.assertEqual(worker.count('window.retry('),1)
        self.assertNotIn('window.retry(',worker.split('private SmartPolicy.Device inspect(',1)[1])

    def test_connect_and_finish_boundaries(self):
        job=source('SmartProvision')
        self.assertIn('peer=socket;',job)
        connect=job.split('peer=socket;',1)[1].split('socket.connect(',1)[0]
        self.assertIn('live();',connect.split('socket.bind(',1)[-1])
        self.assertIn('this::markFinishWrite',job)
        core=source('ModeSocket')
        boundary=core.split('guard.check();',1)[1].split('out.write(packet);',1)[0]
        self.assertLess(boundary.rindex('remaining(end);'),boundary.index('atWrite.check();'))
        self.assertLess(boundary.rindex('in.available()'),boundary.index('atWrite.check();'))

    def test_two_pinned_reads_without_an_approval_dialog(self):
        job=source('SmartProvision')
        ui=source('SmartSetupActivity')
        self.assertNotRegex(job+ui, r'Confirm this Tittle|awaitApproval|run.confirm|CountDownLatch')
        sequence=['broadcast(code,', 'drainReports(2_000)', 'first=inspect(null)', 'inspect(first)',
                  'first.matches(current)', 'wire.exchangeExact(finish', 'Arrays.equals(reply,info)', 'terminal=Outcome.COMPLETE']
        indexes=[job.index(step) for step in sequence]
        self.assertEqual(indexes,sorted(indexes))
        self.assertIn('reports.record(',job)
        self.assertIn('checkNeighbor(end);drainReports(1);',job)
        self.assertLess(job.index('terminal=Outcome.COMPLETE'),job.rindex('drainReports(1)'))
        self.assertLess(job.rindex('drainReports(1)'),job.index('verified=current'))
        self.assertIn('checkNeighbor(',job)
        self.assertIn('once.take(',job)
        self.assertIn('deadline-System.nanoTime()',job)
        self.assertNotIn('finishAttempted=true',job.split('wire.exchangeExact(finish',1)[1])
        self.assertIn('run.verified()',ui)
        self.assertIn('!run.cancelledByUser()',ui)
        self.assertIn('Outcome.MULTIPLE',job)

    def test_smart_saves_receipt_not_authority(self):
        ui=source('SmartSetupActivity')
        save=ui.split('void onSaveInstanceState(',1)[1].split('private void intro(',1)[0]
        self.assertIn('outcome.name()',save)
        self.assertNotRegex(save,r'password|ssid|mac|device|address|choice')
        self.assertIn('SmartPolicy.restore(',ui)
        self.assertIn('getLastNonConfigurationInstance()',ui)
        self.assertIn('onRetainNonConfigurationInstance()',ui)
        self.assertIn('ActivityNotFoundException | SecurityException',ui)
        self.assertNotIn('Previous attempt interrupted.',source('SmartPolicy'))
        job=source('SmartProvision')
        self.assertIn('identityVerified=true',job)
        self.assertIn('Outcome.VERIFIED_NOT_SENT',job)
        self.assertIn('Outcome.UNCONFIRMED',job)
        self.assertIn('terminal=Outcome.NOT_SENT',job.split('!ACTIVE.compareAndSet',1)[1].split('ScheduledExecutorService timer=',1)[0])

if __name__ == '__main__':
    unittest.main()
