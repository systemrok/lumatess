import test from 'node:test';
import assert from 'node:assert/strict';
import {createSetupSession} from '../app/src/setup-session.js';
const ip='10.8.0.21',mac='02:20:30:40:50:60';
const inputs={method:'ap',ssid:'fixture',password:'fixture-password',confirmed:true};
async function handoff(devices,{reported=true}={}){
 let saves=0,finds=0;const s=createSetupSession({runAP:async o=>{o.onAPBinding('radio');return {ip:reported?ip:null,mac:reported?mac:undefined,completion:'confirmed'};},
 findHomeDevices:async()=>({networkReady:true,devices:devices(finds++)}),saveDevice:async()=>saves++});
 const {id}=await s.handle('start',inputs);await new Promise(r=>setImmediate(r));return {s,id,scan:()=>s.handle('ap-find',{id}),choose:choice=>s.handle('ap-choose',{id,choice}),saves:()=>saves};
}
const cube={ip,mac,name:'Fixture'};
test('no typed-IP verification or explicit LAN finish is available',async()=>{
 const j=await handoff(()=>[cube]);for(const action of ['ap-verify','ap-finish'])await assert.rejects(j.s.handle(action,{id:j.id,ip}),{status:404});assert.equal(j.saves(),0);
});
test('reported identity mismatch, duplicate address or duplicate MAC does not save',async()=>{
 for(const rows of [[{...cube,mac:'02:33:44:55:66:77'}],[cube,{...cube,ip:'10.8.0.22'}],[cube,{...cube,mac:'02:33:44:55:66:77'}]]){
  const j=await handoff(()=>rows);const r=await j.scan();assert.equal(r.found,false);assert.deepEqual(r.choices,[]);assert.equal(j.saves(),0);
 }
});
test('two indistinguishable responders cannot be chosen by discovery order',async()=>{
 const j=await handoff(()=>[cube,{...cube,ip:'10.8.0.22',mac:'02:33:44:55:66:77'}],{reported:false});const r=await j.scan();assert.equal(r.ambiguous,true);assert.deepEqual(r.choices,[]);assert.equal(j.saves(),0);
});
test('choosing a name rechecks identity; stale, changed or consumed choices cannot save',async()=>{
 const j=await handoff(n=>n<2?[cube]:[{...cube,mac:'02:33:44:55:66:77'}],{reported:false});const first=(await j.scan()).choices[0].choice;const second=(await j.scan()).choices[0].choice;
 await assert.rejects(j.choose(first));assert.equal((await j.choose(second)).found,false);await assert.rejects(j.choose(second));assert.equal(j.saves(),0);
});
