import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioServer} from '../app/src/server.js';
test('Smart-only desktop denies forged AP checks and starts before transport',async t=>{
 let apCalls=0; const server=createStudioServer({authorizeClient:()=>true,setupOptions:{smartOnly:true,runAP:()=>{apCalls++;},checkAP:()=>{apCalls++;return {ready:true};},smartNetworks:async()=>[]}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const origin='http://127.0.0.1:'+server.address().port;
 const rq=(p,body)=>fetch(origin+'/api/setup/'+p,{method:body?'POST':'GET',headers:{origin,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
 assert.deepEqual(await (await rq('capabilities')).json(),{enabled:true,methods:['smart']});assert.equal((await rq('ap-check')).status,404);assert.equal((await rq('start',{method:'ap',confirmed:true,ssid:'fixture',password:'fixture'})).status,404);assert.equal(apCalls,0);assert.deepEqual(await (await rq('smart-networks')).json(),{networks:[]});
});
