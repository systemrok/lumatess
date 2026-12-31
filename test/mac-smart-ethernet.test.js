// Pure inventory, pin, policy and injected read-only fixtures. No provisioning.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import * as mac from '../app/src/setup-mac.js';
import * as smart from '../app/src/setup-smart.js';
const text=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8').replaceAll('\r\n','\n');
const wired={interface:'en5',address:'192.168.9.22',netmask:'255.255.255.0'};
const nic={interface:'en5',index:12,registry:'1234501234567',mac:'02:aa:bb:cc:dd:11',bus:'usb'};
const binding=(records=[nic])=>({ethernet:()=>JSON.stringify(records),snapshot:()=> '[]',linkState:()=> 'radio-off'});
const rows=(records=[nic],all=[wired])=>mac.listMacEthernetRows({binding:binding(records),list:()=>all});
test('B5-032: accept only unambiguous physical Mac ports and exclude Wi-Fi and virtual interfaces',()=>{
 assert.equal(typeof mac.listMacEthernetRows,'function');
 for(const bus of ['pci','usb','builtin']){
  const [r]=rows([{...nic,bus}]);assert.equal(r?.interface,'en5');assert.equal(r.address,wired.address);
  assert.match(r.macPort,/^[a-f0-9]{64}$/);assert.ok(!JSON.stringify(r).includes(nic.mac));
 }
 for(const change of [{index:0},{registry:''},{mac:'ff:ff:ff:ff:ff:ff'},{bus:'virtual'},{bus:'wifi'}])assert.deepEqual(rows([{...nic,...change}]),[]);
 for(const name of ['utun0','en5:1','bridge0','vmnet3','tap1','awdl0'])assert.deepEqual(rows([{...nic,interface:name}],[{...wired,interface:name}]),[]);
 for(const list of [[wired,wired],[wired,{...wired,interface:'utun1'}],[wired,{...wired,address:'192.168.9.23'}]])assert.deepEqual(rows([nic],list),[]);
 assert.deepEqual(rows([nic,nic]),[]);assert.deepEqual(rows([nic,{...nic,interface:'en6'}]),[]);
 assert.deepEqual(mac.listMacEthernetRows({binding:{ethernet:()=>'{bad'},list:()=>[wired]}),[]);
});
test('B5-032: native inventory requires active physical Ethernet, not a name heuristic',()=>{
 const src=text('platforms/desktop/mac-wifi.m');
 for(const token of ['SCNetworkInterfaceCopyAll','kSCNetworkInterfaceTypeEthernet','IOBSDNameMatching','IORegistryEntryGetRegistryEntryID','IOEthernetInterface','IOPCIDevice','IOUSBHostDevice','IFF_RUNNING','IFF_MULTICAST','IFM_ACTIVE','SIOCGIFMEDIA','IFF_POINTOPOINT','.utf8name = "ethernet"'])assert.ok(src.includes(token),token);
 assert.doesNotMatch(src.slice(src.indexOf('static napi_value Ethernet('),src.indexOf('NAPI_MODULE_INIT')),/RequestAuthorization|BeginConsent|ReadHints/);
});
const offer=async (records=[nic],all=[wired],extra={})=>smart.smartNetworks({platform:'darwin',list:()=>rows(records,all),read:()=>[],...extra});
test('B5-032: Mac wired pin must survive rechecks; never infer Ethernet from missing station hints',async()=>{
 const [pin]=await offer();assert.ok(pin?.wired);assert.equal(pin.wiredKind,'mac-ethernet');
 const opts=(ports=[nic],all=[wired])=>({binding:binding(ports),list:()=>all});
 assert.ok(await smart.checkWiredLink(pin,undefined,opts()));
 for(const change of [{index:7},{mac:'02:01:02:03:04:05'},{registry:'777'},{bus:'pci'}]){
  assert.equal(await smart.checkWiredLink(pin,undefined,opts([{...nic,...change}])),false);
  const [fresh]=await offer([{...nic,...change}]);assert.equal(smart.sameSmartSender(pin,fresh,{ssid:'Home',bssid:'02:01:02:03:04:05'}),false);
 }
 assert.equal(await smart.checkWiredLink(pin,AbortSignal.abort(),opts()),false);
 assert.equal(await smart.checkWiredLink(pin,undefined,opts([])),false);
 for(const change of [{netmask:'255.255.0.0'},{address:'192.168.9.23'}])assert.equal(await smart.checkWiredLink(pin,undefined,opts([nic],[{...wired,...change}])),false);
 assert.deepEqual(await offer([nic],[{...wired,address:'203.0.113.1'}]),[]);
 assert.deepEqual(await offer([nic],[wired],{list:()=>[wired]}),[]);
 assert.deepEqual(await offer([nic],[wired],{readWired:null}),[]);
 const [station]=await offer([nic],[wired],{read:()=>[{interface:'en5',localIp:wired.address,band:'2.4'}]});assert.ok(!station?.wired);
 assert.deepEqual(await mac.listMacSmartRows({binding:binding(),list:()=>[wired]}),rows());
});
test('B5-032: Ethernet neighbor proof binds the physical port on both sides of route and ARP',async()=>{
 const [pin]=await offer(),ip='192.168.9.34',peer='02:aa:bc:dd:10:23';
 const ctx={interface:'en5',localIp:wired.address,ip,macPort:pin.wiredKey};
 const route=`route to: ${ip}\ndestination: ${ip}\ninterface: en5\nflags: <UP,HOST,LLINFO>`;
 const arp=`? (${ip}) at ${peer} on en5 ifscope [ethernet]`;
 const check=(patch={},r=route,a=arp,unplug=false)=>{
  const records=[nic];return mac.readMacNeighbor({...ctx,...patch},{binding:binding(records),list:()=>[wired],run:async(file)=>{
   if(file==='/sbin/route')return {stdout:r};assert.equal(file,'/usr/sbin/arp');if(unplug)records.pop();return {stdout:a};
  }});
 };
 assert.equal(await check(),peer);
 for(const change of [{macPort:undefined},{macPort:'b'.repeat(64)},{ip:'192.168.10.2'},{signal:AbortSignal.abort()}])assert.equal(await check(change),null);
 assert.equal(await check({},route.replace('en5','utun1')),null);
 assert.equal(await check({},route+'\ngateway: 192.168.9.1'),null);
 assert.equal(await check({},route,arp.replace('en5','en0')),null);
 assert.equal(await check({},route,arp,true),null);
});
test('B5-032: native pin spans Smart completion and handoff, never the renderer payload',()=>{
 const session=text('app/src/setup-session.js'),runner=text('app/src/setup-smart.js');
 assert.match(session,/macPort:macPortOf\(pinned\)/);
 assert.match(runner,/env.platform==='darwin' && options.wired[^]*options.recheckRadio\(scope\)[^]*env.directRoute\(/);
 assert.match(runner,/env.completeSmart\(\{[^]*macPort:options.macPort/);
 assert.match(text('app/src/setup-smart-completion.js'),/macPort:candidate.macPort/);
 assert.match(text('app/src/setup-handoff.js'),/macPort:link.macPort/);
 assert.doesNotMatch(session.slice(session.indexOf("if(action==='smart-networks')"),session.indexOf("if(action==='ap-entry')")),/macPort|wiredKey|registry/);
});
test('B5-032: only authorized, powered CoreWLAN can suggest names and exact 2.4 GHz radios on Ethernet',async()=>{
 const [pin]=await offer(),sender={...pin,manualOnly:false},signal=new AbortController().signal;
 const target=' Café ',key=Buffer.from(target).toString('base64'),hit={bssid:'02:11:22:33:44:55',dbm:-32};
 let state='allowed',power='disconnected',calls=[],change=false;
 const os={authorization:()=>state,linkState:()=>power,ethernetHints:async filter=>{
  calls.push(filter);if(change)state='denied';return JSON.stringify(filter?{matches:[hit]}:{names:[key]});
 }};
 const native=(s,name)=>mac.macEthernetHints(name,os);
 const names=()=>smart.networkNames([sender],{choice:pin.choice,mode:'names'},signal,{platform:'darwin',native:()=>mac.macEthernetHints(null,os)});
 const radios=()=>smart.radioReport([sender],{choice:pin.choice,ssid:target,refresh:true},signal,{platform:'darwin',native});
 assert.deepEqual((await names()).names,[target]);assert.deepEqual((await radios()).radios,[hit]);assert.deepEqual(calls,['',key]);
 for(const unavailable of ['disabled','denied','restricted','undecided']){state=unavailable;assert.deepEqual((await names()).names,[]);}
 state='allowed';power='radio-off';assert.deepEqual((await radios()).radios,[]);assert.equal(calls.length,2);
 power='connected';change=true;assert.deepEqual((await radios()).radios,[]);assert.equal(calls.length,3);
 const source=text('platforms/desktop/mac-wifi.m');assert.match(source,/\.utf8name = "ethernetHints"/);
 assert.match(source,/task->wired[^]*scanForNetworksWithSSID:ssid[^]*kCWChannelBand2GHz[^]*isEqualToData:ssid/);
});
test('B5-032: macOS Ethernet receiver readiness is limited to a current, previously offered port',async()=>{
 const [pin]=await offer();let binds=0;
 const env={platform:'darwin',list:()=>rows(),socket:()=>({on(){},bind(opt,ready){
  assert.deepEqual(opt,{port:18266,address:wired.address,exclusive:true});binds++;ready();
 },close(done){done();}}),later:()=>1,clear:()=>{}};
 for(const candidate of [undefined,{...pin,wired:false},{...pin,wiredKey:'a'.repeat(64)},{...pin,choice:'0'.repeat(64)}]){
  assert.deepEqual(await smart.prepareSmartReceiver(pin.choice,undefined,env,()=>{},candidate),{ready:false});
 }
 assert.equal(binds,0);assert.deepEqual(await smart.prepareSmartReceiver(pin.choice,undefined,env,()=>{},pin),{ready:true});assert.equal(binds,1);
 const api=text('app/src/server.js'),session=text('app/src/setup-session.js');
 assert.match(api,/action==='smart-prepare' && !smartReceiverCheck && !macWindow/);
 assert.match(session,/options.macWiredReceiver[^]*offered.filter[^]*prepareSmartReceiver\(b.choice,signal,undefined,trace,/);
});
test('B5-032: wired eligibility precedes Location, with scan-free manual entry and receiver verification',()=>{
 const ui=text('app/public/setup-wizard.js');
 const src=ui.match(/^function hasMacEthernet\([^]*?^\}/m)?.[0];assert.ok(src);
 const eligible=runInNewContext(`(${src})`);
 for(const bad of [undefined,{},[null],[{wired:true,blocked:true}],[{wired:'yes'}],[{}]])assert.equal(eligible(bad),false);
 assert.equal(eligible([{wired:true}]),true);
 const entry=ui.slice(ui.indexOf('async function checkSmart('),ui.indexOf('function namePicker('));
 assert.match(entry,/api\('setup\/smart-networks'[^]*hasMacEthernet\(data\?\.networks\)[^]*await macPermission\(\)/);
 assert.match(entry,/smartReceiverCheck \|\| macWired[^]*setup\/smart-prepare[^]*!ready[^]*macWired && sender.manualOnly[^]*mode:'names'/);
 assert.match(ui,/macWifiAutofill && !sender.wired && report\?\.status==='unavailable'/);
 assert.match(ui,/macHost && sender.wired[^]*trusted network/);
 assert.match(text('app/src/setup-session.js'),/manualOnly===true\?\{manualOnly:true\}/);
});
test('B5-032: refuse competing subnets before credentials, not just on post-Finish handoff',()=>{
 const other={interface:'en0',address:'192.168.9.90',netmask:'255.255.255.0'};
 for(const adjacent of [other,{...other,interface:'utun3',netmask:'255.255.255.255'},
   {...other,address:'192.168.0.1',netmask:'255.255.0.0'}])assert.deepEqual(rows([nic],[wired,adjacent]),[]);
 assert.equal(rows([nic],[wired,{...other,address:'192.168.17.1'}]).length,1);
});
