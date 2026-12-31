import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import {createStudioServer} from '../app/src/server.js';
import {smartOperation} from '../app/src/setup-session.js';
import {matchHotspot} from '../app/src/setup-home-find.js';
import {inventoryRecord} from '../app/public/studio-completion.js';

const ip='10.3.2.8', mac='00:11:22:33:44:88',hotspot='02:11:22:33:44:88';
const input={confirmed:true,ssid:'fixture-home',password:'fixture-key'};
const network={choice:'a'.repeat(64),interface:'fixture',localIp:'10.3.2.2',
  ssid:input.ssid,bssid:'02:11:22:33:44:55',band:'2.4'};
const cube={ip,mac,name:'Fixture cube',firmware:'2.10'};
const record={ipAddress:ip,macAddress:mac,name:cube.name,firmwareVersionLabel:cube.firmware};
function verifiedHome(o){
  o.onVerifiedLink({current:()=>true});
  return {networkReady:true,devices:[cube]};
}
async function fixture(t,options) {
  // Both startup diagnostics and Smart's live link pin read the OS inventory.
  const list=t.mock.method(os,'networkInterfaces',()=>({fixture:[{family:'IPv4',address:network.localIp,
    netmask:'255.255.255.0',internal:false}]}));
  syncBuiltinESMExports();t.after(()=>{list.mock.restore();syncBuiltinESMExports();});
  const dataDir=await mkdtemp(join(os.tmpdir(),'setup-saved-'));
  const key=randomUUID();let visit;
  const unexpected=()=>assert.fail('Unexpected setup transport');
  const setupOptions=options && {runAP:unexpected,runSmart:unexpected,findHomeDevices:unexpected,
    smartNetworks:async()=>[network],smartOperation:()=>visit,...options};
  const server=createStudioServer({dataDir,desktopModes:true,desktopPlatform:'win32',
    authorizeClient:req=>req.headers['x-test-client']===key,setupOptions});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{
    visit?.revoke();server.closeAllConnections();await new Promise(r=>server.close(r));
    await rm(dataDir,{recursive:true,force:true});
  });
  const origin=`http://127.0.0.1:${server.address().port}`;
  async function api(path,body,operation) {
    const headers={origin,'content-type':'application/json','x-test-client':key};
    if(operation)headers['x-lumatess-visit']=operation;
    const r=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',headers,redirect:'error',body:body&&JSON.stringify(body)});
    return {...await r.json(),code:r.status};
  }
  async function start(method,extra={},expected=202){
    visit?.revoke();
    const fields={...input,method,...extra};
    if(method==='smart'){
      const offered=await api('setup/smart-networks');assert.equal(offered.code,200);
      assert.deepEqual(offered.networks.map(n=>n.choice),[network.choice]);
      fields.choice=network.choice;fields.bssid=network.bssid;
    }
    visit=smartOperation(performance.now()+60000,method);
    const operation=visit.id;
    const job=await api('setup/start',{...fields,operation});assert.equal(job.code,expected);
    if(expected!==202)return;
    assert.equal(job.state,'sending');assert.equal(visit.deliver(performance.now()),true);await tick();
    const id=job.id;
    const call=(action,extra={})=>api('setup/'+action,{id,operation,...extra},operation);
    return {id,operation,call,status:()=>api('setup/status?id='+id),save:body=>api('saved-tittles',body,operation)};
  }
  return {api,start,file:join(dataDir,'saved-tittles.json')};
}

test('AP save waits for home verification; a failed store does not undo or retry the finish',async t=>{
  let finishes=0;
  const {api,file,start}=await fixture(t,{runAP:async o=>{
    o.onAPBinding('radio',hotspot);o.onStage('attempted');finishes++;
    return {...cube,completion:'confirmed',finishAttempted:true};
  },findHomeDevices:verifiedHome});
  const j=await start('ap');
  assert.equal((await j.status()).state,'ap-completed');assert.equal((await j.save(record)).code,409);
  assert.deepEqual((await api('saved-tittles')).tittles,[]);
  assert.equal((await j.call('ap-return')).code,200);
  assert.deepEqual(inventoryRecord((await j.call('claim-device')).device),record);
  await writeFile(file,'bad fixture json');assert.equal((await j.save(record)).code,500);
  assert.equal(await readFile(file,'utf8'),'bad fixture json');
  await writeFile(file,'[]');assert.equal((await j.save(record)).code,409);
  const status=await j.status();assert.equal(status.state,'ap-completed');assert.ok(!Object.hasOwn(status,'saved'));
  assert.equal(finishes,1);assert.deepEqual((await api('saved-tittles')).tittles,[]);
});

test('AP no-report claim requires a fresh paired peer; neither renderer nor saved label supplies proof',async t=>{
  let sends=0;const calls=[];
  const {api,start,file}=await fixture(t,{runAP:async o=>{
    sends++;o.onAPBinding('radio',hotspot);o.onStage('attempted');o.onAwaitPurple();
    if(!await o.purple)return {completion:'not-sent'};
    return {ip:null,finishAttempted:true,completion:'confirmed'};
  },findHomeDevices:async o=>{
    calls.push(o);return {...verifiedHome(o),recovered:matchHotspot(o.hotspot,[[ip,mac,cube.name]])};
  }});
  assert.equal((await api('saved-tittles',{ipAddress:ip,macAddress:mac,name:'Old label'})).code,200);
  const before=await readFile(file,'utf8');const j=await start('ap');
  assert.equal((await api('setup/ap-purple',{id:j.id,confirmed:true})).code,200);
  assert.equal((await j.call('ap-return')).code,200);
  assert.equal((await api('setup/claim-device',{id:j.id,operation:j.operation})).code,403);
  assert.equal((await j.call('claim-device',{saved:[{ipAddress:ip}]})).code,400);assert.equal(calls.length,0);
  const claim=await j.call('claim-device');assert.equal(claim.code,200);assert.deepEqual(inventoryRecord(claim.device),record);
  assert.equal(calls.length,1);assert.equal(calls[0].hotspot,hotspot);assert.equal(calls[0].allowHomeRebind,true);
  assert.equal(calls[0].reportOnly,true);assert.ok(!('saved' in calls[0]) && !('password' in calls[0]));
  assert.equal((await j.save(record)).code,409);assert.equal(await readFile(file,'utf8'),before);
  assert.equal((await api('saved-tittles')).tittles[0].name,'Old label');assert.equal(sends,1);
});

test('disabled wizard cannot create a setup job or inventory',async t=>{
  const {api,file}=await fixture(t,undefined);
  assert.equal((await api('setup/start',{...input,method:'ap',ip,mac,completion:'confirmed'})).code,404);
  assert.deepEqual((await api('saved-tittles')).tittles,[]);
  await assert.rejects(readFile(file),{code:'ENOENT'});
});

test('neither transport promotes a candidate, untrusted address or unusable identity',async t=>{
  let reply,runs=0;const runner=async()=>{runs++;return reply;};
  const {start,file}=await fixture(t,{runAP:runner,runSmart:runner});
  for(const method of ['ap','smart']){
    const before=runs;
    await start(method,{ip,mac,saved:true,completion:'confirmed'},400);
    assert.equal(runs,before);
    for(const result of [
      {ip:null},{ip,mac},{ip,mac,completion:'unconfirmed'},
      ...(method==='smart'?[{ip,mac,completion:'confirmed'}]:[]),{ip,mac,completion:'unverified'},
      {ip,completion:'confirmed'}, {ip,mac:'02:00:00:00:00:00',completion:'confirmed'},
      {ip:'192.168.1.1',mac,completion:'confirmed'},{ip:'192.0.2.44',mac,completion:'confirmed'}
    ]) {
      const prior=runs;reply=result;const j=await start(method);assert.equal(runs,prior+1);
      const status=await j.status();assert.equal(status.code,200);assert.ok(!Object.hasOwn(status,'saved'));
      if(method==='ap')assert.equal((await j.call('ap-return')).code,409);
      assert.equal((await j.call('claim-device')).code,409);assert.equal((await j.save(record)).code,409);
    }
  }
  await assert.rejects(readFile(file),{code:'ENOENT'});
});

for(const method of ['ap','smart']) test(`${method} saves only the verified identity without polling and refuses moved or conflicting inventory`,async t=>{
  const peer=method==='ap'?cube:{...cube,name:'Fixture Tittle'};
  const expected={...record,name:peer.name};
  let finish;
  const {api,file,start}=await fixture(t,{
    runAP:o=>{o.onAPBinding('radio',hotspot);o.onStage('attempted');return finish.promise;},
    runSmart:async o=>{
      const result=await finish.promise;
      if(!await o.confirmSmart(peer,o.signal) || !o.beforeFinish(peer))return {ip,completion:'not-sent'};
      return result;
    },findHomeDevices:verifiedHome});
  async function verified(){
    finish=Promise.withResolvers();const j=await start(method);
    finish.resolve({...peer,completion:'confirmed',finishAttempted:true,...input,currentMode:'Music'});await tick();
    if(method==='ap')assert.equal((await j.call('ap-return')).code,200);
    const claim=await j.call('claim-device');assert.equal(claim.code,200);
    assert.deepEqual(claim.device,{...expected,port:9999,source:'device-info'});
    return j;
  }
  const moved={ipAddress:'10.3.2.7',macAddress:mac,firmwareVersion:25,name:'Den',customName:true};
  const stale={ipAddress:ip,macAddress:'02:11:22:33:44:77',name:'Stale'};
  for(const rows of [[moved],[stale],[moved,stale]]){
    const before=JSON.stringify(rows);await writeFile(file,before);
    const j=await verified();assert.equal((await j.save(expected)).code,409);
    assert.equal(await readFile(file,'utf8'),before);
  }
  // A compatible partial record can be completed, but only by an explicit guarded POST.
  const partial=JSON.stringify([{ipAddress:ip,macAddress:mac}]);await writeFile(file,partial);
  const forged=await verified();assert.equal((await forged.save({...expected,currentMode:'Music'})).code,409);
  assert.equal(await readFile(file,'utf8'),partial);
  const j=await verified();assert.equal(await readFile(file,'utf8'),partial);
  assert.equal((await j.save(expected)).code,200);
  const rows=(await api('saved-tittles')).tittles;assert.equal(rows.length,1);
  assert.deepEqual(inventoryRecord(rows[0]),expected);assert.equal(rows[0].customName,false);
  const bytes=await readFile(file,'utf8');
  assert.doesNotMatch(bytes,/fixture-key|fixture-home|currentMode|Music|confirmed|password/i);
  for(let i=0;i<3;i++) {
    const status=await j.status();
    assert.equal(status.state,method==='ap'?'ap-completed':'completed');assert.ok(!Object.hasOwn(status,'saved'));
    assert.doesNotMatch(JSON.stringify(status),/fixture-key|fixture-home|(?:00|02):11|Music/);
  }
  assert.equal((await j.save(expected)).code,409);assert.equal(await readFile(file,'utf8'),bytes);
});

test('ordinary inventory, unlike a setup claim, merges a moved MAC and preserves legacy firmware',async t=>{
  const {api,file}=await fixture(t,undefined);
  await writeFile(file,JSON.stringify([{ipAddress:'10.3.2.7',macAddress:mac,firmwareVersion:25,name:'Den',customName:true}]));
  assert.equal((await api('saved-tittles',{ipAddress:ip,macAddress:'02:11:22:33:44:77',name:'Stale'})).code,200);
  const result=await api('saved-tittles',record);assert.equal(result.code,200);assert.equal(result.tittles.length,1);
  const [row]=result.tittles;assert.deepEqual(inventoryRecord(row),record);
  assert.equal(row.customName,false);assert.equal(row.firmwareVersion,25);
});
