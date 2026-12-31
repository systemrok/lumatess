import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {readFileSync, existsSync} from 'node:fs';

test('the native menu remains an independent explicit action and does not prompt on startup', async()=>{
  const entry=new URL('../platforms/desktop/main-mac.cjs',import.meta.url);
  assert.ok(existsSync(entry),'Mac-only desktop entry point');
  let onWindow, menu, requests=0, sharedStarted=false, answer, messages=[];
  const electron={app:{once:(name,cb)=>{assert.equal(name,'browser-window-created');onWindow=cb;}},
    Menu:{buildFromTemplate:t=>t,setApplicationMenu:m=>{menu=m;}},
    dialog:{showMessageBox:async (options)=>messages.push(options.detail)}};
  vm.runInNewContext(readFileSync(entry,'utf8'),{require(name){
    if(name==='electron')return electron;
    if(name==='./main.cjs'){sharedStarted=true;return {};}
    assert.equal(name,'../../app/src/setup-mac.js');return {requestMacWifiAccess:()=>{requests++;return new Promise(r=>{answer=r;});}};
  }});
  assert.ok(sharedStarted);onWindow();assert.equal(requests,0);
  const item=menu.flatMap(m=>m.submenu??[]).find(i=>i.label==='Allow Wi-Fi Autofill…');assert.ok(item);
  const first=item.click();await item.click();assert.equal(requests,1);answer('denied');await first;
  assert.match(messages[0],/Location Services/);assert.match(messages[0],/manually/);
  const next=item.click();answer('allowed');await next;assert.match(messages[1],/open Smart setup form/);assert.doesNotMatch(messages[1],/go Back/i);
  for(const [state,message] of [['disabled',/turned off/],['restricted',/restricted/],['undecided',/no decision/],['unavailable',/could not check/]]) {
    const click=item.click();answer(state);await click;assert.match(messages.at(-1),message);assert.match(messages.at(-1),/manually/);
  }
});
import * as mac from '../app/src/setup-mac.js';

test('only the packaged Darwin launcher installs the automatic adapter; startup never requests access',()=>{
  const code=readFileSync(new URL('../platforms/desktop/main.cjs',import.meta.url),'utf8');
  for(const [platform,isPackaged,enabled] of [['darwin',true,true],['darwin',false,false],['win32',true,false],['linux',true,false]]) {
    let factories=0, requests=0;
    const context={process:{platform},require(name){
      if(name==='electron')return {app:{isPackaged,setName(){},setAppUserModelId(){},requestSingleInstanceLock:()=>false,quit(){},on(){}}};
      if(name==='../../package.json')return {version:'1.0.0'}; // no RC log transport in this consent fixture
      if(name==='../../app/src/setup-mac.js')return {createMacWifiAutofill:()=>{factories++;return ()=>{requests++;return 'allowed';};}};
      if(name==='node:path' || name==='node:crypto')return {};
      assert.fail('unexpected require '+name);
    }};
    const opts=vm.runInNewContext(code+'\ndesktopSetupOptions()',context);
    assert.equal(factories,enabled?1:0);assert.equal(requests,0);
    assert.equal(typeof opts?.macWifiAutofill,enabled?'function':'undefined');
    if(enabled)assert.equal(opts.macWifiAutofill(),'allowed');
  }
});

test('plain Node on Darwin cannot prompt or fall back to a Wi-Fi command',async t=>{
  const platform=Object.getOwnPropertyDescriptor(process,'platform'), commands=[];
  try {
    Object.defineProperty(process,'platform',{...platform,value:'darwin'});
    for(const method of ['exec','execFile','spawn','execSync','execFileSync','spawnSync'])
      t.mock.method(childProcess,method,(exe)=>{commands.push(exe);throw Error('unexpected command');});
    syncBuiltinESMExports();
    // Import after interception so even a captured/promisified runner is guarded.
    const adapter=await import('../app/src/setup-mac.js?plain-node');
    assert.deepEqual(await adapter.readMacWifi({hints:true,diagnostics:true}),[]);
    assert.equal(await adapter.requestMacWifiAccess(),'unavailable');
    assert.deepEqual(commands,[]);
  } finally {
    t.mock.restoreAll();syncBuiltinESMExports();Object.defineProperty(process,'platform',platform);
  }
});

// The binding returns status labels; the native permission UI is never opened by these tests.
test('existing authorization states are returned without prompting or polling',async()=>{
  for(const state of ['allowed','disabled','denied','restricted','unavailable']) {
    const calls=[];
    const binding={authorization(){calls.push('status');return state;},requestAuthorization(){calls.push('request');}};
    assert.equal(await mac.requestMacWifiAccess({binding,wait:async()=>{calls.push('wait');}}),state);
    assert.deepEqual(calls,['status']);
  }
});

test('undecided authorization asks once, then observes the decision without blocking',async()=>{
  for(const decision of ['allowed','disabled','denied','restricted','unavailable']) {
    let requests=0, polls=0;
    const binding={authorization:()=>polls>=2?decision:'undecided',requestAuthorization:()=>{requests++;}};
    const wait=async ms=>{assert.ok(ms>0);polls++;};
    assert.equal(await mac.requestMacWifiAccess({binding,wait}),decision);
    assert.equal(requests,1);assert.equal(polls,2);
  }
});

test('an unanswered prompt has a bounded polling window and is not retried',async()=>{
  let requests=0, polls=0, reads=0;
  const binding={authorization(){reads++;return 'undecided';},requestAuthorization(){requests++;}};
  const wait=async()=>{if(++polls>180) throw Error('poll budget exceeded');};
  assert.equal(await mac.requestMacWifiAccess({binding,wait}),'undecided');
  assert.equal(requests,1);assert.ok(polls>0 && polls<=180);assert.ok(reads>1 && reads<=182);
});

test('binding failure produces a manual-safe response with no private error detail',async()=>{
  let prompts=0;
  const binding={authorization(){throw Error('private fixture detail');},requestAuthorization(){prompts++;}};
  assert.equal(await mac.requestMacWifiAccess({binding,wait:async()=>{}}),'unavailable');assert.equal(prompts,0);
});
