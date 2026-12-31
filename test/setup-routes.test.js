import test from 'node:test';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createStudioServer} from '../app/src/server.js';
import {createSetupSession,smartOperation} from '../app/src/setup-session.js';
const network={choice:'a'.repeat(64),ssid:'test-only',localIp:'10.1.0.2',interface:'Fixture',band:'2.4',crossBand:false,bssid:'02:11:22:33:44:55'};
const input={method:'ap',ssid:'test-only',password:'fixture-only',confirmed:true};
async function app(t,opts={}){
 const dataDir=await mkdtemp(join(tmpdir(),'setup-routes-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const s=createStudioServer({dataDir,...opts});await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>{s.closeAllConnections();return new Promise(r=>s.close(r));});const origin=`http://127.0.0.1:${s.address().port}`;
 return async(path,body,extra={})=>{const res=await fetch(origin+'/api/setup/'+path,{method:body?'POST':'GET',redirect:'error',headers:{origin,'content-type':'application/json',...extra},body:body&&JSON.stringify(body)});return [res.status,await res.json()];};
}
const smart={...input,method:'smart',bssid:network.bssid,choice:network.choice};
const authorized=req=>req.headers['x-test']==='yes';
const auth={'x-test':'yes'};
async function desktop(t,setupOptions,session=auth){
 const desktopPlatform=setupOptions.host==='mac'?'darwin':'win32';
 const request=await app(t,{desktopModes:true,desktopPlatform,authorizeClient:authorized,setupOptions});
 return (path,body,headers)=>request(path,body,{...session,...headers});
}
// Model the desktop main process: one current ticket, claimed by the HTTP
// request and delivered separately only after the renderer gets the 202.
async function sender(t,setupOptions,session){
 let current;
 const request=await desktop(t,{...setupOptions,smartOperation:()=>current},session);
 t.after(()=>current?.revoke());
 async function begin(body,headers){
  current?.revoke();
  if(body.method==='smart')assert.deepEqual(await request('smart-networks',null,headers),
   [200,{link:'unknown',networks:[network],pickerLog:1}]);
  const ticket=current=smartOperation(performance.now()+(body.method==='smart'?60000:300000),body.method,()=>current===ticket);
  const [code,job]=await request('start',{...body,operation:ticket.id},headers);
  assert.equal(code,202);assert.equal(job.state,'sending');assert.equal(ticket.ready(performance.now()),false);
  return {job,ticket};
 }
 return {request,begin};
}
async function deliver(ticket){
 assert.equal(ticket.deliver(performance.now()),true);
 await new Promise(resolve=>setImmediate(resolve));
}
test('web server never enables provisioning; desktop setup requires the authorized renderer and same origin',async t=>{
 const web=await app(t); assert.deepEqual(await web('capabilities'),[200,{enabled:false}]); assert.equal((await web('start',input))[0],404);assert.equal((await web('smart-networks'))[0],404);
 const desk=await desktop(t,{},null);assert.equal((await desk('capabilities'))[0],403); assert.equal((await desk('start',input,{...auth,origin:'http://unrelated.test'}))[0],403);
});
test('AP log is local, bounded and accepts metadata only before retention',async t=>{
 const web=await app(t);assert.equal((await web('network-log'))[0],404);
 const {request:desk,begin}=await sender(t,{runAP:async({onNetworkEvent})=>{
   for(let i=0;i<20123;i++)onNetworkEvent('credentials','receive','rejected',i%256);
   onNetworkEvent('finish','local','socket-error','ECONNREFUSED');
   onNetworkEvent('finish','local','socket-error',Buffer.from(input.password).toString('base64'));
   onNetworkEvent('credentials','receive','rejected',7);
   onNetworkEvent(input.password,'receive','invalid');return {ip:null};
 }},null);
 assert.equal((await desk('network-log'))[0],403);
 assert.equal((await desk('network-log',null,{...auth,origin:'https://elsewhere.invalid'}))[0],403);
 const {ticket}=await begin(input,auth);
 const [before,pending]=await desk('network-log',null,auth);assert.equal(before,200);
 assert.deepEqual(pending.events.map(e=>e.step),['Credentials','Credentials']);
 assert.match(pending.events[1].outcome,/^Awaiting native start acknowledgement /);
 await deliver(ticket);
 const [status,log]=await desk('network-log',null,auth);assert.equal(status,200);assert.equal(log.events.length,10000);
 // Two lifecycle records precede the transport burst; one terminal record follows it.
 const transport=log.events.slice(0,-1),terminal=log.events.at(-1);
 assert.equal(terminal.step,'Report');assert.match(terminal.outcome,/^Credentials sent; no verified report /);
 assert.equal(terminal.operationId,pending.events[0].operationId);
 assert.equal(log.capacity,10000);assert.equal(log.discarded,2+20123+3+1-log.capacity);
 assert.ok(log.startup.some(e=>e.operation==='Startup'));
 for(let i=0;i<transport.length-3;i++)assert.equal(transport[i].code,(log.discarded-2+i)%256);
 assert.ok(log.events.every(e=>Number.isFinite(Date.parse(e.time)) && e.operation==='AP setup'));
 assert.ok(transport.every(e=>e.peer==='192.168.1.1' && e.ssid==='Tittle-AP'));
 assert.equal(transport.at(-3).code,'ECONNREFUSED');assert.equal(transport.at(-2).code,undefined);assert.equal(transport.at(-1).code,7);
 for(const secret of [input.password,Buffer.from(input.password).toString('base64')])assert.ok(!JSON.stringify(log).includes(secret));
});

test('obsolete diagnostic preference cannot change the release policy',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'log-preference-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const path=join(dataDir,'diagnostic-reply-bytes.enabled');
 const opts={desktopModes:true,desktopPlatform:'win32',authorizeClient:()=>true,setupOptions:{},dataDir};
 for(const stale of ['true\n','false\n']){
   await writeFile(path,stale);const desk=await app(t,opts);
   const [status,log]=await desk('network-log');assert.equal(status,200);assert.equal(log.replyDiagnostics,false);
   for(const enabled of [false,true])assert.equal((await desk('reply-diagnostics',{enabled}))[0],404);
   assert.equal(await readFile(path,'utf8'),stale);
 }
});
test('desktop picker log records rendered Smart options and choices, not prefetch or credentials',async t=>{
 const desk=await desktop(t,{smartNetworks:async()=>[network]});
 const [status,data]=await desk('smart-networks');assert.equal(status,200);const picker=data.pickerLog;
 assert.ok(Number.isSafeInteger(picker));const events=async()=>(await desk('network-log'))[1].events;
 assert.deepEqual(await events(),[]);
 for(const event of ['displayed','selected','confirmed'])assert.equal((await desk('picker-log',{picker,event,index:0}))[0],200);
 assert.deepEqual((await events()).map(e=>[e.step,e.outcome,e.interface,e.address]),[
   ...['Displayed interface','Preselected','User selected','Confirmed for setup'].map(o=>['Network interface',o,'Fixture','10.1.0.2'])]);
 assert.equal((await desk('picker-log',{picker,event:'selected',index:2}))[0],400);
 assert.equal((await desk('picker-log',{picker,event:'selected',index:0,password:'never-retain'}))[0],400);
 assert.equal((await desk('picker-log',{picker,event:'selected',index:0},{origin:'https://elsewhere.invalid'}))[0],403);
 const saved=JSON.stringify(await events());for(const value of [network.choice,network.ssid,network.bssid,'never-retain'])assert.ok(!saved.includes(value));
});
test('manual recovery routes are gone; handoff endpoints require desktop same-origin POST',async t=>{
 const removed=['ap-verify','ap-finish','ap-find','ap-choose'];
 const protectedRoutes=['ap-rejoin','ap-return','claim-device'];
 for(const host of ['mac','windows']){
  const {request:a,begin}=await sender(t,{host,runAP:async()=>({ip:null})});
  const {job:{id},ticket}=await begin(input);await deliver(ticket);
  const visit={'x-lumatess-visit':ticket.id};
  for(const route of removed){
   assert.equal((await a(route))[0],404);assert.equal((await a(route,{id}))[0],404);
   assert.equal((await a(route,{id},{origin:'http://elsewhere.invalid'}))[0],403);
  }
  for(const route of ['ap-purple',...protectedRoutes]){
   const headers=route==='ap-purple'?{}:visit;
   assert.equal((await a(route,null,headers))[0],405);
   assert.equal((await a(route,{id},{...headers,origin:'http://elsewhere.invalid'}))[0],403);
  }
  for(const route of protectedRoutes){
   const body={id,operation:ticket.id};
   assert.equal((await a(route,body))[0],403);
   assert.equal((await a(route,body,visit))[0],409); // No prompt or completed receipt.
  }
 }
 for(const a of [await app(t),await desktop(t,{smartOnly:true})]){
  for(const route of ['ap-purple',...removed])assert.equal((await a(route,{id:'unused'}))[0],404);
 }
});
test('desktop Smart inventory is read-only, authorized and scoped to its own window',async t=>{
 let reads=0;const desk=await desktop(t,{smartNetworks:async()=>{reads++;return [network];}},null);
 assert.equal((await desk('smart-networks'))[0],403);
 assert.equal((await desk('smart-networks',{},auth))[0],405);
 assert.equal((await desk('smart-networks',null,{...auth,origin:'http://unrelated.test'}))[0],403);assert.equal(reads,0);
 assert.deepEqual(await desk('smart-networks',null,auth),[200,{link:'unknown',networks:[network],pickerLog:1}]);assert.equal(reads,1);
});
test('Smart send is explicit, bounded to one active session, and publishes only a candidate address',async t=>{
 let sends=0,finish;
 const {request:a,begin}=await sender(t,{smartNetworks:async()=>[network],runSmart:async({signal})=>{
  sends++;assert.equal(signal.aborted,false);return new Promise(r=>finish=r);
 }});
 assert.equal((await a('start',{...smart,confirmed:false}))[0],400);
 assert.equal((await a('start',smart))[0],409); // No native ticket.
 const {job:s,ticket}=await begin(smart);
 assert.equal(JSON.stringify(s).includes(input.password),false);assert.equal(sends,0);
 await deliver(ticket);
 const replay={...smart,operation:ticket.id};
 assert.deepEqual(await a('start',replay),[409,{error:'Another setup is in progress.'}]);
 assert.equal(sends,1);finish({ip:'10.1.0.44',mac:'02:11:22:33:44:55'});
 const [code,report]=await a('status?id='+s.id);assert.equal(code,200);assert.equal(report.state,'reported');assert.equal(report.ip,'10.1.0.44');assert.equal(report.mac,undefined);assert.doesNotMatch(report.message,/verify it/i);
 assert.deepEqual(await a('start',replay),[409,{error:'Setup is no longer active.'}]);assert.equal(sends,1);
 assert.equal((await a('verify',{id:s.id,ip:report.ip}))[0],404);assert.deepEqual((await a('cancel',{id:s.id}))[1],report);
});
test('Smart receipt wait expiring is timed-out, not sent or reported',async t=>{
 const {request:a,begin}=await sender(t,{smartNetworks:async()=>[network],runSmart:async()=>{throw Object.assign(Error(),{code:'SMART_TIMEOUT'});}});
 const {job,ticket}=await begin(smart);await deliver(ticket);
 assert.equal((await a('status?id='+job.id))[1].state,'timed-out');
});
test('cancel aborts the sender and late completions cannot change state',async t=>{
 let release,signal;
 const {request:a,begin}=await sender(t,{smartNetworks:async()=>[network],runSmart:async opts=>{
  signal=opts.signal;return new Promise(r=>release=r);
 }});
 const {job,ticket}=await begin(smart);await deliver(ticket);
 assert.equal(signal.aborted,false);
 assert.equal((await a('cancel',{id:job.id}))[1].state,'cancelled');assert.equal(signal.aborted,true);
 release({ip:'10.1.0.44'});assert.equal((await a('status?id='+job.id))[1].state,'cancelled');
});

test('AP status distinguishes write completion, device report, timeout, unknown and failure; no post-send probe or cancellation',async t=>{
 let run,probes=0;
 const {request:a,begin}=await sender(t,{runAP:()=>run(),checkAP:async()=>({ready:false}),interfaces:async()=>[],probe:async()=>{probes++;},findHomeDevices:async()=>{probes++;}});
 for(const [work,state,ip] of [
  [()=>({ip:null}),'sent'], [()=>({ip:'10.1.0.44'}),'reported','10.1.0.44'],
  [()=>({ip:'192.0.2.44'}),'reported'], [()=>undefined,'unverified'],
  [()=>{throw Object.assign(Error(),{code:'AP_TIMEOUT'});},'timed-out'], [()=>{throw Error();},'failed'],
 ]){
  run=work;const {job:start,ticket}=await begin(input);await deliver(ticket);
  const [code,result]=await a('status?id='+start.id);assert.equal(code,200);assert.equal(result.state,state);
  assert.equal(result.ip,ip);
  assert.doesNotMatch(result.message,/verify it|before retrying/i);
  assert.notEqual(result.ip,'192.0.2.44'); // Do not publish non-private candidates.
  assert.equal((await a('verify',{id:start.id,ip:'10.1.0.44'}))[0],404);
  assert.deepEqual((await a('cancel',{id:start.id}))[1],result);
 }
 assert.equal(probes,0);
});

test('AP watchdog timeout is not write completion; late transport resolution cannot upgrade it',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 t.mock.method(performance,'now',()=>1000);
 // The earlier of the native visit expiry and the AP send watchdog wins.
 for(const [budget,timeout] of [[90000,90000],[300000,175000]]){
  const ticket=smartOperation(performance.now()+budget,'ap');
  let signal,finish;
  const session=createSetupSession({smartOperation:()=>ticket,runAP:opts=>{signal=opts.signal;return new Promise(r=>finish=r);}});
  const {id}=await session.handle('start',{...input,operation:ticket.id});
  assert.equal(signal,undefined);await deliver(ticket);
  t.mock.timers.tick(timeout-1);assert.equal(signal.aborted,false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted,true);assert.equal((await session.handle('status',{id})).state,'timed-out');
  finish({ip:'10.1.0.44'});await new Promise(r=>setImmediate(r));
  assert.equal((await session.handle('status',{id})).state,'timed-out');
 }
});
