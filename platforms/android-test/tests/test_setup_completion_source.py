"""Static contracts only. No Activity, browser, native bridge, transport or APK."""
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
SRC=ROOT/'src/local/lumatess/preview'
def source(name):
    return (SRC/(name+'.java')).read_text(encoding='utf8')

class NativeCompletion(unittest.TestCase):
    def test_preview_is_not_a_clock_for_setup(self):
        build=(ROOT/'build.py').read_text(encoding='utf8')
        self.assertIn('white yellow blue orange purple',build)
        self.assertIn('2520,2220',build)
        self.assertIn("stage_setup(root/'setup')",build)
        view=source('WaterfallView')
        for token in ('areAnimatorsEnabled()', 'POSTER=42', 'postInvalidateOnAnimation()',
                      'TICK_MS=11', '/TICK_MS', 'FRAMES=100', 'PHASE_TICKS=2*FRAMES', '/PHASE_TICKS',
                      '252','222','%10','/10','drawBitmap','onDetachedFromWindow','inSampleSize'):
            self.assertIn(token,view)
        self.assertNotRegex(view,r'Provision|SetupActivity|\.send\(|startActivity|\.finish\(')
        screen=source('SetupScreen')
        self.assertIn('setBackgroundColor',screen)
        self.assertIn('WaterfallView',screen)
        for method in ('Smart','Ap'):
            ui=source(method+'SetupActivity')
            for token in ('Your Wi-Fi','Prepare your Tittle','white waterfall','button("Connect"','warning();','hasWindowFocus()'):
                self.assertIn(token,ui)
            self.assertNotRegex(ui,r'CheckBox|experimental|Stopping |JavascriptInterface|putExtra')
            self.assertLess(ui.index('warning();'),ui.index('button("Connect"'))
            self.assertLess(ui.index('button("Connect"'),ui.index('.send('))

    def test_ap_handoff_is_after_ack_and_continue_only(self):
        ui=source('ApSetupActivity')
        intro=ui.split('private void prepare(',1)[1].split('public void onRequestPermissionsResult',1)[0]
        self.assertNotIn('button("Check Wi-Fi"',intro)
        self.assertIn('button("Retry"',intro)
        self.assertIn('requestPermissions(',ui)
        watch=ui.split('if(run.mayHandoff(outcome))',1)[1].split('private void returnHome(',1)[0]
        for token in ('Watch your Tittle','"blue","orange","purple"','purple waterfall animation',
                      'button("Continue",this::returnHome)'):
            self.assertIn(token,watch)
        self.assertNotRegex(watch,'wifiSettings|watchHome|findHome|postDelayed')
        self.assertIn('Return to your home Wi-Fi',ui)
        self.assertIn('run.reportedPeer(',ui)
        self.assertIn('report.unique(rows)',ui)
        self.assertIn('SetupCompletion.identify(',ui)
        self.assertIn('!stillHome(obs,net)',ui)
        self.assertIn('button("Not yet"',ui)
        self.assertIn('button("Yes, finish setup"',ui)

    def test_fresh_standalone_document_consumes_once(self):
        host=source('StudioActivity')
        adapter=(ROOT/'studio/android.js').read_text(encoding='utf8')
        self.assertIn('SetupCompletion.consume(',host)
        self.assertNotIn('getExtras(',host)
        self.assertIn('resultCode==RESULT_OK',host)
        self.assertIn('onPageStarted(',host)
        self.assertIn('onPause()',host)
        self.assertIn('onWindowFocusChanged(',host)
        self.assertIn('setupReturn',host)
        self.assertIn('stopCompletion(',host)
        self.assertIn('window.lumatessCompleteSetup(device)',adapter)
        self.assertIn('studio-loading',adapter)
        self.assertIn('setupReturn',adapter)
        self.assertIn('if(local',adapter)
        self.assertIn('readRows()',adapter)
        self.assertNotIn('SetupCompletion',source('LanServer'))
        for result in ('ok','save-failed','select-failed','lamp-unconfirmed','lamp-not-sent','stale'):
            self.assertIn(result,host)
        gate=source('SetupCompletion')
        self.assertNotRegex(gate,'JavascriptInterface|SharedPreferences|putExtra|password')
        for field in ('ipAddress','macAddress','firmwareVersionLabel','name','port','device-info'):
            self.assertIn(field,gate)
        for guard in ('WifiPeer.require(', 'deviceInfo(', 'DiscoveryScan.requestedMac(', 'verify()',
                      'SmartPolicy.Once','TittleStatus.parse(', 'TittlePackets.light(0,255,0,32)',
                      'probeClaimed','lampClaimed','deadline','wifi.network','wifi.radio','wifi.ssid'):
            self.assertIn(guard,gate)
        local=source('LocalStudio')
        self.assertIn('setup.probe(',local)
        self.assertIn('setup.light(',local)
        self.assertIn('setup.check(',local)
        self.assertNotIn('SetupCompletion',source('PinnedHttp'))

    def test_shared_completion_contract_is_purpose_bound(self):
        adapter=(ROOT/'studio/android.js').read_text(encoding='utf8')
        self.assertIn('studio-completion.js',(ROOT/'studio_assets.py').read_text(encoding='utf8'))
        self.assertIn("dataset.androidSetupPending='true'",adapter)
        self.assertLess(adapter.index('window.lumatessBeginSetup()'),adapter.index('window.lumatessCompleteSetup(device)'))
        self.assertIn("'cancel-setup'",adapter)
        self.assertIn('body.setupDevice',adapter)
        local=source('LocalStudio')
        self.assertIn('"cancel-setup".equals(op)',local)
        self.assertIn('setup.authorize(',local)
        self.assertIn('b.remove("setupDevice")',local)
        self.assertIn('out.put("setupVerified",true)',local)
        self.assertIn('setup==null',local)
        self.assertIn('"setupDevice"',local)
        self.assertIn('expected.length()',source('SetupCompletion'))

    def test_ap_revocation_and_report_conflicts(self):
        job=source('ApProvision')
        self.assertIn('volatile Socket activeSocket',job)
        self.assertIn('socket.close()',job.split('void cancel()',1)[1].split('boolean awaitingPurple()',1)[0])
        ui=source('ApSetupActivity')
        self.assertIn('if(watchingLights)',ui.split('protected void onPause()',1)[1])
        self.assertIn('report.observations()',ui)
        self.assertIn('PorterDuff.Mode.SCREEN',source('WaterfallView'))

    def test_post_finish_requires_a_proven_network(self):
        # Manual Wi-Fi entries can allow Smart Send but cannot prove an
        # association for a later automatic write from a different Activity.
        gate=source('SetupCompletion')
        publishing=gate.split('boolean publish(',1)[1].split('pending=new SetupCompletion',1)[0]
        self.assertIn('SmartPolicy.matches(pin.ssid,pin.radio,pin.ssid,pin.radio,false)',publishing)
        self.assertIn('frequency=pin.frequency',gate)
        self.assertIn('frequency!=wifi.frequency',gate)
        self.assertIn('if(!device.matches(fresh) || stale())',gate)
        self.assertIn('getActiveNetwork()',source('SmartWifi'))
        self.assertIn('ACCESS_FINE_LOCATION',source('ApWifiObservation'))

    def test_cancellation_cuts_off_native_return_sockets(self):
        gate=source('SetupCompletion')
        close=gate.split('void close()',1)[1].split('\n    }',1)[0]
        self.assertIn('activeSocket.close()',close)
        self.assertIn('owner.track(socket)',gate)
        local=source('LocalStudio')
        self.assertGreaterEqual(local.count('setup.track(socket)'),2)  # probe and Lamp
        self.assertIn('()->setup.markLightWrite(setupEnd)',local)
        self.assertIn('synchronized void markLightWrite(long lampEnd)',gate)
        mark=gate.split('void markLightWrite(long lampEnd)',1)[1].split('\n    }',1)[0]
        self.assertLess(mark.index('TittleStatus.remaining(lampEnd)'),mark.index('attempted=true'))
        self.assertLess(mark.index('stale()'),mark.index('attempted=true'))
        wire=source('ModeSocket').split('guard.check();',1)[1].split('out.write(packet);',1)[0]
        self.assertLess(wire.index('in.available()'),wire.index('beforeLight.check()'))
        self.assertLess(wire.index('beforeLight.check()'),wire.index('lightProgress.accept('))
        self.assertIn('if(setup!=completion)',local)

    def test_claims_are_consumed_before_io_and_cannot_expand_the_probe(self):
        local=source('LocalStudio')
        gate=source('SetupCompletion')
        auth=gate.split('void authorize(',1)[1].split('\n    }',1)[0]
        for field in ('probeClaimed=true','lampClaimed=true'):
            self.assertIn(field,auth)
            self.assertLess(auth.index(field),auth.index('expected=json()'))
        self.assertIn('device.matches(selected)',auth)
        self.assertIn('setup.authorize(op,',local)
        self.assertIn('keys(b,"ip","timeoutMs")',local)
        self.assertIn('!Integer.valueOf(SetupCompletion.PROBE_MS).equals(b.opt("timeoutMs"))',local)
        self.assertIn('!setup.device.mac.equals(b.opt("expectedMac"))',local)
        self.assertIn('!controlToken.equals(b.opt("selection"))',local)
        self.assertIn('!Arrays.equals(packet,TittlePackets.light(0,255,0,32))',gate)

    def test_publication_does_not_reset_the_attempt_or_restart_on_return(self):
        gate=source('SetupCompletion')
        self.assertIn('RETURN_MS=20_000',gate)
        self.assertIn('deadline=Math.min(pin.completionLimit(),SystemClock.elapsedRealtime()+RETURN_MS)',gate)
        self.assertIn('Math.max(0,deadline-SystemClock.elapsedRealtime())',gate)
        self.assertIn('if(completion==result)stopCompletion();},result.remainingMs())',source('StudioActivity'))
        smart=source('SmartProvision')
        self.assertIn('SystemClock.elapsedRealtime()+TOTAL_MS',smart)
        self.assertIn('wifi.limitCompletion(',smart)
        self.assertIn('SystemClock.elapsedRealtime()>=wifi.completionLimit()',smart)
        self.assertIn('completionLimit=Math.min(completionLimit,until)',source('SmartWifi'))

    def test_setup_probe_uses_one_deadline_for_status_and_identity(self):
        local=source('LocalStudio')
        gate=source('SetupCompletion')
        self.assertIn('static final int PROBE_MS=10_000;',gate)
        self.assertIn('Math.min(maxMs,Math.max(0,limit-SystemClock.elapsedRealtime()))',gate)
        self.assertIn('socketDeadline(deadline,"light".equals(op)?LAMP_MS:PROBE_MS)',gate)
        self.assertEqual(local.count('setup.actionDeadline(op)'),1)
        self.assertLess(local.index('setup.actionDeadline(op)'),local.index('Runnable work='))
        self.assertIn('receipt,action,setup,setupEnd)',local)
        probe=local.split('if(op.equals("probe")){',1)[1].split('if(op.equals("studio/modes/start"))',1)[0]
        self.assertNotIn('actionDeadline(',probe)
        self.assertIn('setup==null?null:new SelectionWindow(setupEnd)',probe)
        self.assertIn('window==null?deadline(3500):window.begin(revoked)',probe)
        self.assertIn('statusEnd=window.end()',probe)
        self.assertLess(local.index('TittleStatus.remaining(setupEnd)'),local.index('final Network active=WifiPeer.select(cm)',local.index('if(op.equals("probe")){')))
        self.assertIn('connectBound(socket,cm,active,ip,statusEnd)',probe)
        self.assertIn('session.exchange(TittlePackets.status(),statusEnd,readGuard)',probe)
        self.assertIn('setup.probe(session,ip,status,inventoryMac,statusEnd,readGuard)',probe)
        self.assertIn('TittleStatus.remaining(setupEnd)',probe)
        self.assertLess(probe.rindex('probeGuard.check()'),probe.index('out.put("setupVerified",true)'))

    def test_identify_is_bounded_by_the_original_probe_and_shorter_os_limit(self):
        gate=source('SetupCompletion')
        prepare=gate.split('void prepare(',1)[1].split('void check(',1)[0]
        self.assertIn('long probeEnd=socketDeadline(deadline,PROBE_MS)',prepare)
        self.assertLess(prepare.index('long probeEnd='),prepare.index('SmartWifi.reopen('))
        self.assertIn('this::stale,this,probeEnd)',prepare)
        self.assertLess(prepare.rindex('TittleStatus.remaining(probeEnd)'),prepare.index('armed=true'))
        self.assertIn('public static SmartPolicy.Device identify(',gate)
        self.assertIn('socketDeadline(wifi.completionLimit(),PROBE_MS)',gate)
        self.assertIn('long end=Math.min(probeEnd,System.nanoTime()+TimeUnit.SECONDS.toNanos(5))',gate)

    def test_lamp_budget_includes_connect_identity_second_status_write_and_ack(self):
        gate=source('SetupCompletion')
        local=source('LocalStudio')
        self.assertIn('LAMP_MS=10_000',gate)
        self.assertIn('setup==null?deadline(3500):Math.min(setupEnd,deadline(3500))',local)
        self.assertIn('packet,current,check,setupEnd)',local)
        light=gate.split('byte[] light(',1)[1]
        self.assertIn('long end=Math.min(lampEnd,System.nanoTime()+TimeUnit.SECONDS.toNanos(5))',light)
        self.assertIn('identity(current,session,ip,status,end,guard)',light)
        self.assertIn('long controlEnd=Math.min(lampEnd,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(3500))',light)
        self.assertIn('current.checkNeighbor(ip,device.mac,Math.min(end,controlEnd),guard)',light)
        self.assertIn('},controlEnd);',light)
        self.assertLess(light.rindex('TittleStatus.remaining(controlEnd)'),light.index('acknowledged=true'))
        target=source('ControlTarget')
        self.assertIn('return light(session,packet,current,check,end);',target)
        body=target.split('StatusCheck check,long end)',1)[1]
        self.assertNotIn('nanoTime()',body)
        self.assertIn('session.exchange(TittlePackets.status(),end,current)',body)
        self.assertEqual(body.count('session.exchange(packet,end,current)'),1)

    def test_adapter_verifies_one_exact_inventory_update_before_use(self):
        js=(ROOT/'studio/android.js').read_text(encoding='utf8')
        saved=js.split('function saved(',1)[1].split('// OriginalSlots',1)[0]
        self.assertIn('setupSaveClaimed=true',saved)
        self.assertLess(saved.index('setupSaveClaimed=true'),saved.index('localStorage.setItem('))
        self.assertIn('setupPolicy.cacheUpdate(setupPeer,',saved)
        self.assertIn('setupPolicy.inventoryRecord(setupPeer)',saved)
        self.assertIn('localStorage.getItem(savedKey)!==',saved)
        self.assertIn('setupPolicy.inventoryState(setupPeer,',js)
        self.assertIn('!options.signal || options.signal.aborted',js)
        self.assertIn("import('./studio-completion.js')",js)
        self.assertIn("typeof window.lumatessBeginSetup==='function'",js)
        self.assertIn("typeof window.lumatessCompleteSetup==='function'",js)
        self.assertIn("location.pathname==='/studio.html'",js)
        self.assertIn('window.lumatessCancelSetup?.(reason)',js)
        self.assertIn("if(!setupReturn && bridge && !localStorage.getItem('android.prefsImported.v1'))",js)
        self.assertIn("history.replaceState(null,'','/studio.html#lamp')",source('StudioActivity'))

    def test_missing_mac_upgrade_is_limited_to_verified_android_save(self):
        js=(ROOT/'studio/android.js').read_text(encoding='utf8')
        saved=js.split('function saved(',1)[1].split('// OriginalSlots',1)[0]
        self.assertIn("setupPolicy.cacheUpdate(setupPeer,current,'android')",saved)
        self.assertIn("setupPolicy.inventoryState(setupPeer,current,'android')",saved)
        shared=(ROOT.parents[1]/'app/public/studio-device.js').read_text(encoding='utf8')
        finish=shared.split('async function completeSetup(',1)[1].split('function show()',1)[0]
        self.assertIn('policy.inventoryState(device,rows,host)',finish)
        self.assertIn('policy.cacheUpdate(device,cached(),host)',finish)
        self.assertIn('localLogs?.setupSaveFailure',finish)
        for step in ("state(rows) !== 'saved'", "state(cached()) !== 'saved'", "state(saved) !== 'saved'"):
            self.assertLess(finish.index(step),finish.index("api('api/probe'"))

    def test_hosted_routes_reject_completion_bodies_before_forwarding(self):
        adapter=(ROOT/'studio/android.js').read_text(encoding='utf8')
        hosted=adapter.split('window.fetch=async(url,opts)=>{',1)[1].split("if(url!=='api/studio/modes')",1)[0]
        self.assertIn("Object.hasOwn(body,'setupDevice')",hosted)
        self.assertIn('probe|light',hosted)
        self.assertIn('409',hosted)
        lan=source('LanServer').split('private PinnedHttp.Result send(',1)[1].split('ConnectivityManager cm=',1)[0]
        self.assertIn('.has("setupDevice")',lan)
        self.assertIn('"probe".equals(route)',lan)
        self.assertIn('"light".equals(route)',lan)
        self.assertNotIn('setup/',source('PinnedHttp'))
        self.assertNotIn('setup/',source('StudioActivity'))

    def test_partial_discovery_is_not_a_unique_match(self):
        scan=source('DiscoveryScan')
        wifi=source('WifiDiscovery')
        self.assertIn('requireComplete && (count>=MAX_CALLBACKS || hits.size()>=MAX_RESULTS)',scan)
        self.assertIn('deadline,details,requireComplete)',wifi)
        self.assertIn('WifiDiscovery.discoverForRecovery(this,changed,wifi,rows)',source('ApSetupActivity'))
        self.assertIn('home.local.getHostAddress(),rows,null,home',wifi)
        self.assertIn('boolean requireComplete=home!=null;',wifi)

    def test_return_is_revoked_on_renderer_loss_and_focus_loss(self):
        host=source('StudioActivity')
        self.assertIn('onRenderProcessGone(',host)
        loss=host.split('onRenderProcessGone(',1)[1].split('@Override',1)[0]
        self.assertIn('web!=v',loss)
        self.assertIn('stopCompletion()',loss)
        self.assertNotIn('open(ServerBase.OFFLINE)',loss)
        self.assertIn('else if(returnFocused)stopCompletion()',host)
        self.assertIn('returnFocused=false',host)
        self.assertIn('run.close();dispose()',host)
        self.assertIn('IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS',source('SetupScreen'))
        self.assertIn('IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS',source('SetupScreen'))
        self.assertIn('FLAG_SECURE',source('SetupScreen'))

    def test_missing_kernel_access_cannot_hide_conflicting_identity(self):
        wifi=source('SmartWifi')
        self.assertIn('OriginalIdentity.kernel(',wifi)
        self.assertIn('NeighborProof.parse(',wifi)
        self.assertIn('if(rows==null)continue;',wifi)
        self.assertIn('wifi.checkNeighbor(',source('SmartProvision'))
        gate=source('SetupCompletion')
        self.assertIn('wifi.checkNeighbor(ip,mac,end,guard)',gate)
        self.assertEqual(gate.count('=identity('),3) # preparation, fresh probe and light
        self.assertIn('current.checkNeighbor(ip,device.mac',gate)

if __name__=='__main__':unittest.main()
