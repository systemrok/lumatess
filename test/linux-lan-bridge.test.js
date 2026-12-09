import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {physicalAdapters} from '../app/src/lan-adapters.js';
import {createDeviceOperations} from '../app/src/rc-device.js';

// Numbered host bridge; unnumbered hardware uplink; unrelated virtual endpoints.
test('Linux host-network picker and scan require an explicitly selected, physically backed bridge', async t => {
  const root=await mkdtemp(path.join(os.tmpdir(),'lumatess-sysnet-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=p=>mkdir(path.join(root,p),{recursive:true});
  const put=(p,s)=>writeFile(path.join(root,p),s);
  for(const name of ['br0','docker0','eth0','veth1','tailscale0']) {
    await dir(name); await put(`${name}/type`,'1\n'); await put(`${name}/operstate`,'up\n');
  }
  await dir('eth0/device');
  for(const [bridge,members] of [['br0',['eth0','veth1']],['docker0',['veth1']]]) {
    await dir(`${bridge}/bridge`);
    for(const member of members) {await dir(`${bridge}/brif/${member}`);await put(`${bridge}/brif/${member}/state`,'3\n');}
  }
  const rows=[['br0','192.168.20.10'],['docker0','172.18.0.1'],['tailscale0','10.9.0.1']].map(([name,address])=>({interface:name,address}));
  let selected='',calls=[];
  const dispatch=createDeviceOperations({listIPv4Interfaces:()=>rows,scanForTittles:async args=>{calls.push(args);return {devices:[]};}},list=>physicalAdapters(list,{platform:'linux',sysClassNet:root,lanBridge:selected}));
  const list=async()=>(await dispatch('/api/interfaces')).interfaces;
  assert.deepEqual(await list(),[]);
  selected='br0'; assert.deepEqual(await list(),[{...rows[0],kind:'Ethernet (LAN bridge)'}]);
  await dispatch('/api/scan',{localIp:rows[0].address});assert.deepEqual(calls,[{localIp:rows[0].address,timeoutMs:15000}]);
  for(const name of ['docker0','tailscale0','../br0']) {selected=name;assert.deepEqual(await list(),[]);}
  // Naming a normal hardware NIC by mistake must not hide it from the existing picker.
  selected='eth0'; rows.push({interface:'eth0',address:'192.168.10.20'});
  assert.deepEqual(await list(),[{...rows.at(-1),kind:'Ethernet'}]); rows.pop();
  selected='br0';await put('br0/brif/eth0/state','2');assert.deepEqual(await list(),[]);
  await put('br0/brif/eth0/state','3');await put('eth0/operstate','down');assert.deepEqual(await list(),[]);
  await assert.rejects(dispatch('/api/scan',{localIp:rows[0].address}),/available Ethernet/);assert.equal(calls.length,1);
});
