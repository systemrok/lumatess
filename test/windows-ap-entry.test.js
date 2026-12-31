import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const ui=readFileSync(new URL('../app/public/setup-wizard.js',import.meta.url),'utf8');
function entry(){const text=ui.match(/^async function windowsAPEntry\([^]*?^\}/m)?.[0];assert.ok(text,'Windows AP entry readiness is missing');return runInNewContext(`(${text})`);}
function fixture(rows,access='allowed',reason='checked'){
 const calls=[];const io={live:()=>true,read:async()=>{calls.push('read');return rows.shift()},access:async()=>{calls.push('access');return access},port:async()=>{calls.push('port');return {reason}}};return {io,calls};
}
test('radio off blocks AP entry before password, permission prompt or receiver check',async()=>{
 const {io,calls}=fixture([{link:'radio-off'}]);assert.equal((await entry()(io)).problem,'radio-off');assert.deepEqual(calls,['read']);
});

for(const [label,rows,decision,port,problem,calls] of [
 ['Ethernet + idle Wi-Fi; no home name required',[{link:'disconnected'},{link:'disconnected'}],'allowed','no-wifi',null,['read','access','read','port']],
 ['known readable association',[{link:'associated',readable:true,ssid:'Fixture'}],'unavailable','checked',null,['read','port']],
 ['active adapter with no SSID permits manual entry after permission',[{link:'adapter-up'},{link:'adapter-up'}],'allowed','address',null,['read','access','read','port']],
 ['denied, no credentials requested',[{link:'denied'}],'denied','checked','denied',['read','access']],
 ['permission API unavailable but an independent read succeeds',[{link:'denied'},{link:'associated',readable:true}],'unavailable','profile',null,['read','access','read','port']],
 ['permission still unknown while disconnected',[{link:'disconnected'},{link:'disconnected'}],'unavailable','checked','access-unavailable',['read','access','read']],
 ['native grant does not override WLAN denial',[{link:'denied'},{link:'denied'}],'allowed','checked','denied',['read','access','read']],
 ['busy receiver before form',[{link:'associated',readable:true}],'allowed','port-busy','port-busy',['read','port']],
 ['hardware absent',[{link:'no-adapter'}],'allowed','checked','no-adapter',['read']],
 ['service unavailable',[{link:'service-off'}],'allowed','checked','service-off',['read']],
 ['failed read',[{}],'allowed','checked','unavailable',['read']],
])test(label,async()=>{const f=fixture(rows,decision,port);const result=await entry()(f.io);assert.equal(result.problem,problem);assert.deepEqual(f.calls,calls);});
test('cancelling during readiness discards results and starts no subsequent checks',async()=>{const f=fixture([]);let live=true;f.io.live=()=>live;f.io.read=async()=>{live=false;return {link:'associated',readable:true}};assert.equal(await entry()(f.io),null);assert.deepEqual(f.calls,[]);});

import * as home from '../app/src/setup-home-find.js';
for(const [label,snapshot,expected] of [
 ['powered idle',{active:0,power:'disconnected',rows:[]},{link:'disconnected',readable:false,ssid:''}],
 ['active adapter with no usable name',{active:1,openError:0,rows:[]},{link:'adapter-up',readable:false,ssid:''}],
 ['radio off',{active:0,power:'radio-off',rows:[]},{link:'radio-off',readable:false,ssid:''}],
 ['access refused',{active:1,denied:true,rows:[]},{link:'denied',readable:false,ssid:''}],
 ['one associated network',{active:1,rows:[{ssid64:'SG9tZQ==',bssid:'02:11:22:33:44:55',localIp:'10.0.0.8'}]},{link:'associated',readable:true,ssid:'Home'}],
 ['missing provider result',{}, {link:'unavailable',readable:false,ssid:''}],
])test('passive Windows AP entry snapshot: '+label,async()=>{
 const signal=new AbortController().signal;const result=await home.readWindowsAPEntry(signal,async(_exe,_args,options)=>{assert.ok(_args.at(-1).includes('Inspect($false,$true)'),'AP needs radio power, not band/BSSID selection');assert.equal(options.signal,signal);return {stdout:JSON.stringify(snapshot)}});assert.deepEqual(result,expected);
});

import {createStudioServer} from '../app/src/server.js';
test('AP entry is an empty native Windows POST; no Smart sender or credentials',async t=>{
 for(const platform of ['win32','darwin','web']){
  let calls=0;const server=createStudioServer(platform==='web'?{}:{desktopModes:true,desktopPlatform:platform,authorizeClient:req=>req.headers['x-fixture']==='yes',setupOptions:{readAPEntry:async()=>{calls++;return {link:'disconnected',readable:false,ssid:''}}}});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));t.after(()=>{server.closeAllConnections();return new Promise(ok=>server.close(ok));});
  const base=`http://127.0.0.1:${server.address().port}`;const post=(body={},origin=base,key='yes')=>fetch(base+'/api/setup/ap-entry',{method:'POST',headers:{origin,'content-type':'application/json','x-fixture':key},body:JSON.stringify(body)});
  if(platform!=='win32'){assert.equal((await post()).status,404);continue;}
  assert.equal((await post({},base,'no')).status,403);assert.equal((await post({},'http://wrong.invalid')).status,403);assert.equal((await post({password:'test'})).status,400);assert.equal(calls,0);
  assert.deepEqual(await (await post()).json(),{link:'disconnected',readable:false,ssid:''});assert.equal(calls,1);
 }
});

test('Windows entry renders recovery instead of the password form, success enters the form directly',async()=>{
 const text=ui.match(/^  async function homeDetails\(\)\{[^]*?^  \}/m)[0];
 const trace=[];let calls=0;const ctx={waiting:()=>1,winAPPreflight:true,controller:{signal:{}},live:()=>true,document:{hidden:false,hasFocus:()=>true},macWifiAutofill:false,homeHint:'',details:()=>trace.push('form'),apEntryHelp:problem=>trace.push(problem),api:async(path)=>{trace.push(path);if(path==='setup/ap-entry')return calls++?{link:'associated',readable:true,ssid:'Home'}:{link:'radio-off'};return {reason:'checked'};},windowsAPEntry:entry()};
 const go=runInNewContext(`(${text.trim()})`,ctx);await go();assert.deepEqual(trace,['setup/ap-entry','radio-off']);trace.length=0;await go();assert.deepEqual(trace,['setup/ap-entry','setup/ap-preflight','form']);assert.equal(ctx.homeHint,'Home');
});

test('AP recovery never launches settings itself; every Retry and Settings return rechecks entry',()=>{
 const text=ui.match(/^  function apEntryHelp\([^]*?^  \}/m)[0],check=()=>{};
 for(const [why,heading,action] of [['radio-off','Turn on Wi-Fi','Open Wi-Fi settings'],['denied','Allow location access','Open Location settings'],['port-busy','Setup port in use',null]]){
  const buttons=[],cb=[],titles=[];let cancels=0;const ctx={main:{},homeDetails:check,screen:t=>titles.push(t),node:()=>{},settings:(label,fn)=>{buttons.push(label);cb.push(fn)},retry:fn=>cb.push(fn),cancelButton:()=>cancels++,onReturn:fn=>cb.push(fn)};
  runInNewContext(`(${text.trim()})`,ctx)(why);assert.deepEqual(titles,[heading]);assert.deepEqual(buttons,action?[action]:[]);assert.ok(cb.every(f=>f===check));assert.equal(cancels,1);
 }
});
