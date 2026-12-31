import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

// Source wiring and pure rules only: never mount a wizard or submit a form.
const ui=readFileSync(new URL('../app/public/setup-wizard.js',import.meta.url),'utf8');
function section(from,to){
 const start=ui.indexOf(from), end=ui.indexOf(to,start+from.length);
 assert.ok(start>=0 && end>start,`missing ${from} → ${to}`);
 return ui.slice(start,end);
}
test('both methods collect home details before the waterfall; Continue is not a submission',()=>{
 const choose=section('function choose()', 'function onReturn(');
 assert.ok(choose.includes("if(smart)void checkSmart();else void homeDetails();"));
 assert.doesNotMatch(choose,/prepare\(/);
 const form=section('function details(sender)', 'function connectButton(');
 assert.ok(form.includes('Enter your 2.4 GHz home Wi-Fi details first'));
 assert.match(form,/radio\.value=.*crossBand/);
 assert.match(form,/ssid\.value=draft\?\.ssid \?\? \(sender\?\.ssid \|\| homeHint\)/);
 assert.match(form,/button\(actions,'Continue'[\s\S]*saveDraft\([\s\S]*prepare\(\)/);
 assert.doesNotMatch(form,/lumatessBeginSetup|setup\/start|void start\(|\.begin\(/);
 const confirm=section('function connectButton(', 'async function lifetime(');
 assert.ok(confirm.includes("function connectButton(token,label='Connect')"));
 assert.match(confirm,/button\(actions,label[\s\S]*!event\.isTrusted[\s\S]*!live\(token\)[\s\S]*!document\.hasFocus\(\)[\s\S]*requireDraft\(\)[\s\S]*lumatessBeginSetup[\s\S]*void start\(/);
 assert.equal(ui.match(/void start\(/g)?.length,1);
});
test('preparation and AP handoff keep manual confirmation distinct from checking',()=>{
 const prepare=section('function prepare()', 'async function checkAP()');
 assert.match(prepare,/Prepare your Tittle[\s\S]*white waterfall animation[\s\S]*yellow waterfall animation/);
 assert.ok(prepare.includes("settings('Open Wi-Fi settings',checkAP)"));
 const check=section('async function checkAP()', 'async function checkSmart(');
 assert.match(check,/if\(!ready\)return wrongWifi[\s\S]*Connect your Tittle[\s\S]*connectButton\(step\)/);
 assert.doesNotMatch(check,/start\(|passwordWarning|setup-warn|trust this hotspot|setup\/start/);
 assert.ok(ui.includes("screen('Return to your home Wi-Fi'"));
});
test('only affirmative Windows absence disables AP; Ethernet uses manual targeting',()=>{
 assert.match(ui,/apWifiAvailable=data\?\.apWifiAvailable!==false/);
 assert.match(ui,/option\.disabled=!apWifiAvailable/);
 assert.match(ui,/Requires a Wi-Fi adapter/);
 assert.doesNotMatch(ui,/if\(sender && !sender.wired\)button\(actions,'Check Wi-Fi'/);
 assert.ok(ui.includes('Private network'));
});

test('Smart preparation has a read-only summary and only Cancel for exit; AP shows only the verified hotspot before send',()=>{
 const prepare=section('function prepare()', 'async function checkAP()');
 const smart=prepare.split('}else{')[0];
 assert.match(smart,/draft\.ssid[\s\S]+passwordWarning\(\)[\s\S]+connectButton\(token\)/);
 assert.doesNotMatch(smart,/editDetails|draft\.password|['"]Edit['"]/);
 assert.doesNotMatch(ui,/['"]Back['"]|panel\.back\b/);
 assert.match(prepare,/cancelButton\(\)/);
 const check=section('async function checkAP()', 'async function checkSmart(');
 assert.doesNotMatch(check,/draft\.ssid|summary\(|editDetails|['"]Edit['"]/);
 assert.doesNotMatch(ui,/editingHotspot|editDetails|['"]Edit['"]/);
 assert.match(prepare,/winAPPrepare \|\| macHost[^]*connectButton\(token,'Send Wi-Fi details to Tittle'\);send.disabled=true/);
 assert.match(check,/if\(!ready\)return wrongWifi[^]*'Tittle-AP'[^]*'Network details'[^]*panel\.send\.disabled=false/);
 assert.match(ui,/if\(homeNetwork\)summary\(homeNetwork\)/);
});
test('expiry is bounded even after suspension and does not renew on settings return',()=>{
 const code=section('function withinDraftWindow(', '\n}');
 const live=runInNewContext(`(${code}\n})`);
 const bounds={expires:310000,wallExpires:800000};
 assert.equal(live(bounds,309999,799999),true);
 for(const times of [[310000,799999],[309999,800000],[310001,400000],[1,900000]])assert.equal(live(bounds,...times),false);
 assert.equal(live(undefined,1,1),false);
 assert.match(ui,/draft\?\.expires \?\? now\+draftLifetime/);
 assert.ok(ui.includes('forgetDraft();') && ui.includes('setTimeout(expireDraft,'));
 assert.doesNotMatch(ui,/localStorage|sessionStorage|JSON\.stringify\(draft|uiNote\([^\n]*(?:draft|password\.value)/);
});
test('manual fields cannot contradict the observed Wi-Fi sender',()=>{
 const code=section('function matchesSender(', '\n}');
 const matches=runInNewContext(`(${code}\n})`);
 const radio={ssid:'Home',bssid:'02:ab:cd:12:34:56'};
 assert.ok(matches(radio,'Home','02:AB:CD:12:34:56'));
 assert.ok(!matches(radio,'Other',radio.bssid));
 assert.ok(!matches(radio,'Home','02:ab:cd:12:34:57'));
 assert.ok(!matches({...radio,crossBand:true},'Home',radio.bssid));
 assert.ok(matches({...radio,crossBand:true},'Home','02:ab:cd:12:34:57'));
 assert.ok(matches({wired:true},'Home',radio.bssid));
 assert.ok(matches({ssid:'',bssid:''},'Home',radio.bssid));
});

test('verified AP review displays only vetted hotspot metadata; metadata cannot grant readiness',()=>{
 const session=readFileSync(new URL('../app/src/setup-session.js',import.meta.url),'utf8');
 const code=session.match(/^function hotspotDisplay\([^]*?^\}/m)?.[0];
 assert.ok(code);
 const display=runInNewContext(`(${code})`,{isIPv4:s=>s==='192.0.2.7',usableMac:m=>m==='02:ab:cd:12:34:56'});
 const valid={ssid:'Tittle-AP',bssid:'02:ab:cd:12:34:56',localIp:'192.0.2.7',unexpected:'untrusted'};
 assert.deepEqual({...display(valid)},{bssid:valid.bssid,localIp:valid.localIp});
 assert.deepEqual({...display({...valid,ssid:'Other'})},{});
 assert.deepEqual({...display({...valid,bssid:'invalid',localIp:'invalid'})},{});
 assert.ok(ui.includes("['Hotspot BSSID',hotspot.bssid]"));
 assert.doesNotMatch(section('function connectButton(', 'async function lifetime('),/hotspot\./);
});
test('leaving settings destroys unsent drafts; AP credentials are entered before preparation only',()=>{
 assert.match(ui,/window\.addEventListener\('hashchange',[\s\S]*location\.hash!=='#settings'[\s\S]*close\(\)/);
 assert.ok(ui.includes('if(!sender && !draft)'));
 assert.ok(ui.includes('if(sender){draft.manual=Boolean(keep);return accessPoint(true);}') && ui.includes('prepare();'));
 assert.match(ui,/if\(!live\(token\)\)return;[^]*if\(edited \|\| password.value \|\| expiredPassword\)return;[^]*ssid.value=data.ssid/);
});
test('Mac authorization happens before suggesting a home network, never during mounting',()=>{
 const visit=section('async function homeDetails()', 'function passwordWarning(');
 assert.match(visit,/if\(macWifiAutofill\)[\s\S]*await macPermission\(\)[\s\S]*!live\(token\)[\s\S]*permission\(homeDetails,[\s\S]*ap-home-hint/);
 assert.doesNotMatch(section('async function mount()', 'async function launchSetup('),/await macPermission\(/);
});
test('an unattended form cannot retain typed secrets indefinitely or survive a closed window',()=>{
 const details=section('function details(sender)', 'function connectButton(');
 assert.match(details,/password\.addEventListener\('input',armIdleExpiry/);
 assert.match(details,/clearTimeout\(idleTimer\)/);
 assert.match(ui,/dialog\.addEventListener\('close',[\s\S]*forgetDraft\(\)/);
});
test('Windows chooser consumes fresh adapter availability without probing on startup or using WLAN association',()=>{
 const menu=section('function choose()', 'function onReturn(');
 assert.ok(menu.includes("api('setup/ap-wifi-presence',undefined,controller.signal)"));
 assert.match(menu,/if\(!smart && winAPPrepare\)[\s\S]*if\(!live\(token\)\)return;[\s\S]*apWifiAvailable=data\?\.apWifiAvailable!==false/);
 assert.doesNotMatch(section('async function mount()', 'function choose()'),/ap-wifi-presence/);
 assert.match(menu,/!event\.isTrusted \|\| option\.disabled/);
});
test('Android AP confirmation retains hotspot details and explicit Connect without home details or Edit',()=>{
 const src=name=>readFileSync(new URL('../platforms/android-test/src/local/lumatess/preview/'+name+'.java',import.meta.url),'utf8');
 const ap=src('ApSetupActivity'), screen=src('SetupScreen');
 assert.doesNotMatch(ap,/Only continue if you trust this hotspot|Its name doesn’t verify/);
 const form=ap.slice(ap.indexOf('private void form(ApWifiLink link)'),ap.indexOf('final int formEpoch'));
 assert.match(form,/title\("Connect your Tittle"\)[^]*details\("Tittle-AP",/);
 assert.doesNotMatch(form,/summary\(|this::yourWifi|"Edit"|text\(draftSsid/);
 assert.match(ap,/step\(5\);title\("Return to your home Wi-Fi"\)[^]*summary\(home\);/);
 assert.match(screen,/void stageDraft\([\s\S]*armDraftDeadline\(\);/);
 assert.doesNotMatch(screen.slice(screen.indexOf('void beginDraft('),screen.indexOf('private void armDraftDeadline(')),/postDelayed|elapsedRealtime/);
});
test('an idle Android password is cleared without starting a preparation countdown while looking up a BSSID',()=>{
 const src=readFileSync(new URL('../platforms/android-test/src/local/lumatess/preview/SetupScreen.java',import.meta.url),'utf8');
 assert.match(src,/void watchIdlePassword\(EditText field\)[\s\S]*draftDeadline==0 && field\.length\(\)>0/);
 assert.ok(src.includes('draftTimer.removeCallbacks(expireEditor)'));
 assert.ok(src.includes('watchIdlePassword(e);'));
});

test('Smart separates credentials, access point choice, preparation, sending and receipt',()=>{
 const entry=section('function details(sender)','function accessPoint(');
 assert.match(entry,/Wi-Fi name \(SSID\)[^]*Wi-Fi password[^]*Show password[^]*passwordWarning\(\)[^]*saveDraft\([^]*accessPoint\(/);
 assert.doesNotMatch(entry,/field\('Access point|BSSID|radioPicker\(|Advanced Wi-Fi settings|smart-radios/);
 const target=section('function accessPoint(','function connectButton(');
 assert.match(target,/screen\('Select an access point',2\)/);
 assert.match(target,/Advanced Wi-Fi settings[^]*Access point address \(BSSID\)/);
 assert.match(target,/matchesSender\(sender,[^]*draft\.bssid=[^]*prepare\(\)/);
 assert.doesNotMatch(target,/'Back'|editDetails/);assert.match(target,/cancelButton\(\)/);
 assert.doesNotMatch(target,/draft\.password|password\.value|saveDraft\(|setup\/start|nativeVisit\.begin|connectButton\(/);
 assert.ok(ui.includes("method==='ap' && !inline?6:5"));assert.ok(ui.includes("method==='smart'?3:2"));
 assert.ok(ui.includes(' · 5 of 5') && ui.includes(' · 6 of 6'));
});
test('desktop recovery waits for a trusted Settings click, rechecks on return and cannot send',()=>{
 const help=section('function smartHelp(', 'function permission(');
 assert.match(help,/Location services[^]*desktop apps/);assert.match(help,/Location Services/);
 assert.match(help,/Open Location settings/);assert.match(help,/Open Wi-Fi settings/);
 assert.doesNotMatch(help,/openSettings\(|nativeVisit\.|access\.auto/);
 assert.match(help,/settings\(macHost\?'Open Location Services':'Open Location settings',check,true\)/);
 assert.match(help,/settings\('Open Wi-Fi settings',check\)/);
 assert.match(help,/retry\(check,'secondary'\);cancelButton\(\);onReturn\(check\)/);
 assert.match(section('function settings(', 'function retry('),/if\(event\.isTrusted\)void openSettings\(token,check,permissions\)/);
 assert.match(section('function returned(', 'async function openSettings('),/pending\?\.left[^]*live\(pending.token\)[^]*pendingReturn=null[^]*pending\.check\(\)/);
 assert.doesNotMatch(help,/'Back'|connectButton\(|\.begin\(|saveDraft\(|\.password/);
 const open=section('async function openSettings(', 'function settings(');
 assert.match(open,/!live\(token\)[^]*document\.hidden[^]*onReturn\(check\)[^]*nativeVisit\.permissions\(\)/);
 const picker=section('function radioPicker(', 'function details(sender)');
 assert.match(picker,/accessRecovery\([^]*access\.pane[^]*smartHelp\(/);
 assert.match(picker,/cooldown/);assert.doesNotMatch(picker,/saveDraft\(|prepare\(|connectButton\(|\.begin\(/);
 assert.match(section('function accessPoint(','function connectButton('),/pending \|\| access.blocked/);
 assert.match(section('function connectButton(', 'async function lifetime('),/access\.blocked[^]*lumatessBeginSetup/);
});
test('Mac permissions and Windows permission dialogs are not interchangeable',()=>{
 const check=section('async function checkSmart(', 'function radioPicker(');
 assert.match(check,/macWifiAutofill[^]*await macPermission\(\)[^]*!live\(token\)[^]*smartHelp\('denied'/);
 const help=section('function smartHelp(', 'function permission(');
 assert.match(help,/macHost\?'Open Location Services':'Open Location settings'/);
 assert.match(help,/macHost\?'System Settings':'Settings'/);
 assert.doesNotMatch(help,/ms-settings|\.begin\(|saveDraft\(/);
});
