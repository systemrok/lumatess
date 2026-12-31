import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {createSetupSession,smartOperation} from '../app/src/setup-session.js';

const ip='10.8.0.21',mac='00:20:30:40:50:60',hotspot='02:20:30:40:50:60';
const inputs={method:'ap',ssid:'fixture',password:'fixture-password',confirmed:true};
const cube={ip,mac,name:'Fixture',firmware:'2.10'};
const record={ipAddress:ip,macAddress:mac,name:cube.name,firmwareVersionLabel:cube.firmware};
async function handoff(t,find,{reported=true}={}){
  const visit=smartOperation(performance.now()+60000,'ap');
  let finds=0;
  const s=createSetupSession({smartOperation:()=>visit,runAP:async o=>{
    o.onAPBinding('radio',hotspot);o.onStage('attempted');
    if(!reported){o.onAwaitPurple();if(!await o.purple)return {completion:'not-sent'};}
    return {...(reported?{ip,mac,name:cube.name}:{ip:null}),completion:'confirmed',finishAttempted:true};
  },findHomeDevices:async o=>{
    o.onVerifiedLink({current:()=>true});return find(finds++,o);
  }});
  t.after(()=>s.close());
  const {id}=await s.handle('start',{...inputs,operation:visit.id});
  assert.equal(visit.deliver(performance.now()),true);await tick();
  if(!reported){await s.handle('ap-purple',{id,confirmed:true});await tick();}
  assert.equal((await s.handle('status',{id})).state,'ap-completed');
  const key={id,operation:visit.id};
  const call=(action,extra={},header=visit.id)=>s.handle(action,{...key,...extra},undefined,header);
  assert.ok((await call('ap-return')).remainingMs>0);
  return {call,finds:()=>finds,save:()=>s.saveGuard(visit.id,record,()=>true)};
}

test('no typed-IP verification or explicit LAN finish is available',async t=>{
  const j=await handoff(t,()=>({networkReady:true,devices:[cube]}));
  for(const action of ['ap-verify','ap-finish','ap-find','ap-choose'])await assert.rejects(j.call(action,{ip}),{status:404});
  await assert.rejects(j.call('claim-device',{ip}),{status:400});
  assert.equal(j.finds(),0);assert.throws(j.save,{status:409});
});

test('reported identity mismatch, duplicate address or duplicate MAC does not save',async t=>{
  const other={...cube,mac:'02:33:44:55:66:77'};
  for(const devices of [[other],[{...cube,name:'Changed'}],[cube,{...cube,ip:'10.8.0.22'}],[cube,other]]){
    const j=await handoff(t,()=>({networkReady:true,devices}));
    const r=await j.call('claim-device');assert.equal(r.device,null);
    if(devices.length>1)assert.equal(r.ambiguous,true);
    assert.equal(j.finds(),1);assert.throws(j.save,{status:409});
  }
});

test('two indistinguishable responders cannot be chosen by discovery order',async t=>{
  const other={...cube,ip:'10.8.0.22',mac:'00:33:44:55:66:77'};
  for(const devices of [[cube,other],[other,cube]]){
    const j=await handoff(t,()=>({networkReady:true,devices,recovered:cube}),{reported:false});
    assert.deepEqual(await j.call('claim-device'),{device:null,ambiguous:true});
    assert.equal(j.finds(),1);assert.throws(j.save,{status:409});
  }
});

test('a home retry rechecks identity; stale, changed or consumed claims cannot save',async t=>{
  const j=await handoff(t,n=>n===0?{networkReady:false,devices:[]}:
    {networkReady:true,recovered:cube,devices:[{...cube,mac:'00:33:44:55:66:77'}]},{reported:false});
  await assert.rejects(j.call('claim-device',{},'stale'),{status:400});assert.equal(j.finds(),0);
  assert.deepEqual(await j.call('claim-device'),{networkReady:false});
  await assert.rejects(j.call('ap-return'),{status:409});
  assert.deepEqual(await j.call('claim-device'),{device:null});
  await assert.rejects(j.call('claim-device'),{status:409});
  assert.equal(j.finds(),2);assert.throws(j.save,{status:409});
});
