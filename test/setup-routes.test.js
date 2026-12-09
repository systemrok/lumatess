import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createStudioServer} from '../app/src/server.js';
import {createSetupSession} from '../app/src/setup-session.js';
const network={choice:'a'.repeat(64),ssid:'test-only',localIp:'10.1.0.2',interface:'Fixture',bssid:'02:11:22:33:44:55'};
const input={method:'ap',ssid:'test-only',password:'fixture-only',confirmed:true};
async function app(t,opts={}){
 const dataDir=await mkdtemp(join(tmpdir(),'setup-routes-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const s=createStudioServer({...opts,dataDir});await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>{s.closeAllConnections();return new Promise(r=>s.close(r));});const origin=`http://127.0.0.1:${s.address().port}`;
 return async(path,body,extra={})=>{const res=await fetch(origin+'/api/setup/'+path,{method:body?'POST':'GET',headers:{origin,'content-type':'application/json',...extra},body:body&&JSON.stringify(body)});return [res.status,await res.json()];};
}
test('web server never enables provisioning; desktop setup requires the authorized renderer and same origin',async t=>{
 const web=await app(t); assert.deepEqual(await web('capabilities'),[200,{enabled:false}]); assert.equal((await web('start',input))[0],404);assert.equal((await web('smart-networks'))[0],404);
 const desk=await app(t,{authorizeClient:req=>req.headers['x-test']==='yes',setupOptions:{}});assert.equal((await desk('capabilities'))[0],403); assert.equal((await desk('start',input,{'x-test':'yes',origin:'http://unrelated.test'}))[0],403);
});
test('manual recovery routes are gone; handoff endpoints require desktop same-origin POST',async t=>{
 for(const host of ['mac','windows']){
  const a=await app(t,{authorizeClient:()=>true,setupOptions:{host,runAP:async()=>({ip:null})}});
  const [,j]=await a('start',input);const id=j.id;
  for(const route of ['ap-verify','ap-finish'])assert.equal((await a(route,{id}))[0],404);
  for(const route of ['ap-purple','ap-find','ap-choose']){
   assert.equal((await a(route))[0],405);assert.equal((await a(route,{id},{origin:'http://elsewhere.invalid'}))[0],403);
  }
 }
 for(const opts of [{},{authorizeClient:()=>true,setupOptions:{smartOnly:true}}]){const a=await app(t,opts);for(const route of ['ap-purple','ap-find','ap-choose'])assert.equal((await a(route,{id:'unused'}))[0],404);}
});
test('desktop Smart inventory is read-only, authorized and scoped to its own window',async t=>{
 let reads=0;const desk=await app(t,{authorizeClient:req=>req.headers['x-test']==='yes',setupOptions:{smartNetworks:async()=>{reads++;return [network];}}});
 assert.equal((await desk('smart-networks'))[0],403);
 assert.equal((await desk('smart-networks',{}, {'x-test':'yes'}))[0],405);
 assert.equal((await desk('smart-networks',null,{'x-test':'yes',origin:'http://unrelated.test'}))[0],403);assert.equal(reads,0);
 assert.deepEqual(await desk('smart-networks',null,{'x-test':'yes'}),[200,{networks:[network]}]);assert.equal(reads,1);
});
test('Smart send is explicit, bounded to one active session, and publishes only a candidate address',async t=>{
 const smart={...input,method:'smart',bssid:network.bssid,choice:network.choice};
 let sends=0,finish;const a=await app(t,{authorizeClient:()=>true,setupOptions:{smartNetworks:async()=>[network],runSmart:async({signal})=>{sends++;assert.equal(signal.aborted,false);return new Promise(r=>finish=r);}}});
 assert.equal((await a('start',{...smart,confirmed:false}))[0],400);const [code,s]=await a('start',smart);assert.equal(code,202);assert.equal(s.state,'sending');assert.equal(JSON.stringify(s).includes(input.password),false);
 assert.equal((await a('start',smart))[0],409);assert.equal(sends,1);finish({ip:'10.1.0.44',mac:'02:11:22:33:44:55'});
 const [,report]=await a('status?id='+s.id);assert.equal(report.state,'reported');assert.equal(report.ip,'10.1.0.44');assert.equal(report.mac,undefined);assert.doesNotMatch(report.message,/verify it/i);
 assert.equal((await a('verify',{id:s.id,ip:report.ip}))[0],404);assert.deepEqual((await a('cancel',{id:s.id}))[1],report);
});
test('Smart receipt wait expiring is timed-out, not sent or reported',async t=>{
 const a=await app(t,{authorizeClient:()=>true,setupOptions:{smartNetworks:async()=>[network],runSmart:async()=>{throw Object.assign(Error(),{code:'SMART_TIMEOUT'});}}});
 const [,job]=await a('start',{...input,method:'smart',bssid:network.bssid,choice:network.choice});
 assert.equal((await a('status?id='+job.id))[1].state,'timed-out');
});
test('cancel aborts the sender and late completions cannot change state',async t=>{let release,signal;const a=await app(t,{authorizeClient:()=>true,setupOptions:{smartNetworks:async()=>[network],runSmart:async opts=>{signal=opts.signal;return new Promise(r=>release=r);}}});const [,s]=await a('start',{...input,method:'smart',bssid:network.bssid,choice:network.choice});assert.equal((await a('cancel',{id:s.id}))[1].state,'cancelled');assert.equal(signal.aborted,true);release({ip:'10.1.0.44'});assert.equal((await a('status?id='+s.id))[1].state,'cancelled');});

test('AP status distinguishes write completion, device report, timeout, unknown and failure; no post-send probe or cancellation',async t=>{
 let run,probes=0;
 const a=await app(t,{authorizeClient:()=>true,setupOptions:{runAP:()=>run(),checkAP:async()=>({ready:false}),interfaces:async()=>[],probe:async()=>{probes++;}}});
 for(const [work,state] of [
  [()=>({ip:null}),'sent'], [()=>({ip:'10.1.0.44'}),'reported'],
  [()=>({ip:'192.0.2.44'}),'reported'], [()=>undefined,'unverified'],
  [()=>{throw Object.assign(Error(),{code:'AP_TIMEOUT'});},'timed-out'], [()=>{throw Error();},'failed'],
 ]){
  run=work;const [code,start]=await a('start',input);assert.equal(code,202);
  const [,result]=await a('status?id='+start.id);assert.equal(result.state,state);
  assert.doesNotMatch(result.message,/verify it|before retrying/i);
  assert.notEqual(result.ip,'192.0.2.44'); // Do not publish non-private candidates.
  assert.equal((await a('verify',{id:start.id,ip:'10.1.0.44'}))[0],404);
  assert.deepEqual((await a('cancel',{id:start.id}))[1],result);
 }
 assert.equal(probes,0);
});

test('AP watchdog timeout is not write completion; late transport resolution cannot upgrade it',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let signal,finish;const session=createSetupSession({runAP:opts=>{signal=opts.signal;return new Promise(r=>finish=r);}});
 const {id}=await session.handle('start',input);t.mock.timers.tick(90000);
 assert.equal(signal.aborted,true);assert.equal((await session.handle('status',{id})).state,'timed-out');
 finish({ip:'10.1.0.44'});await new Promise(r=>setImmediate(r));
 assert.equal((await session.handle('status',{id})).state,'timed-out');
});
