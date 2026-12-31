// Offline return-path checks only: no wizard, native inventory, listeners or provisioning.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSetupSession} from '../app/src/setup-session.js';
import {createSetupNetworkLog} from '../app/src/network-log.js';

function fixture(prepareAP) {
  const log=createSetupNetworkLog('win32',()=>({}));
  const session=createSetupSession({winAPPrepare:true,beginSetup:log.beginSetup,prepareAP,
    preflightAP:assert.fail,checkAP:assert.fail,runAP:assert.fail,runSmart:assert.fail});
  return {check:signal=>session.handle('ap-prepare',{},signal),events:()=>log.snapshot().events};
}

test('Windows hotspot preparation returns a verified result with only safe display fields',async()=>{
  const localIp='192.0.2.5',bssid='0a:11:22:33:44:55';
  const observations=[{ssid:'Tittle-AP',localIp,bssid,adapter:'private',proof:'private'},
    {ssid:'Tittle-AP',localIp}, {ssid:'Tittle-AP',localIp:'invalid',bssid:'invalid'},null];
  const {check,events}=fixture(async(_signal,note)=>{
    const details=observations.shift();
    if(details)note('ap-ready',details);
    return {ready:true,proof:'private'};
  });
  assert.deepEqual(await check(),{ready:true,localIp,bssid});
  assert.deepEqual(await check(),{ready:true,localIp});
  assert.deepEqual(await check(),{ready:true});
  assert.deepEqual(await check(),{ready:true});
  assert.equal(events().filter(e=>e.outcome.startsWith('Hotspot verified')).length,3);
  assert.doesNotMatch(JSON.stringify(events()),/private|failed|unavailable/i);
});

test('Windows hotspot result exceptions log an internal error without sensitive details',async()=>{
  const {check,events}=fixture(async(_signal,note)=>{
    note('ap-ready',{ssid:'Tittle-AP'});
    throw new ReferenceError('private: access denied, network or port check failed');
  });
  assert.deepEqual(await check(),{ready:false});
  assert.match(events().at(-1).outcome,/^Internal error during hotspot verification/);
  assert.doesNotMatch(JSON.stringify(events()),/private|access denied|network or port check failed|ReferenceError/i);
});

test('Windows hotspot preparation keeps negative results and cancellations separate',async()=>{
  for(const reason of ['wrong-ap','port-busy','bind-failed','lookup-timeout']){
    const {check,events}=fixture(async(_signal,note)=>{note(reason);return {ready:false};});
    assert.deepEqual(await check(),{ready:false,reason});
    assert.doesNotMatch(JSON.stringify(events()),/internal error|access denied/i);
  }
  const controller=new AbortController();
  const {check,events}=fixture(async(_signal,note)=>{
    note('ap-ready',{ssid:'Tittle-AP',localIp:'192.0.2.5'});
    controller.abort();return {ready:true};
  });
  assert.deepEqual(await check(controller.signal),{ready:false});
  assert.match(events().at(-1).outcome,/^Cancelled/);
});

test('Windows hotspot diagnostics separate verified access refusals from other OS failures',async()=>{
  const {createAPBackend}=await import('../app/src/setup-ap.js');
  const {EventEmitter}=await import('node:events');
  const local={id:'fixture',address:'192.168.1.42',ssid:'Tittle-AP',prefix:24,gateway:'192.168.1.1',profile:'Private'};
  for(const [stage,code,expected] of [
    ['inventory','EACCES','Access denied while checking Wi-Fi'],
    ['inventory','EPERM','Access denied while checking Wi-Fi'],
    ['inventory','EIO','Wi-Fi lookup failed'],
    ['bind','EACCES','Access denied opening the reply port'],
    ['bind','EADDRINUSE','Reply port in use'],
    ['bind','EADDRNOTAVAIL','Could not bind reply port'],
  ]){
    const error=Object.assign(new Error('private: permission denied'),{code});
    const inspect=async()=>{if(stage==='inventory')throw error;return [local];};
    const backend=createAPBackend({platform:'win32',inventory:inspect,earlyInventory:inspect,makeSocket:assert.fail,
      makeServer(){const fake=new EventEmitter();fake.listen=()=>fake.emit('error',error);fake.close=done=>done();return fake;}});
    const log=createSetupNetworkLog('win32',()=>({}));
    const session=createSetupSession({winAPPrepare:true,beginSetup:log.beginSetup,prepareAP:backend.prepareAP,
      preflightAP:backend.preflightAP,checkAP:assert.fail,runAP:assert.fail,runSmart:assert.fail});
    for(const action of ['ap-preflight','ap-prepare']){
      const start=log.snapshot().events.length;
      const result=await session.handle(action,{});
      const rows=log.snapshot().events.slice(start);
      assert.equal(result.ready,false);
      if(action==='ap-prepare' && ['EACCES','EPERM'].includes(code)){
        assert.equal(result.reason,stage==='bind'?'bind-failed':'lookup-failed');
      }
      if(action==='ap-prepare'||code==='EACCES'||code==='EPERM'){
        assert.ok(rows.some(e=>e.outcome.startsWith(expected)),action+' '+code+' '+expected);
      }
      assert.doesNotMatch(JSON.stringify([rows,result]),/private:|permission denied|internal error/i);
      if(!['EACCES','EPERM'].includes(code))assert.doesNotMatch(JSON.stringify(rows),/access denied/i);
    }
  }
});

test('Windows inventory recognizes only a typed access refusal, not untrusted error text',{skip:process.platform!=='win32'},async()=>{
  const {createAPBackend}=await import('../app/src/setup-ap.js');
  for(const [error,stdout,expected] of [
    [null,'"AP_QUERY_DENIED"','ap-query-denied'],
    [{code:'EACCES'},'','ap-query-denied'],
    [{code:1},'Access denied','lookup-failed'],
    [{code:1,killed:true},'','lookup-timeout'],
  ]){
    const backend=createAPBackend({runFile:(_exe,_args,_opts,done)=>done(error,stdout),makeServer:assert.fail});
    assert.deepEqual(await backend.preflightAP(),{ready:false,profile:'unknown',reason:expected});
  }
});

test('Windows startup identifies web policy separately from Wi-Fi permission',()=>{
  const log=createSetupNetworkLog('win32',()=>({}),{desktop:{packaged:true},winAPPrepare:true});
  assert.equal(log.snapshot().startup[0].environment.Permissions,'Web permission prompts disabled by app policy; Windows Wi-Fi access not tested here');
});
