"""Static Android-only path checks; no wizard, radio, traffic or app build."""
from pathlib import Path
import unittest

SRC = Path(__file__).resolve().parents[1]/'src/local/lumatess/preview'

def java(name):
    return (SRC/(name+'.java')).read_text(encoding='utf8')


class BandWiring(unittest.TestCase):
    def test_observation_and_recheck_are_not_target_hints(self):
        wifi=java('SmartWifi')
        self.assertIn('SmartPolicy.crossBand(frequency)',wifi)
        self.assertIn('SmartPolicy.Band.UNKNOWN',wifi)
        self.assertIn('Reason.SETUP_HOTSPOT',wifi)
        self.assertIn('Reason.CROSS_IDENTITY',wifi)
        self.assertIn('frequency!=info.getFrequency()',wifi)
        self.assertIn('!radio.equals(seen.radio)',wifi)
        self.assertIn('!ssid.equals(seen.ssid)',wifi)
        self.assertIn('Reason.HOME_BAND',wifi)
        self.assertIn('SmartWifi.openSmart(this,',java('SmartSetupActivity'))
        self.assertIn('SmartWifi.open(this,',java('ApSetupActivity'))
        self.assertIn('SmartWifi.reopen(context,this::stale,log)',java('SetupCompletion'))
        self.assertIn('log==SetupLog.SMART',wifi)
        self.assertIn('frequency!=wifi.frequency',java('SetupCompletion'))

    def test_missing_sender_details_warn_before_connect_in_input_order(self):
        form=java('SmartSetupActivity').split('private void form(',1)[1].split('button("Connect"',1)[0]
        self.assertIn('else if(manual){',form)
        warning=form.split('else if(manual){',1)[1].split('}',1)[0]
        self.assertIn('can’t save your Tittle automatically',warning)
        self.assertIn('Use Discover in Settings',warning)
        fields=['input("Wi-Fi name (SSID)",false)', 'input("Wi-Fi password",true)',
                'warning();','"Advanced Wi-Fi settings"','"Access point address (BSSID)"']
        self.assertEqual(sorted(fields,key=form.index),fields)
        self.assertIn('SmartPolicy.matches(pin.ssid,pin.radio,pin.ssid,pin.radio,false)',java('SetupCompletion'))

    def test_distinct_target_only_after_explicit_connect(self):
        ui=java('SmartSetupActivity')
        self.assertIn('SmartPolicy.crossBand(wifi.frequency)',ui)
        self.assertIn('cross?"":wifi.radio',ui)
        self.assertIn('name.setText(draftSsid!=null?draftSsid:wifi.ssid)',ui)
        self.assertIn('cross?wifi.radio.equalsIgnoreCase(bssid)',ui)
        self.assertIn('2.4 GHz BSSID',ui)
        self.assertIn('same Wi-Fi name',ui)
        self.assertIn('Current access point',ui)
        self.assertIn('Current Wi-Fi',java('SetupScreen'))
        call='SmartPolicy.matches(wifi.ssid,wifi.radio,ssid,bssid,manual,wifi.frequency)'
        self.assertLess(ui.index('button("Continue"'),ui.index(call))
        self.assertLess(ui.index('stageDraft('),ui.index(call))
        self.assertLess(ui.index(call),ui.index('prepare(wifi,manual)'))
        self.assertLess(ui.index('button("Connect"'),ui.rindex(call))
        self.assertLess(ui.rindex(call),ui.index('submitted=true'))
        job=java('SmartProvision')
        guard=call.replace('manual,','manualCheck,')
        self.assertLess(job.index('verify();',job.index('Outcome send(')),job.index(guard))
        self.assertLess(job.index(guard),job.index('new SmartEncoding(ssid,bssid,password,'))
        self.assertIn('radio.equalsIgnoreCase(id.toString())',job)
        self.assertIn('wifi.radio.equalsIgnoreCase(id.toString())',job)
        self.assertIn('wifi.checkRadio();',job)
        # A suggestion is editable. Neither network proof nor the sender can scan.
        for method in ('getScanResults(', 'startScan('):
            self.assertNotIn(method,ui+job+java('SmartWifi')+java('ApSetupActivity'))

    def test_suggestions_are_local_only_and_refresh_is_explicit(self):
        ui=java('SmartSetupActivity')
        self.assertIn('SmartScan.cached(',ui)
        self.assertIn('if(cross)',ui)
        self.assertIn('button("Refresh access points',ui)
        self.assertIn('SmartScan.refresh(',ui)
        self.assertIn('hints.suggestion(',ui)
        self.assertIn('if(!entry.edited)entry.suggest("")',ui)
        self.assertIn('entry.suggest(suggested)',ui)
        self.assertIn('edited=false;',ui)
        self.assertIn('hints.sorted()',ui)
        self.assertIn('2.4 GHz BSSID: "+draftRadio',ui)
        self.assertIn('choice!=wifi',ui.split('SmartScan.refresh(',1)[1].split('},"',1)[0])
        scan=java('SmartScan')
        self.assertEqual(scan.count('.startScan()'),1)
        self.assertNotIn('.startScan()',scan.split('static SmartRadioHints refresh(')[0])
        for marker in ('getScanResults()', 'getWifiSsid()', 'elapsedRealtimeNanos()',
                       'unregisterReceiver(', 'TimeUnit.MILLISECONDS', 'cancelled.getAsBoolean()'):
            self.assertIn(marker,scan)
        self.assertNotRegex(scan,r'SetupLog|SharedPreferences|android\.util\.Log|requestNetwork|setWifiEnabled|bindProcess|SmartProvision|password')
        self.assertIn('android.permission.CHANGE_WIFI_STATE',(SRC.parents[3]/'AndroidManifest.xml').read_text(encoding='utf8'))


    def test_two_distinct_local_steps_before_preparation(self):
        ui=java('SmartSetupActivity')
        self.assertIn('private void accessPoint(',ui)
        entry,rest=ui.split('private void form(',1)[1].split('private void accessPoint(',1)
        point=rest.split('private final class RadioPicker',1)[0]
        self.assertIn('stageDraft(',entry)
        self.assertIn('SmartEncoding.validPassword(',entry)
        self.assertNotRegex(entry,'Access point address|BSSID|new RadioPicker|SmartScan|prepare[(]')
        self.assertIn('step(2);title("Select an access point")',point)
        self.assertNotIn('button("Back"',point)
        self.assertNotIn('go Back',point)
        self.assertNotIn('form(wifi',point)
        self.assertEqual(point.count('button("Cancel",this::finish)'),2)
        self.assertIn('draftRadio=bssid',point)
        self.assertIn('if(!wifiPermission())return;',point)
        self.assertIn('if(!wifiPermission())return;',entry)
        self.assertIn('if(!wifiPermission())return;',ui.split('button("Connect"',1)[1].split('new SmartProvision',1)[0])
        self.assertNotRegex(point,'stageDraft[(]|draftPassword[(]|getScanResults[(]|input[(]"Wi-Fi password')
        self.assertNotIn('SmartScan.cached(',ui.split('private void form(',1)[0])
        self.assertIn('SmartScan.cached(',rest)
        self.assertIn('checkOnReturn=true;',ui.split('private void settings(',1)[1].split('private boolean permitted',1)[0])


if __name__=='__main__':unittest.main()
