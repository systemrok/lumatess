import test from 'node:test';
import assert from 'node:assert/strict';
import {createDeviceOperations} from '../app/src/rc-device.js';
import {createLightPacket,parseAck} from '../app/src/tittle-protocol.js';

// Packet payloads from the owner-observed blue -> red exchange, with no LAN identifiers.
const ip='192.168.2.11', light={ip,red:255,green:0,blue:0,intensity:12};
const short='00 00 0d 0a', long='00 00 10 00 0d 0a';
function fixture(){
  const f={mac:'02:00:00:00:00:01',time:0,reply:short,sends:0,status:{ipAddress:ip,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:5}};
  const ops=createDeviceOperations({probeTittle:async()=>f.status,sendLightCommand:async(target,{red,green,blue,intensity})=>{
    assert.equal(target,ip); f.sends++;assert.equal(createLightPacket(red,green,blue,intensity).toString('hex'),'10ff00000c0d0a');
    const ack=parseAck(Buffer.from(f.reply.replaceAll(' ',''),'hex'));return {ok:true,responseHex:ack.responseHex,ack};
  }},undefined,async()=>f.mac,()=>f.time);
  return Object.assign(f,{probe:()=>ops('/api/probe',{ip}),send:()=>ops('/api/light',light)});
}
test('Off always encodes black at zero intensity, never the orange picker default',async()=>{
  const wire=[];const ops=createDeviceOperations({sendLightCommand:async(target,{red,green,blue,intensity})=>{
    assert.equal(target,ip);wire.push(createLightPacket(red,green,blue,intensity).toString('hex'));return {ok:true,responseHex:long};
  }});
  await ops('/api/off',{ip});assert.deepEqual(wire,['10000000000d0a']);
});
test('publish resolved neighbor MAC on status without overwriting device identity',async()=>{
  const f=fixture();assert.equal((await f.probe()).device.macAddress,f.mac);
  f.mac=null;assert.ok(!(await f.probe()).device.macAddress);
  f.mac='02:00:00:00:00:02';f.status.macAddress='02:00:00:00:00:aa';assert.equal((await f.probe()).device.macAddress,f.status.macAddress);
  delete f.status.macAddress;f.status.source='manual-probe';assert.ok(!(await f.probe()).device.macAddress);
});
const reject=f=>assert.rejects(f.send(),e=>e.status===502);
test('captured short light reply after restart: retain positive firmware proof for the same neighbor only',async()=>{
  const f=fixture();await f.probe();f.status={ipAddress:ip,source:'manual-probe'};await f.probe();
  const result=await f.send();assert.equal(result.lightAckFirmware,'2.5');assert.equal(result.responseHex,short);assert.equal(f.sends,1);
});
test('short ACK on any firmware still requires positive status from the same neighbor',async()=>{
  for(const [major,minor] of [[2,1],[2,10],[3,17]]) {
    const f=fixture();f.status.firmwareVersionHigh=major;f.status.firmwareVersionLow=minor;await f.probe();
    const reply=await f.send();assert.equal(reply.lightAckVerified,true);assert.equal(reply.lightAckFirmware,`${major}.${minor}`);assert.equal(f.sends,1);
  }
});
test('unknown, changed, expired, or conflicting identity cannot authorize the four-byte reply',async()=>{
  for(const change of ['unknown','different','unresolved','expired','invalid-status']){
    const f=fixture(); if(change!=='unknown')await f.probe();
    if(change==='different')f.mac='02:00:00:00:00:02';if(change==='unresolved')f.mac=null;
    if(change==='expired')f.time+=3600000;if(change==='invalid-status'){delete f.status.firmwareVersionLow;await f.probe();}
    await reject(f);assert.equal(f.sends,1);
  }
});
test('light reply requires complete exact bytes; original six-byte reply still works without firmware proof',async()=>{
  const f=fixture();f.reply=long;assert.equal((await f.send()).responseHex,long);await f.probe();
  for(f.reply of ['', '00 00','00 00 0d','01 00 0d 0a','00 00 0d 0a 00','00 00 10 01 0d 0a'])await reject(f);
});
