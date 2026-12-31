import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioServer} from '../app/src/server.js';
test('Smart-only desktop denies forged AP checks and starts before transport',async t=>{
 for(const desktopPlatform of ['win32','darwin']){
  let apCalls=0;
  const server=createStudioServer({desktopModes:true,desktopPlatform,
   authorizeClient:req=>req.headers['x-test']==='yes',setupOptions:{
    smartOnly:true,runAP:()=>{apCalls++;},checkAP:()=>{apCalls++;return {ready:true};},smartNetworks:async()=>[]
   }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
  const origin='http://127.0.0.1:'+server.address().port;
  const rq=(p,body)=>fetch(origin+'/api/setup/'+p,{method:body?'POST':'GET',redirect:'error',
   headers:{origin,'x-test':'yes','content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  const caps=await rq('capabilities');assert.equal(caps.status,200);
  assert.deepEqual(await caps.json(),{enabled:true,methods:['smart'],...(desktopPlatform==='win32'?{smartReceiverCheck:true}:{})});
  assert.equal((await rq('ap-check')).status,404);
  for(const password of ['fixture','fixture-only']){
   assert.equal((await rq('start',{method:'ap',confirmed:true,ssid:'fixture',password})).status,404);
  }
  assert.equal(apCalls,0);
  const inventory=await rq('smart-networks');assert.equal(inventory.status,200);
  assert.deepEqual(await inventory.json(),{link:'unknown',networks:[]});
 }
});
