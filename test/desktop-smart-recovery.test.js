import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const ui=read('app/public/setup-wizard.js');
function policy(name){
 const code=ui.match(new RegExp('^function '+name+'\\([^]*?^\\}','m'))?.[0];
 assert.ok(code,'missing '+name);return runInNewContext(`(${code})`);
}
test('denial then radio-off changes only the help panel, never launches Settings or clears the denial',()=>{
 const decide=policy('accessRecovery');let state={};
 for(const [status,pane,blocked] of [
   ['denied','location',true],['denied','location',true],
   ['radio-off','wifi',true],['radio-off','wifi',true],
   ['disconnected','wifi',true],['timeout','',true],
   ['no-match','',false],['denied','location',true],['ok','',false]]){
  state=decide(state,status);assert.deepEqual({...state},{pane,blocked},status);
 }
 for(const status of ['stale','timeout','unavailable','service-off','no-adapter','invalid','busy','cooldown','unknown-band'])
  assert.equal(decide({},status).pane,'');
});

test('Windows requests Wi-Fi access inside Lumatess, not PowerShell, on a foreground Smart action only',()=>{
 const main=read('platforms/desktop/main.cjs'),bridge=read('platforms/desktop/smart-visit.cjs');
 assert.match(bridge,/requestWifiAccess:\(\)=>ipcRenderer.invoke\('smart-visit','request-access'\)/);
 const handler=main.slice(main.indexOf("ipcMain.handle('smart-visit'"),main.indexOf("if(action==='begin')"));
 assert.match(handler,/event.senderFrame!==wc.mainFrame[^]*action==='request-access'[^]*!foreground\(visit\)[^]*wc.getURL\(\)!==origin\+'\/#settings'[^]*windowsWifiAccess/);
 assert.doesNotMatch(main.slice(main.indexOf('async function desktopStartup'),main.indexOf('async function start()')),/windowsWifiAccess|requestWifiAccess/);
 const source=read('platforms/desktop/win-wifi.cpp');
 assert.match(source,/WiFiAdapter::RequestAccessAsync\(\)/);assert.doesNotMatch(source,/Geolocator|GetGeoposition|WlanScan|\.get\(/);
 assert.match(source,/AsyncStatus::Started/);assert.match(source,/DeniedByUser/);
 const packaging=read('platforms/desktop/build_windows.py');
 assert.match(packaging,/win-wifi\.cpp/);assert.match(packaging,/win-wifi\.node/);assert.match(packaging,/windowsapp\.lib/i);
});

import {readWindowsWlan,radioReport} from '../app/src/setup-smart.js';
import * as mac from '../app/src/setup-mac.js';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('radio power requires complete positive evidence, never just an empty list',{skip:process.platform!=='win32'},()=>{
 assert.match(read('app/src/setup-wlan.cs'),/public static string DecodePower/);
 const source=fileURLToPath(new URL('../app/src/setup-wlan.cs',import.meta.url));
 const script=`$ErrorActionPreference='Stop';Add-Type -LiteralPath $env:SOURCE
 $a=New-Object byte[] 28;$a[0]=2;$a[16]=1;$a[8]=2;$a[12]=1;$a[20]=1;$a[24]=2
 if([LumatessWlan]::DecodePower($a) -cne 'radio-off'){throw 'both off'}
 $a[24]=1;if([LumatessWlan]::DecodePower($a) -cne 'on'){throw 'one on'}
 $a[20]=0;if([LumatessWlan]::DecodePower($a) -cne 'unknown'){throw 'unknown radio'}
 $a[0]=3;if([LumatessWlan]::DecodePower($a) -cne 'unknown'){throw 'truncated'}
 $a[0]=0;if([LumatessWlan]::DecodePower($a) -cne 'unknown'){throw 'empty'}`;
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,SOURCE:source}});
});
test('native availability is separate from the eligible sender list on both systems',async()=>{
 for(const power of ['radio-off','disconnected','unknown','private-string']){
  let result;await readWindowsWlan(async()=>({stdout:JSON.stringify({rows:[],active:0,power})}),null,null,{includeBand:true,onLink:s=>result=s});
  const expected=['radio-off','disconnected'].includes(power)?power:'unknown';
  assert.equal(result,expected);assert.equal(mac.macLinkState({linkState:()=>power}),expected);
 }
 assert.equal(mac.macLinkState({linkState(){throw Error('not a denial');}}),'unknown');
 assert.match(read('platforms/desktop/mac-wifi.m'),/\.utf8name = "linkState"/);
});
test('a completed stable, empty Mac scan is a miss, not a timeout or permission denial',async()=>{
 const station={ssid:'Home',bssid:'02:01:02:03:04:05',interface:'en0',band:'5',crossBand:true,choice:'a'.repeat(64)};
 const raw={ssid64:'SG9tZQ==',radio:station.bssid,band:'5',matches:[]};
 const binding={authorization:()=> 'allowed',radioHints:async()=>JSON.stringify(raw)};
 const scan=()=>radioReport([station],{ssid:'Home',choice:station.choice,refresh:true},new AbortController().signal,
   {platform:'darwin',native:()=>mac.macRadioReport(station,true,binding)});
 assert.equal((await scan()).status,'no-match');raw.band='6';assert.equal((await scan()).status,'changed');
 binding.authorization=()=> 'denied';assert.equal((await scan()).status,'denied');
 binding.authorization=()=> 'allowed';binding.radioHints=async()=> '{}';assert.equal((await scan()).status,'unavailable');
});

test('only confirmed off, disconnected or hotspot needs Wi-Fi settings; unknown band stays distinct',()=>{
 const problem=policy('linkProblem');
 for(const link of ['radio-off','disconnected','service-off','no-adapter'])assert.equal(problem({link,networks:[]}),link);
 for(const link of [undefined,'connected','unknown','invalid'])assert.equal(problem({link,networks:[]}),'unavailable');
 assert.equal(problem({link:'connected',networks:[{ssid:'Tittle-AP'}]}),'disconnected');
 assert.equal(problem({networks:[{band:'unknown'}]}),'unknown-band');
});
test('consent precedes credentials on Ethernet and Wi-Fi; a changed wireless link cannot inherit a draft',()=>{
 const same=policy('sameDraftLink'),ask=policy('requestAtEntry');
 const sender={choice:'a',ssid:'home',band:'5',bssid:'02:12:34:56:78:9a',interface:'wifi'};
 assert.equal(ask(true,'connected'),true);assert.equal(ask(true,'disconnected'),true);
 for(const link of ['no-adapter','service-off','radio-off'])assert.equal(ask(true,link),false);
 assert.equal(ask(false,'unknown'),false);assert.equal(ask(true,'unknown'),true);
 assert.ok(same(sender,{...sender}));
 for(const field of Object.keys(sender))assert.ok(!same(sender,{...sender,[field]:'other'}));
 assert.ok(!same(sender,{...sender,wired:true}));
 const consent=ui.slice(ui.indexOf('async function requestWindowsAccess'),ui.indexOf('async function checkSmart('));
 assert.match(consent,/document.hasFocus\(\)[^]*nativeVisit.requestWifiAccess\(\)[^]*!live\(token\)/);
 assert.doesNotMatch(consent,/setup\/start|\.password|\.begin\(/);
 assert.ok(ui.includes('sameDraftLink(draft.sender,sender)'));
 const entry=ui.slice(ui.indexOf('async function checkSmart('),ui.indexOf('function radioNotice('));
 assert.match(entry,/requestAtEntry\(apWifiAvailable,data.link\)[^]*requestWindowsAccess\(checkSmart\)[^]*details\(sender\)/);
 assert.doesNotMatch(ui.slice(ui.indexOf('function accessPoint(')),/requestWindowsAccess\(/);
});
test('separate remedies for a failed lookup; no network switch, stale denial or credentials in the help screen',()=>{
 const picker=ui.slice(ui.indexOf('function radioPicker('),ui.indexOf('function details(sender)'));
 assert.match(picker,/No 2.4 GHz match/);assert.match(picker,/Wi-Fi search timed out/);
 assert.match(picker,/Open Wi-Fi settings/);assert.match(picker,/draft.manual/);
 const wiredHelp=ui.split("}else if(access.pane==='wifi'){")[1].split('}else if(off)')[0];
 assert.match(wiredHelp,/if\(wired\)[^]*Keep Ethernet connected[^]*You don’t need to join a Wi-Fi network/);
 assert.match(ui,/Enter the access point/);assert.match(ui,/Checking Wi-Fi/);
});

test('Smart and AP preparation offer Cancel without Back on every desktop path',()=>{
 // Isolate the presentation function: no wizard, click handlers, settings or transport run.
 const prepare=ui.match(/^  function prepare\(\)\{[^]*?^  \}/m)?.[0];assert.ok(prepare);
 for(const method of ['ap','smart'])for(const [winAPPrepare,macHost] of [[true,false],[false,true],[false,false]]){
  const actions={},labels=[],noop=()=>{};
  const view={method,winAPPrepare,macHost,main:{},actions,draft:{ssid:'Fixture'},inlineAP:null,
   screen:()=>1,node:()=>({setAttribute:noop}),cue:noop,onReturn:noop,settings:noop,checkAP:noop,
   passwordWarning:noop,connectButton:()=>({}),cancelButton:()=>labels.push('Cancel'),
   button:(parent,label)=>{if(parent===actions)labels.push(label);return {};}};
  runInNewContext(`(${prepare})`,view)();
  assert.deepEqual(labels,['Cancel'],`${method}, Windows: ${winAPPrepare}, Mac: ${macHost}`);
 }
});

test('inline edits survive Settings only on the same verified wireless connection',()=>{
 const picker=ui.slice(ui.indexOf('function radioPicker('),ui.indexOf('function details(sender)'));
 const reselect=picker.slice(picker.indexOf('const reselect='),picker.indexOf('let edited='));
 assert.match(reselect,/valid\(\)[^]*draft\.bssid=edited\?radio\.value:undefined[^]*openSettings\(token,checkSmart,false\)/);
 const check=ui.slice(ui.indexOf('async function checkSmart('),ui.indexOf('function radioPicker('));
 assert.match(check,/sameDraftLink\(draft.sender,sender\)[^]*accessPoint\(true\)[^]*forgetDraft\(\)[^]*details\(sender\)/);
 assert.doesNotMatch(reselect,/password|setup\/start|saveDraft/);
});
test('the Windows native consent owner polls once for overlapping readers and sanitizes failure',async()=>{
 const main=read('platforms/desktop/main.cjs');
 const owner=main.slice(main.indexOf('let pendingWindowsAccess;'),main.indexOf('function desktopSetupOptions()'));
 let calls=[],poll;const binding=begin=>{calls.push(begin);return begin?'pending':'allowed';};
 const access=runInNewContext(owner+'\nwindowsWifiAccess',{require:()=>binding,setTimeout:cb=>{poll=cb;}});
 const a=access(),b=access();assert.equal(a,b);assert.deepEqual(calls,[true]);poll();
 assert.equal(await a,'allowed');assert.deepEqual(calls,[true,false]);
 for(const result of ['denied','restricted','private-detail',undefined]){
  const get=runInNewContext(owner+'\nwindowsWifiAccess',{require:()=>()=>{if(!result)throw Error('private');return result;}});
  assert.equal(await get(),['denied','restricted'].includes(result)?result:'unavailable');
 }
});
test('a deferred Mac decision has a Smart-only waiting screen, with no option to bypass consent',()=>{
 const check=ui.slice(ui.indexOf('async function checkSmart('),ui.indexOf('function radioPicker('));
 assert.match(check,/state==='undecided'\)return pendingMacAccess\(/);
 const help=ui.slice(ui.indexOf('function pendingMacAccess('),ui.indexOf('async function requestWindowsAccess('));
 assert.match(help,/Enable Location Services[^]*Location Services[^]*onReturn\(checkSmart\)/);
 assert.match(help,/!live\(token\)[^]*!document\.hasFocus\(\)[^]*await macPermission\(\)[^]*!live\(token\)/);
 assert.doesNotMatch(help,/Enter manually|setup\/start|nativeVisit\.begin|\.password/);
});
