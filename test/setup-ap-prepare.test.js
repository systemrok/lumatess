import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createAPBackend} from '../app/src/setup-ap.js';
import {createStudioServer} from '../app/src/server.js';
const wlan={id:'fixture',ssid:'Tittle-AP',address:'192.168.1.42',prefix:24,gateway:'192.168.1.1'};
test('early AP receiver checks a unique local binding, closes before returning, and does not connect or write',async()=>{
 let rows=[],listens=0,closes=0,fail=false;
 const backend=createAPBackend({inventory:async()=>rows,makeSocket:assert.fail,makeServer:()=>{
   const s=new EventEmitter();s.listen=opts=>{assert.equal(opts.host,wlan.address);assert.equal(opts.port,9999);assert.equal(opts.exclusive,true);listens++;queueMicrotask(()=>s.emit(fail?'error':'listening'));};
   s.close=cb=>{closes++;queueMicrotask(cb);};return s;
 }});
 assert.deepEqual(await backend.prepareAP(),{ready:false});assert.equal(listens,0);
 rows=[wlan];assert.deepEqual(await backend.checkAP(),{ready:true});assert.equal(listens,0);
 assert.deepEqual(await backend.prepareAP(),{ready:true});assert.equal(closes,1);
 fail=true;assert.deepEqual(await backend.prepareAP(),{ready:false});assert.equal(listens,2);
});
test('Windows AP preflight is a native same-origin action with no client binding or credentials',async t=>{
 for(const platform of ['win32','darwin','web']){
  let calls=0;const native=platform!=='web';const s=createStudioServer(native?{desktopModes:true,desktopPlatform:platform,authorizeClient:()=>true,setupOptions:{prepareAP:async()=>{calls++;return {ready:true};}}}:{});
  await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>{s.closeAllConnections();return new Promise(r=>s.close(r));});
  const base=`http://127.0.0.1:${s.address().port}`;const post=(body,origin=base)=>fetch(base+'/api/setup/ap-prepare',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)});
  const caps=await (await fetch(base+'/api/setup/capabilities')).json();
  if(platform==='win32'){
   assert.equal(caps.winAPPrepare,true);assert.equal((await fetch(base+'/api/setup/ap-prepare')).status,405);
   assert.equal((await post({},'http://different.invalid')).status,403);assert.equal((await post({ip:wlan.address})).status,400);
   assert.deepEqual(await (await post({})).json(),{ready:true});assert.equal(calls,1);
  }else{assert.notEqual(caps.winAPPrepare,true);assert.equal((await post({})).status,404);assert.equal(calls,0);}
 }
});
