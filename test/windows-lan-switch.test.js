import test from 'node:test';
import assert from 'node:assert/strict';
import * as adapters from '../app/src/lan-adapters.js';
import {createDeviceOperations} from '../app/src/rc-device.js';
const nics=[['vEthernet (WSL (Hyper-V firewall))','Hyper-V Virtual Ethernet Adapter #4',false,6,'172.27.160.1'],['Ethernet','Intel(R) Ethernet Controller I226-V',true,6,null],['vEthernet (LAN-Switch)','Hyper-V Virtual Ethernet Adapter #3',false,6,'10.88.0.51'],['Ethernet 3','Xbox Wireless Adapter for Windows',true,6,null],['Tailscale','Tailscale Tunnel',false,53,'100.64.0.9'],['vEthernet (Default Switch)','Hyper-V Virtual Ethernet Adapter',false,6,'172.23.0.1'],['Test tunnel','VPN TAP Ethernet',false,6,'10.9.0.1']];
const rows=nics.filter(v=>v[4]).map(([name,,,,address])=>({interface:name,address}));
const inventory=nics.map(([Name,InterfaceDescription,HardwareInterface,InterfaceType],i)=>({Name,InterfaceDescription,HardwareInterface,InterfaceType,DefaultRoute:[2,4,6].includes(i)}));
function operations(data){return createDeviceOperations({listIPv4Interfaces:()=>rows,scanForTittles:async({localIp})=>({localIp,devices:[]})},()=>adapters.windowsAdapterKinds(data));}
test('host LAN route on Hyper-V lists only the external-facing vNIC and scans its address',async()=>{
  assert.equal(typeof adapters.windowsAdapterKinds,'function','Windows classifier must account for routed Hyper-V host ports');
  const op=operations(inventory);
  assert.deepEqual((await op('/api/interfaces')).interfaces.map(v=>v.interface),['vEthernet (LAN-Switch)']);assert.equal((await op('/api/scan',{})).localIp,'10.88.0.51');
  for(const ip of ['172.27.160.1','172.23.0.1','100.64.0.9','10.9.0.1'])await assert.rejects(op('/api/scan',{localIp:ip}),/Ethernet or Wi-Fi/);
});
test('no routed Hyper-V NIC is not a reason to include isolated switches; direct Wi-Fi still works',()=>{
  const kinds=adapters.windowsAdapterKinds([...inventory.map(r=>({...r,DefaultRoute:false})),{Name:'Wi-Fi',HardwareInterface:true,InterfaceType:71}]);
  assert.deepEqual([...kinds.keys()].sort(),['Ethernet','Ethernet 3','Wi-Fi']);
});
