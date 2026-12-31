import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import * as smart from '../app/src/setup-smart.js';
import * as mac from '../app/src/setup-mac.js';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const ui=read('app/public/setup-wizard.js');
const part=(a,b)=>ui.slice(ui.indexOf(a),ui.indexOf(b,ui.indexOf(a)+a.length));

test('Smart Location notices name the permission, with a user-opened Settings button',()=>{
 const help=part('function smartHelp(','function permission(');
 assert.ok(help.includes("macHost?'Enable Location Services':'Allow location access'"));
 assert.ok(help.includes('Windows requires location access to find nearby Wi-Fi networks.'));
 assert.ok(help.includes('Let apps access your location') && help.includes('Let desktop apps access your location'));
 assert.doesNotMatch(help,/openSettings\(|setTimeout\(|Allow Wi-Fi access/);
 assert.ok(part('function pendingMacAccess(','async function checkSmart(').includes('Check location access'));
});
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('Windows name inventory filters 2.4 GHz infrastructure and age, without disclosing radios',{skip:process.platform!=='win32'},()=>{
 const source=read('app/src/setup-wlan.cs');assert.ok(source.includes('ClassifyNames('));
 const script=`$ErrorActionPreference='Stop';Add-Type -LiteralPath $env:SOURCE
 $a=New-Object byte[] (8+9*360);[BitConverter]::GetBytes($a.Length).CopyTo($a,0);$a[4]=9
 foreach($i in 0..8){$p=8+360*$i;$a[$p]=1;$a[$p+4]=65+$i;$a[$p+40]=2;$a[$p+45]=1+$i;$a[$p+48]=1
 [BitConverter]::GetBytes(2437000).CopyTo($a,$p+92);[BitConverter]::GetBytes([long]900000000).CopyTo($a,$p+80)}
 $a[372]=65;[BitConverter]::GetBytes(5180000).CopyTo($a,8+2*360+92);$a[1088]=0;$a[1496]=2;$a[1848]=1
 [BitConverter]::GetBytes([long]1).CopyTo($a,2248);[BitConverter]::GetBytes([long]990000000).CopyTo($a,2608);$a[2888]=33
 $r=[LumatessWlan]::ClassifyNames($a,1000000000,950000000)
 if(($r.names -join ',') -cne 'SA==,QQ==' -or $r.matches.Count -ne 0){throw 'unexpected network list'}
 $a[4]=10;if([LumatessWlan]::ClassifyNames($a,1000000000,0).status -ne 'invalid'){throw 'bad length'}
 if([LumatessWlan]::Classify($a,'',1000000000,0).status -ne 'invalid'){throw 'empty filter'}`;
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,SOURCE:fileURLToPath(new URL('../app/src/setup-wlan.cs',import.meta.url))}});
});
const choice='a'.repeat(64),signal=new AbortController().signal;
const wired={choice,wired:true,ssid:'',bssid:''};
const station={choice,interface:'en0',ssid:'Home',band:'5',crossBand:true,bssid:'02:01:02:03:04:05'};
const enc=name=>Buffer.from(name).toString('base64');
test('Mac cached names are bound to the selected station, checked on both sides of the native read',async()=>{
 assert.equal(typeof mac.macNetworkNames,'function');
 let grant='allowed';
 const payload={ssid64:enc('Home'),radio:station.bssid,band:'5',names:[enc('Home'),enc('Other')]};
 const os={authorization:()=>grant,linkState:()=> 'connected',radioHints:async(...args)=>{
  assert.deepEqual(args,['en0',false,true]);return JSON.stringify(payload);
 }};
 assert.deepEqual((await mac.macNetworkNames(station,os)).names,payload.names);
 for(const band of ['2.4','6']){
  payload.band=band;assert.equal((await mac.macNetworkNames(station,os)).status,'changed');
  assert.deepEqual((await mac.macNetworkNames({...station,band},os)).names,payload.names);
 }
 payload.band='5';payload.radio='02:01:02:03:04:06';assert.equal((await mac.macNetworkNames(station,os)).status,'changed');
 payload.radio=station.bssid;os.radioHints=async()=>{grant='denied';return JSON.stringify(payload);};
 assert.equal((await mac.macNetworkNames(station,os)).status,'denied');
 const src=read('platforms/desktop/mac-wifi.m');assert.match(src,/namesOnly[^]*kCWChannelBand2GHz[^]*base64EncodedStringWithOptions/);
});
test('name lookup accepts only an offered adapter; native results are bounded, exact and name-only',async()=>{
 assert.equal(typeof smart.networkNames,'function');
 const req={mode:'names',choice},valid=[' a ','a','A','網路','W'.repeat(32),'<Office>'];
 const names=[...valid,'a','  ','','Tittle-AP','<unknown ssid>','bad\n','X'.repeat(33),'a\u202eb'].map(enc).concat(['/w==','bad!']);
 const query=(reply,rows=[wired],request=req,platform='win32')=>smart.networkNames(rows,request,signal,{platform,native:async()=>reply});
 const ok={status:'recent',names,error:0,other:'private'};
 const result=await query(ok);assert.deepEqual(result,{status:'recent',error:0,names:[...valid].sort((x,y)=>x.localeCompare(y))});
 for(const rows of [[],[wired,wired],[{...wired,blocked:true}]])assert.equal((await query(ok,rows)).status,'changed');
 for(const bad of [{ssid:'Home'},{refresh:true},{password:'no'},{choice:'z'},{mode:'x'}])assert.equal((await query(ok,[wired],{...req,...bad})).status,'invalid');
 for(const bad of [{status:'denied',error:5},{status:'changed'},{status:'no-adapter'},{error:5},{names:Array(129).fill(enc('never'))}])assert.deepEqual((await query({...ok,...bad})).names,[]);
 assert.equal((await query({...ok,status:'denied',error:5})).status,'denied');
 assert.equal((await query(ok,[wired],req,'darwin')).status,'invalid');
 assert.equal((await query(ok,[station],req,'darwin')).names.length,valid.length);
 const abort=new AbortController();const late=smart.networkNames([wired],req,abort.signal,{platform:'win32',native:()=>new Promise(()=>{})});abort.abort();
 assert.equal((await late).status,'cancelled');
});
test('names share desktop-only cancellation, cooldown and operation guards; diagnostics log only counts',()=>{
 const source=read('app/src/setup-session.js').split("if(action==='smart-radios'){")[1].split("if(action==='smart-prepare')")[0];
 assert.match(source,/readingRadios[^]*lastScan[^]*AbortSignal.timeout\(7500\)[^]*networkNames\(offered,b,signal\)[^]*original!==offered/);
 assert.doesNotMatch(source,/note\([^\n]*(?:\.names|\.ssid|\.password)/);
 const helper=read('app/src/setup-smart.js').split('async function nativeNames(')[1].split('export async function networkNames')[0];
 assert.match(helper,/::Names\(/);assert.doesNotMatch(helper,/\.password|LUMA_NAME64|LUMA_RADIO/);
});
test('only a known connection can suggest home Wi-Fi; a wired sender stays wired',()=>{
 const body=ui.match(/^function homeSuggestion\([^]*?^\}/m)?.[0];assert.ok(body);
 const suggest=runInNewContext(`(${body})`);
 for(const band of ['2.4','5','6']){
  const row={...station,band};assert.equal(suggest(row,[row]),'Home');assert.equal(suggest(wired,[wired,row]),'Home');
 }
 const other={...station,ssid:'Other'};
 assert.equal(suggest(wired,[wired,station,other]),'');assert.equal(suggest(wired,[wired,station,{...station}]),'Home');
 for(const item of [{blocked:true},{ssid:'Tittle-AP'},{ssid:''},{band:'unknown'},{bssid:''}])assert.equal(suggest(wired,[wired,{...station,...item}]),'');
 assert.equal(suggest(wired,[wired]),'');assert.equal(wired.ssid,'');
});
test('B5-030: an eligible Ethernet sender can proceed without a powered Wi-Fi adapter',()=>{
 const problem=runInNewContext(part('function requestAtEntry(','function nameReadProblem(')+'\nentryProblem');
 for(const link of ['radio-off','no-adapter']){
  assert.equal(problem({link},true,true),'',link);
  assert.equal(problem({link},false,true),link);
  assert.equal(problem({link,accessDenied:true},true,true),'denied');
 }
 assert.equal(problem({link:'disconnected'},true,true),'');
 assert.equal(problem({link:'disconnected'},false,true),'disconnected');
 assert.equal(problem({accessDenied:true},true,true),'denied');
 assert.equal(problem({link:'no-adapter'},true,false),'');
 assert.equal(problem({link:'no-adapter'},false,false),'no-adapter');
 assert.equal(problem({link:'service-off'},true,true),'service-off');
 // An Ethernet-only PC need not run WLAN AutoConfig. Denial still wins.
 assert.equal(problem({link:'service-off'},true,false),'');
 assert.equal(problem({link:'radio-off',accessDenied:true},true,false),'denied');
 const pre=part('async function checkSmart(','function radioNotice(');
 assert.match(pre,/entryProblem\([^]*smartHelp\([^]*mode:'names'[^]*!live\(generation\)[^]*details\(sender\)/);
 assert.doesNotMatch(pre,/\.password|saveDraft\(|setup\/start|\.begin\(/);
});
test('B5-030: only manual wired entry skips both scan stages, not the receiver or access checks',()=>{
 const policy=part('function requestAtEntry(','function nameReadProblem(');
 const manual=runInNewContext(policy+'\nmanualEthernet');
 const request=runInNewContext(policy+'\nrequestAtEntry');
 for(const link of ['radio-off','no-adapter']){
  assert.equal(manual(true,link,true),true);
  assert.equal(request(true,link),false);
  assert.equal(manual(false,link,true),false);
 }
 assert.ok(manual(true,'unknown',false)); // confirmed absent by the separate inventory
 for(const link of ['unknown','connected','disconnected','denied','service-off',undefined]){
  assert.equal(manual(true,link,true),false);
  assert.equal(manual(true,link,undefined),false);
 }
 const entry=part('async function checkSmart(','function radioNotice(');
 assert.match(entry,/api\('setup\/smart-prepare'[^]*if\(!ready\)[^]*manualEthernet\(sender.wired,data.link,apWifiAvailable\)/);
 assert.match(entry,/sender=\{\.\.\.sender,manualOnly:true\}[^]*else if\(apWifiAvailable[^]*mode:'names'/);
 assert.match(entry,/if\(access.blocked\)return smartHelp\('denied',checkSmart\);[^]*manualOnly:true/);
 const ap=part('function accessPoint(','function connectButton(');
 assert.match(ap,/const manualOnly=sender.wired && sender.manualOnly===true/);
 assert.match(ap,/if\(manualOnly\)title.textContent='Enter the access point'/);
 assert.match(ap,/advanced.open=!radio.value/);
 assert.match(ap,/!validMac\(bssid\)[^]*matchesSender\(sender,ssid,bssid\)[^]*draft.bssid=bssid;prepare\(\)/);
 assert.doesNotMatch(part('function connectButton(','async function lifetime('),/manualOnly/);
});
test('step 1 gets editable, non-persistent choices only after the live check; an edit never moves a password',()=>{
 const entry=part('async function checkSmart(','function radioNotice(');
 assert.match(entry,/homeHint=homeSuggestion\(sender,networks\)[^]*details\(sender\)[^]*if\(names.length\)namePicker\(input,names\)/);
 assert.doesNotMatch(entry,/innerHTML|localStorage|sessionStorage/);
 const picker=part('function namePicker(','function radioNotice(');
 assert.match(picker,/combobox[^]*aria-controls[^]*aria-expanded/);
 assert.match(picker,/node\(list,'div',name\)/);
 assert.match(picker,/ArrowDown[^]*ArrowUp[^]*Enter[^]*Escape/);
 assert.match(picker,/input.value=name;[^]*input.dispatchEvent\(new Event\('input'/);
 assert.doesNotMatch(picker,/innerHTML|\bapi\(|setup\/start|localStorage|\.password|\.begin\(/);
 const form=part('function details(sender)','function accessPoint(');
 assert.match(form,/ssid.value=draft\?\.ssid \?\? \(sender\?\.ssid \|\| homeHint\)/);
 assert.match(form,/\n    ssid.addEventListener\('input'[^]*password.value=''[^]*password.disabled/);
 assert.match(form,/sender\?\.ssid && sender.ssid!==network[^]*return invalid/);
 assert.doesNotMatch(form,/ssid.readOnly|ssid.disabled|\.names\[0\]/);
});
test('incomplete wired scans cannot lead to password entry; empty successful scans still allow hidden names',()=>{
 const src=ui.match(/^function nameReadProblem\([^]*?^\}/m)?.[0];assert.ok(src);
 const problem=runInNewContext(`(${src})`);
 for(const status of ['no-match','other-band','stale','ok','recent'])assert.equal(problem(status,true,false),false);
 for(const status of ['unavailable','busy','timeout','cooldown','scan-failed','list-error','invalid']){
  assert.ok(problem(status,true,false));assert.ok(problem(status,false,true));
 }
 for(const status of ['denied','radio-off','service-off','changed','no-adapter'])assert.ok(problem(status,false,false));
 assert.equal(problem('unavailable',false,false),false);
});
test('a different wireless network requires the user to switch, then recheck without submitting',()=>{
 const form=part('function details(sender)','function accessPoint(');
 assert.match(form,/mismatch[^]*password\.disabled=toggle\.disabled=mismatch[^]*openWifi\.hidden=!mismatch/);
 assert.match(form,/if\(password.value\)\{[^]*password\.value=''[^]*expiredPassword=false/);
 assert.match(form,/event\.isTrusted[^]*openSettings\(token,checkSmart,false\)/);
 assert.match(form,/if\(mismatch\)onReturn\(checkSmart\)/);
});
