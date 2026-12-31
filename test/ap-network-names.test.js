// AP form suggestions only. Synthetic adapters, no setup session or credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import * as smart from '../app/src/setup-smart.js';
const read=n=>readFileSync(new URL('../app/'+n+'.js',import.meta.url),'utf8');
const enc=s=>Buffer.from(s).toString('base64');
const signal=new AbortController().signal;
const values=[' Home ','Home','Home','網路','Tittle-AP','<unknown ssid>','bad\n','a\u202Eb','   ','X'.repeat(33)];
const names=values.map(enc).concat(['/w==','bad!']);
const expected=[' Home ','Home','網路'].sort((a,b)=>a.localeCompare(b));

test('AP Windows names are bounded exact suggestions with no sender, filter or password',async()=>{
 const calls=[];
 const run=async(exe,args,opts)=>{
  calls.push(opts.env);return {stdout:JSON.stringify({status:'recent',error:0,names,radio:'private'})};
 };
 for(const refresh of [false,true]){
  assert.deepEqual(await smart.apNetworkNames(signal,refresh,{platform:'win32',run}),expected);
  const env=calls.at(-1);assert.equal(env.LUMA_REFRESH,refresh?'1':'0');
  assert.deepEqual(Object.keys(env).filter(k=>k.startsWith('LUMA_')),['LUMA_REFRESH']);
 }
 for(const reply of [{status:'denied',error:5,names},{status:'ok',error:0,names:Array(129).fill(enc('bad'))}]){
  assert.deepEqual(await smart.apNetworkNames(signal,false,{platform:'win32',run:async()=>({stdout:JSON.stringify(reply)})}),[]);
 }
 const a=new AbortController();
 const late=smart.apNetworkNames(a.signal,false,{platform:'win32',run:()=>new Promise(()=>{})});
 a.abort();assert.deepEqual(await late,[]);
});

test('AP macOS reuses cached 2.4 GHz hints only on an authorized, stable station',async()=>{
 const row={interface:'en0',bssid:'02:11:22:33:44:55',ssid64:enc('Home'),band:'5'};
 let state='allowed',radio=row.bssid,calls=[];
 const binding={authorization:()=>state,snapshot:()=>JSON.stringify([row]),linkState:()=> 'connected',
  radioHints:async(...args)=>{calls.push(args);return JSON.stringify({...row,radio,names});}};
 const query=()=>smart.apNetworkNames(signal,true,{platform:'darwin',binding});
 assert.deepEqual(await query(),expected);assert.deepEqual(calls,[['en0',false,true]]);
 radio='02:11:22:33:44:66';assert.deepEqual(await query(),[]);
 state='denied';assert.deepEqual(await query(),[]);assert.equal(calls.length,2);
 assert.deepEqual(await smart.apNetworkNames(signal,false,{platform:'linux',binding}),[]);
});

test('AP names require a native window, bounded refresh and a names-only request',async()=>{
 const server=read('src/server'),session=read('src/setup-session');
 assert.match(server,/action==='ap-names' && !\(winAPPrepare \|\| macWindow\)/);
 assert.match(server,/if\(winAPCheck \|\| action==='ap-check' \|\| action==='ap-names'[^]*controller\.signal,visit/);
 const block=session.match(/^   if\(action==='ap-names'\)\{[^]*?^   \}/m)?.[0];assert.ok(block);
 assert.doesNotMatch(block,/beginSetup|offered|sender|console|scan-result|credential/i);
 const calls=[],ctx={action:'ap-names',closed:false,clientSignal:signal,shutdown:new AbortController(),
  AbortSignal,performance:{now:()=>100},readingRadios:false,lastScan:-Infinity,transportActive:false,handoff:null,
  options:{winAPPrepare:true},apNetworkNames:async(s,refresh)=>{calls.push(refresh);return ['Home'];},
  reject:code=>{throw Error(String(code));}};
 const ask=runInNewContext(`(async b=>{${block}})`,ctx);
 for(const b of [{},{refresh:1},{refresh:false,ssid:'typed'},{refresh:false,choice:'unknown'}])await assert.rejects(ask(b),/400/);
 assert.deepEqual([...(await ask({refresh:false})).names],['Home']);
 assert.deepEqual([...(await ask({refresh:true})).names],['Home']);
 assert.equal((await ask({refresh:true})).names.length,0);
 ctx.handoff={};assert.equal((await ask({refresh:false})).names.length,0);
 ctx.handoff=null;ctx.apNetworkNames=async()=>{ctx.transportActive=true;return ['late'];};
 assert.equal((await ask({refresh:false})).names.length,0);
 assert.deepEqual(calls,[false,true]);assert.equal(ctx.readingRadios,false);
});

test('AP reuses the editable picker and never transfers a password between names',()=>{
 const ui=read('public/setup-wizard');
 const form=ui.slice(ui.indexOf('function details(sender)'),ui.indexOf('function accessPoint('));
 assert.match(form,/!sender && !draft[^]*namePicker\(ssid,\[\]\)[^]*api\('setup\/ap-names',\{refresh\},controller.signal\)/);
 assert.match(form,/!live\(token\)[^]*edited \|\| password\.value/);
 const source=form.slice(form.indexOf('let clearedForChange='),form.indexOf("ssid.addEventListener('input',enable)"));
 const ssid=new EventTarget(),password=Object.assign(new EventTarget(),{value:'sentinel',type:'text'});
 const toggle={checked:true};const ctx={ssid,password,toggle,sender:undefined,status:{},clearTimeout,idleTimer:null,
  expiredPassword:false,secretUntil:1,openWifi:null,pendingReturn:null};
 runInNewContext(source,ctx);ssid.value='Other';ssid.dispatchEvent(new Event('input'));
 assert.equal(password.value,'');assert.equal(password.type,'password');assert.equal(toggle.checked,false);
 assert.equal(ctx.secretUntil,undefined);assert.equal(password.disabled,false);
});

test('late AP rechecks cannot overwrite a typed name, a password target or a closed field',async()=>{
 const ui=read('public/setup-wizard');
 const block=ui.match(/^      let edited=false;[\s\S]*?^      void readNames\(false\)\.then\([\s\S]*?^      \}\);/m)?.[0];
 assert.ok(block.includes('function readNames('));
 assert.doesNotMatch(block,/setup\/start|prepare\(|draft\.|saveDraft|localStorage/);
 for(const mode of ['untouched','edited','protected','closed','empty']){
  const ssid=Object.assign(new EventTarget(),{value:'Original'}),password={value:''};
  let current=true,refresh;const pending=Promise.withResolvers(),updates=[],reads=[];
  const context={ssid,password,token:1,live:()=>current,controller:new AbortController(),actions:{},
   winAPPrepare:true,macWifiAutofill:false,document:{hidden:false,hasFocus:()=>true},
   expiredPassword:false,status:{},enable:()=>{},button:(_,label,fn)=>{refresh=fn;return {};},
   namePicker:()=>names=>updates.push([...names]),api:async(path,body)=>{
    reads.push([path,Object.keys(body)]);
    if(path==='setup/ap-home-hint')return pending.promise;
    return {names:body.refresh?['New']:['Cached']};
   }};
  runInNewContext(block,context);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(updates,[['Cached']]);const wait=refresh();
  if(mode==='edited'){ssid.value='Hidden';ssid.dispatchEvent(new Event('input'));}
  if(mode==='protected')password.value='sentinel';
  if(mode==='closed')current=false;
  pending.resolve({ssid:mode==='empty'?'':'New'});await wait;
  assert.equal(ssid.value,mode==='untouched'?'New':mode==='edited'?'Hidden':'Original');
  assert.deepEqual(updates,mode==='closed'?[['Cached']]:[['Cached'],['New']]);
  assert.deepEqual(reads,[['setup/ap-names',['refresh']],['setup/ap-names',['refresh']],['setup/ap-home-hint',[]]]);
 }
});
