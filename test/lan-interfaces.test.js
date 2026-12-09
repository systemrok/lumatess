import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceOperations } from '../app/src/rc-device.js';
const rows=['tailscale0','docker0','wlp2s0','enp5s0','tun0','Ethernet 4'].map((name,i)=>({interface:name,address:`10.0.0.${i+1}`}));
const types=new Map([['enp5s0','Ethernet'],['wlp2s0','Wi-Fi']]);
function fixture(physical=types) {
  const calls=[];
  return {calls,run:createDeviceOperations({listIPv4Interfaces:()=>rows,scanForTittles:async v=>{calls.push(v);return {devices:[]};}},async()=>physical)};
}
test('list and scan use the same physical adapters, Ethernet first',async()=>{
  const {run,calls}=fixture();
  assert.deepEqual((await run('/api/interfaces')).interfaces.map(i=>[i.interface,i.kind]),[...types]);
  await run('/api/scan',{}); await run('/api/scan',{localIp:'10.0.0.3'});
  assert.deepEqual(calls.map(c=>c.localIp),['10.0.0.4','10.0.0.3']);
  await assert.rejects(run('/api/scan',{localIp:'10.0.0.1'}),/Ethernet or Wi-Fi/);
});
test('Wi-Fi alone is the default; no physical adapter means no scan',async()=>{
  const wireless=fixture(new Map([['wlp2s0','Wi-Fi']]));await wireless.run('/api/scan',{});
  assert.equal(wireless.calls[0].localIp,'10.0.0.3');
  const empty=fixture(new Map());assert.deepEqual((await empty.run('/api/interfaces')).interfaces,[]);
  await assert.rejects(empty.run('/api/scan',{}),/Ethernet or Wi-Fi/);assert.equal(empty.calls.length,0);
});
