import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createStudioServer} from '../app/src/server.js';

const ip='10.3.2.8', mac='02:11:22:33:44:88';
const network={choice:'a'.repeat(64),interface:'fixture',localIp:'10.3.2.2'};
const input={confirmed:true,ssid:'fixture-home',password:'fixture-key'};
async function fixture(t,setupOptions) {
  const dataDir=await mkdtemp(join(tmpdir(),'setup-saved-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const server=createStudioServer({dataDir,authorizeClient:()=>true,setupOptions});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
  const origin=`http://127.0.0.1:${server.address().port}`;
  async function api(path,body,method=body?'POST':'GET') {
    const r=await fetch(origin+'/api/'+path,{method,headers:{origin,'content-type':'application/json'},body:body&&JSON.stringify(body)});
    return {code:r.status,...await r.json()};
  }
  return {api,file:join(dataDir,'saved-tittles.json')};
}
test('AP save waits for home verification; a failed store does not undo or retry the finish',async t=>{
 let finishes=0;const {api,file}=await fixture(t,{runAP:async o=>{o.onAPBinding('radio');finishes++;return {ip,mac,completion:'confirmed'};},findHomeDevices:async()=>({networkReady:true,devices:[{ip,mac,name:'Fixture cube'}]})});
 const {id}=await api('setup/start',{...input,method:'ap'});const status=()=>api('setup/status?id='+id);
 assert.deepEqual([(await status()).state,(await status()).saved],['ap-completed',undefined]);assert.deepEqual((await api('saved-tittles')).tittles,[]);
 await writeFile(file,'bad fixture json');assert.equal((await api('setup/ap-find',{id})).saved,false);
 await writeFile(file,'[]');assert.equal((await status()).saved,false);assert.equal(finishes,1);
 assert.deepEqual((await api('saved-tittles')).tittles,[]);
});

test('AP handoff takes hints from the saved store, never the renderer; no-report still requires a fresh choice',async t=>{
  let sends=0;const calls=[];
  const {api}=await fixture(t,{runAP:async o=>{sends++;o.onAPBinding('radio');return {ip:null,completion:'confirmed'};},findHomeDevices:async o=>{
    calls.push(o);return {networkReady:true,devices:[{ip,mac,name:'Current cube'}]};}});
  await api('saved-tittles',{ipAddress:ip,macAddress:mac,name:'Old label'});
  const {id}=await api('setup/start',{...input,method:'ap'});
  assert.equal((await api('setup/ap-find',{id,saved:[{ipAddress:ip}]})).code,400);
  const first=await api('setup/ap-find',{id});assert.equal(first.found,false);assert.equal(first.choices[0].name,'Current cube');
  assert.deepEqual(calls[0].saved,[{ipAddress:ip,macAddress:mac}]);assert.equal(calls[0].allowHomeRebind,true);
  assert.equal((await api('saved-tittles')).tittles[0].name,'Old label');
  assert.equal((await api('setup/ap-choose',{id,choice:first.choices[0].choice})).found,true);
  assert.equal(calls[1].mac,mac);assert.equal((await api('saved-tittles')).tittles[0].name,'Current cube');assert.equal(sends,1);
});

test('disabled wizard cannot create a setup job or inventory',async t=>{
  const {api,file}=await fixture(t,undefined);
  assert.equal((await api('setup/start',{...input,method:'ap',ip,mac,completion:'confirmed'})).code,404);
  assert.deepEqual((await api('saved-tittles')).tittles,[]);
  await assert.rejects(readFile(file),{code:'ENOENT'});
});

test('neither transport promotes a candidate, untrusted address or unusable identity',async t=>{
  let reply;const runner=async()=>reply;
  const {api,file}=await fixture(t,{runAP:runner,runSmart:runner,smartNetworks:async()=>[network]});
  for(const method of ['ap','smart']) for(const result of [
    {ip:null},{ip,mac},{ip,mac,completion:'unconfirmed'},{ip,mac,completion:'unverified'},
    {ip,completion:'confirmed'}, {ip,mac:'02:00:00:00:00:00',completion:'confirmed'},
    {ip:'192.168.1.1',mac,completion:'confirmed'},{ip:'192.0.2.44',mac,completion:'confirmed'}
  ]) {
    reply=result;const body={...input,method,...(method==='smart'?{choice:network.choice,bssid:'02:11:22:33:44:55'}:{ip,mac,saved:true,completion:'confirmed'})};
    const {id,code}=await api('setup/start',body);assert.equal(code,202);
    assert.ok(!Object.hasOwn(await api('setup/status?id='+id),'saved'));
  }
  await assert.rejects(readFile(file),{code:'ENOENT'});
});

for(const method of ['ap','smart']) test(`${method} persists verified identity without relying on a status poll, merges moved identity and ignores request-only fields`,async t=>{
  const {promise,resolve}=Promise.withResolvers();
  const {api,file}=await fixture(t,{smartNetworks:async()=>[network],runAP:o=>{o.onAPBinding('radio');return promise;},runSmart:()=>promise,findHomeDevices:async()=>({networkReady:true,devices:[{ip,mac,name:'Fixture cube'}]})});
  const old='10.3.2.7';
  await api('saved-tittles',{ipAddress:old,macAddress:mac,firmwareVersion:25});
  await api('saved-tittles',{ipAddress:old,name:'Den'},'PATCH');
  await api('saved-tittles',{ipAddress:ip,macAddress:'02:11:22:33:44:77',name:'Stale'});
  const job=await api('setup/start',{...input,method,...(method==='smart'?{choice:network.choice,bssid:'02:11:22:33:44:55'}:{})});
  assert.equal(job.code,202);
  // Closing the wizard stops all status reads; it does not cancel the native job.
  resolve({ip,mac,completion:'confirmed',...input,currentMode:'Music'});
  if(method==='ap'){await delay(0);assert.equal((await api('setup/ap-find',{id:job.id})).found,true);}
  let rows;
  for(let n=0;n<50;n++) {rows=(await api('saved-tittles')).tittles;if(rows.length===1) break; await delay(10);}
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].ipAddress,rows[0].macAddress,rows[0].name,rows[0].customName,rows[0].firmwareVersion],[ip,mac,'Den',true,25]);
  const bytes=await readFile(file,'utf8');
  assert.doesNotMatch(bytes,/fixture-key|fixture-home|currentMode|Music|confirmed|password/i);
  for(let i=0;i<3;i++) {
    const jobState=await api('setup/status?id='+job.id);
    assert.equal(jobState.state,method==='ap'?'ap-completed':'completed');assert.equal(jobState.saved,true);
    assert.doesNotMatch(JSON.stringify(jobState),/fixture-key|fixture-home|02:11|Music/);
  }
  assert.equal(await readFile(file,'utf8'),bytes);
});
