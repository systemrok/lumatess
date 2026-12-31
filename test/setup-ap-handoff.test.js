import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {createSetupSession,smartOperation} from '../app/src/setup-session.js';
import {matchHotspot} from '../app/src/setup-home-find.js';

const start={method:'ap',confirmed:true,ssid:'Fixture',password:'not-a-real-password'};
const ip='10.0.0.43',mac='00:10:11:12:13:14',hotspot='02:10:11:12:13:14';
const device={ip,mac,name:'Tittle',firmware:'2.10'};
const record={ipAddress:ip,macAddress:mac,name:device.name,firmwareVersionLabel:device.firmware};

async function launch(t,runAP,findHomeDevices){
  const visit=smartOperation(performance.now()+60000,'ap');
  let sends=0;
  const s=createSetupSession({smartOperation:()=>visit,findHomeDevices,runAP:async o=>{
    sends++;o.onAPBinding('radio',hotspot);o.onStage('attempted');return runAP(o);
  }});
  t.after(()=>s.close());
  await assert.rejects(s.handle('start',start),{status:409});
  const {id}=await s.handle('start',{...start,operation:visit.id});
  await tick();assert.equal(sends,0);
  assert.equal(visit.deliver(performance.now()),true);await tick();assert.equal(sends,1);
  const call=(action,extra={})=>s.handle(action,{id,...extra},undefined,visit.id);
  const receipt=(action,extra)=>call(action,{operation:visit.id,...extra});
  return {call,receipt,sends:()=>sends,save:()=>s.saveGuard(visit.id,record,()=>true)};
}

test('purple authorizes one AP finish; without a report only a fresh paired identity can be claimed',async t=>{
  let writes=0;const reads=[];
  const j=await launch(t,async o=>{
    o.onAwaitPurple();if(await o.purple)writes++;
    return {ip:null,completion:'confirmed',finishAttempted:true};
  },async o=>{
    reads.push(o);o.onVerifiedLink({current:()=>true});
    return {networkReady:true,devices:[device],recovered:matchHotspot(o.hotspot,[[ip,mac,device.name]])};
  });
  assert.equal((await j.call('status')).state,'ap-await-purple');assert.equal(writes,0);
  await assert.rejects(j.call('ap-purple',{confirmed:false}),{status:400});
  await j.call('ap-purple',{confirmed:true});
  await assert.rejects(j.call('ap-purple',{confirmed:true}),{status:409});await tick();
  const status=await j.call('status');
  assert.equal(status.state,'ap-completed');assert.ok(!JSON.stringify(status).includes(ip));
  assert.equal(writes,1);assert.throws(j.save,{status:409});
  await assert.rejects(j.receipt('claim-device'),{status:409});
  assert.ok((await j.receipt('ap-return')).remainingMs>0);
  await assert.rejects(j.receipt('claim-device',{ip}),{status:400});
  await assert.rejects(j.call('ap-choose',{choice:ip}),{status:404});assert.equal(reads.length,0);
  assert.deepEqual(await j.receipt('claim-device'),{device:{...record,port:9999,source:'device-info'}});
  assert.equal(reads[0].interfaceId,'radio');assert.equal(reads[0].ssid,start.ssid);
  assert.equal(reads[0].hotspot,hotspot);assert.equal(reads[0].reportOnly,true);
  assert.ok(!('password' in reads[0]) && !('ip' in reads[0]));
  const guard=j.save();guard([],512);guard([record],512);
  await assert.rejects(j.receipt('claim-device'),{status:409});assert.throws(j.save,{status:409});
  assert.equal(reads.length,1);assert.equal(writes,1);assert.equal(j.sends(),1);
});

test('reported IP alone cannot authorize discovery, selection, saving or resending',async t=>{
  let reads=0;
  const j=await launch(t,async()=>({ip}),async()=>{reads++;return {networkReady:true,devices:[device]};});
  const status=await j.call('status');assert.equal(status.state,'reported');assert.equal(status.ip,ip);
  await assert.rejects(j.receipt('ap-return'),{status:409});
  await assert.rejects(j.receipt('claim-device'),{status:409});
  await assert.rejects(j.call('ap-find'),{status:404});await assert.rejects(j.call('ap-choose',{choice:ip}),{status:404});
  assert.throws(j.save,{status:409});assert.equal(reads,0);assert.equal(j.sends(),1);
});

test('unacknowledged finish requires explicit recovery and a moved device cannot replace the report',async t=>{
  const reads=[];
  const j=await launch(t,async()=>({ip,mac,name:device.name,completion:'unconfirmed',finishAttempted:true,recoveryEligible:true}),async o=>{
    reads.push(o);o.onVerifiedLink({current:()=>true});
    return {networkReady:true,devices:[{...device,ip:'10.0.0.45'}]};
  });
  assert.equal((await j.call('status')).state,'ap-recovery-offered');
  await j.receipt('ap-return');await assert.rejects(j.receipt('claim-device'),{status:400});assert.equal(reads.length,0);
  assert.deepEqual(await j.receipt('claim-device',{recovery:true}),{device:null});
  assert.equal(reads.length,1);assert.equal(reads[0].ip,ip);assert.equal(reads[0].mac,mac);
  assert.equal((await j.call('status')).state,'ap-recovery-offered');assert.throws(j.save,{status:409});
  await assert.rejects(j.call('ap-purple',{confirmed:true}),{status:409});
  await assert.rejects(j.call('ap-finish',{confirmed:true}),{status:404});assert.equal(j.sends(),1);
});
