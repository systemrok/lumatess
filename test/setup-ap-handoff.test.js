import test from 'node:test';
import assert from 'node:assert/strict';
import {createSetupSession} from '../app/src/setup-session.js';
const start={method:'ap',confirmed:true,ssid:'Fixture',password:'not-a-real-password'};
const ip='10.0.0.43',mac='02:10:11:12:13:14',device={ip,mac,name:'Tittle'};
const tick=()=>new Promise(r=>setImmediate(r));
test('purple authorizes one in-session AP finish; no report requires a fresh named choice, not an IP',async()=>{
 let writes=0;const saved=[],reads=[];
 const s=createSetupSession({runAP:async o=>{o.onAPBinding('radio');o.onAwaitPurple();if(await o.purple)writes++;return {ip:null,completion:'confirmed'};},findHomeDevices:async o=>{reads.push(o);return {networkReady:true,devices:[device]};},saveDevice:async d=>saved.push(d)});
 const {id}=await s.handle('start',start);await tick();
 assert.equal((await s.handle('status',{id})).state,'ap-await-purple');assert.equal(writes,0);
 await assert.rejects(s.handle('ap-purple',{id,confirmed:false}));await s.handle('ap-purple',{id,confirmed:true});await assert.rejects(s.handle('ap-purple',{id,confirmed:true}));await tick();
 assert.equal(writes,1);assert.equal((await s.handle('status',{id})).state,'ap-completed');assert.equal(saved.length,0);
 await assert.rejects(s.handle('ap-find',{id,ip}));const r=await s.handle('ap-find',{id});assert.equal(r.found,false);assert.deepEqual(r.choices.map(x=>x.name),['Tittle']);assert.equal(saved.length,0);
 assert.equal(reads[0].interfaceId,'radio');assert.equal(reads[0].ssid,'Fixture');assert.ok(!('password' in reads[0]));assert.ok(!JSON.stringify(r).includes(ip));
 await assert.rejects(s.handle('ap-choose',{id,choice:ip}));const pick={id,choice:r.choices[0].choice};assert.equal((await s.handle('ap-choose',pick)).found,true);assert.equal(reads.length,2);assert.equal(saved.length,1);
 await s.handle('ap-find',{id});assert.equal(saved.length,1);assert.equal(writes,1);s.close();
});
test('reported IP alone can proceed to a named choice without auto-saving or resending',async()=>{
 let sends=0,saves=0;const s=createSetupSession({runAP:async o=>{sends++;o.onAPBinding('radio');return {ip};},
   findHomeDevices:async o=>{assert.equal(o.ip,ip);return {networkReady:true,devices:[device]};},saveDevice:async()=>saves++});
 const {id}=await s.handle('start',start);await tick();const r=await s.handle('ap-find',{id});assert.equal(r.found,false);
 assert.equal(r.choices.length,1);assert.equal(saves,0);assert.equal((await s.handle('ap-choose',{id,choice:r.choices[0].choice})).found,true);
 assert.equal(saves,1);assert.equal(sends,1);s.close();
});
test('unacknowledged finish remains unconfirmed even when matching moved device found',async()=>{
 const s=createSetupSession({runAP:async o=>{o.onAPBinding('radio');return {ip,mac,completion:'unconfirmed'};},findHomeDevices:async()=>({networkReady:true,devices:[{...device,ip:'10.0.0.45'}]}),saveDevice:async()=>{}});
 const {id}=await s.handle('start',start);await tick();assert.equal((await s.handle('ap-find',{id})).found,true);assert.match((await s.handle('status',{id})).state,/unconfirmed/);await assert.rejects(s.handle('ap-purple',{id,confirmed:true}));await assert.rejects(s.handle('ap-finish',{id,confirmed:true}));s.close();
});
