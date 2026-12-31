import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHomeFinder,pinHandoffLink} from '../app/src/setup-home-find.js';
import * as session from '../app/src/setup-session.js';
import {createSetupNetworkLog} from '../app/src/network-log.js';
import {checkWiredLink,windowsWiredSenders} from '../app/src/setup-smart.js';

// Inert adapter snapshots only. No setup session, wizard, shell or network.
const id='12345678-1111-2222-3333-123456789abc';
const ip='10.23.45.27',mac='02:11:22:33:44:12',name='Test Tittle';
const row={interface:'vEthernet (Test LAN)',address:'10.23.45.5',netmask:'255.255.255.0',internal:false};
const nic={Name:row.interface,Address:row.address,Prefix:24,InterfaceType:6,HardwareInterface:false,
  InterfaceDescription:'Hyper-V Virtual Ethernet Adapter #2',Index:3,Private:true,DefaultRoute:true,
  Guid:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',Mac:'02-11-22-44-55-66',Gateway:'10.23.45.1'};
const physical={...nic,Name:'Ethernet',HardwareInterface:true,InterfaceDescription:'PCI Ethernet',DefaultRoute:false,Gateway:''};
const request={ssid:'Home',ip,mac,interfaceId:id,allowHomeRebind:true,reportOnly:true,allowWired:true};
function fixture({adapter=nic,rows=[{...row,interface:adapter.Name}],inventory=[adapter],recheck,wireless=[],extra={}}={}){
  const routes=[],trace=[],queries=[],forbidden=[];
  const deny=()=>{forbidden.push('unexpected I/O');throw Error('unexpected I/O');};
  const run=async(_,args)=>{
    const command=args.at(-1),reply=value=>({stdout:JSON.stringify(value)});
    if(command.includes('Get-NetIPAddress')){queries.push('ethernet');return reply(inventory);}
    if(command.includes('GetAllNetworkInterfaces')){queries.push('recheck');return reply(recheck?.()??[{...adapter,Netmask:row.netmask}]);}
    if(command.includes('LumatessWlan')){queries.push('wlan');return reply({active:wireless.length,rows:wireless});}
    if(command.includes('Get-NetAdapter'))return reply(wireless.map(w=>({InterfaceType:71,Name:w.interface,HardwareInterface:true,InterfaceGuid:id})));
    return deny();
  };
  const find=createHomeFinder({platform:'win32',root:'C:/Windows',run,list:()=>rows,
    direct:async ctx=>{routes.push([ctx.interface,ctx.localIp,ctx.ip]);return false;},
    makeSocket:deny,makeUdp:deny,makeServer:deny,neighbor:deny,...extra});
  return {routes,trace,forbidden,queries,check:(changes={})=>find({...request,trace:t=>trace.push(t),onVerifiedLink:deny,...changes})};
}
const missingRoot=process.env.SystemRoot===undefined;
test.before(()=>{if(missingRoot)process.env.SystemRoot='C:/Windows';});
test.after(()=>{if(missingRoot)delete process.env.SystemRoot;});
for(const adapter of [nic,physical])test(`AP return checks the effective direct route over ${adapter.Name} before any socket`,async()=>{
  const f=fixture({adapter});const result=await f.check();
  assert.deepEqual(f.routes,[[adapter.Name,row.address,ip]]);
  assert.deepEqual(result,{networkReady:true,devices:[]});
  assert.ok(f.trace.includes('home-ethernet'));assert.ok(f.queries.includes('recheck'));
  assert.ok(!f.queries.includes('wlan'));assert.deepEqual(f.forbidden,[]);
});

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const job={method:'ap',interfaceId:id,attempted:true};
const report={completion:'confirmed',finishAttempted:true,ip,mac,name};
test('only an unambiguous complete native AP report with Finish ACK can open wired verification',()=>{
  assert.equal(session.canUseAPEthernet?.(job,report),true);
  for(const changed of [{attempted:false},{method:'smart'},{interfaceId:''},{ambiguous:true}])
    assert.equal(session.canUseAPEthernet({...job,...changed},report),false);
  for(const changed of [{ip:null},{mac:null},{mac:'ff:ff:ff:ff:ff:ff'},{name:''},{name:'bad\nname'},
    {ip:'192.168.1.1'},{incompleteReport:true},{ambiguous:true},{finishAttempted:false},
    {completion:'unconfirmed',recoveryEligible:true},{completion:'not-sent'}])
    assert.equal(session.canUseAPEthernet(job,{...report,...changed}),false);
});
test('B5-024 wired: Continue permits one native no-report lookup, never Retry or a missing ACK',()=>{
  const proof={...job,hotspot:'62:01:94:aa:bb:cc',purpleConfirmed:true};
  const result={ip:null,finishAttempted:true,completion:'confirmed'};
  const allowWideDiscover=session.canDiscoverWideAP(proof,result);
  const attempt={...proof,state:'ap-completed',allowWideDiscover,noReport:true};
  assert.equal(typeof session.takeWiredDiscovery,'function');
  assert.equal(session.takeWiredDiscovery(attempt),false); // before Continue
  attempt.wiredPending=true;
  assert.equal(session.takeWiredDiscovery(attempt),true);
  assert.equal(session.takeWiredDiscovery(attempt),false); // manual Wi-Fi return
  for(const change of [{recovery:true},{state:'ap-recovery-offered'},{allowWideDiscover:false},
    {allowWired:true},{noReport:false},{purpleConfirmed:false},{method:'smart'},{ip},{reportMac:mac}]){
    assert.equal(session.takeWiredDiscovery({...attempt,wiredPending:true,...change}),false);
  }
  const source=read('app/src/setup-session.js');
  const claim=source.slice(source.indexOf("if(action==='claim-device'"),source.indexOf("if(action==='cancel')"));
  assert.match(claim,/if\(action==='ap-return'\)[^]*j\.wiredPending=!recovery && j\.allowWideDiscover===true[^]*checkEthernet:j\.allowWired===true \|\| j\.wiredPending/);
  assert.match(claim,/j\.operation\.protect\([^]*findHomeDevices\([^]*wiredDiscovery:takeWiredDiscovery\(j\)/);
  assert.doesNotMatch(claim,/b\.(?:wiredDiscovery|wiredPending)/);
});
test('B5-024 wired: disclose Private Ethernet Discover before Continue and retain the original Wi-Fi prompt',()=>{
  const ui=read('app/public/setup-wizard.js');
  const watch=ui.slice(ui.indexOf('function watch()'),ui.indexOf('const recovering='));
  assert.match(watch,/winAPPrepare && job.state==='ap-completed' && !job.ip[^]*Discover[^]*Private Ethernet[^]*button\(actions,'Continue'/);
  const step=ui.slice(ui.indexOf('async function returnHome('),ui.indexOf('async function claim()'));
  assert.match(step,/if\(failed===true && job.checkEthernet && \(macHost \|\| !job.ip\)\)[^]*job.checkEthernet=false;[^]*failed=false;[^]*Reconnect to your home Wi-Fi/);
  const log=createSetupNetworkLog('win32',()=>({})),note=log.beginSetup('ap');
  for(const key of ['home-ethernet-discovery','home-ethernet-unavailable'])note(key,{interface:row.interface,localIp:row.address,ssid:'secret',...nic});
  const text=JSON.stringify(log.snapshot().events);
  assert.match(text,/Private Ethernet.*Discover/);assert.match(text,/No unique Private Ethernet/);
  for(const value of ['secret',nic.Guid,nic.Mac])assert.ok(!text.includes(value));
});
test('Windows check is native-only and reuses the exact receipt and one-use completion path',()=>{
  const source=read('app/src/setup-session.js');
  assert.ok(source.includes('job.allowWired=canCheckAPEthernet(options,job,result)'));
  assert.ok(session.canCheckAPEthernet({winAPPrepare:true},job,report));
  assert.equal(session.canCheckAPEthernet({},job,report),false);
  assert.ok(source.includes('checkEthernet:j.allowWired===true'));
  assert.ok(source.includes('allowWired:j.allowWired===true'));
  assert.ok(source.includes('return publish(receiptDevice(expected,r.devices[0]),link)'));
  assert.doesNotMatch(source,/\bb\.(allowWired|checkEthernet)/);
  const device={ip,name,mac,firmware:'2.10'};
  assert.ok(session.receiptDevice(report,device));
  for(const change of [{ip:'10.23.45.12'},{mac:'02:11:22:33:44:99'},{name:'Other'},{firmware:'2.11'}])
    assert.equal(session.receiptDevice(report,{...device,...change}),null);
});
test('wired diagnostics identify the candidate without recording private adapter proof',()=>{
  const log=createSetupNetworkLog('win32',()=>({})), note=log.beginSetup('ap');
  note('home-ethernet',{interface:row.interface,localIp:row.address,...nic,wiredKey:'not-for-the-log',ssid:'not-for-the-log'});
  const text=JSON.stringify(log.snapshot().events);
  assert.match(text,/Private Ethernet/);assert.ok(text.includes(row.interface));
  for(const value of [nic.Guid,nic.Mac,'not-for-the-log'])assert.ok(!text.includes(value));
});

test('Windows checks once on Continue and keeps manual return, original deadline and fallback',()=>{
  const ui=read('app/public/setup-wizard.js');
  const step=ui.slice(ui.indexOf('async function returnHome('),ui.indexOf('function result()'));
  assert.match(step,/!failed\?\.isTrusted[\s\S]+setup\/ap-return[\s\S]+current\(target,token\)[\s\S]+target\.returnUntil=started[\s\S]+\(winAPPrepare \|\| macReport\) && data\.checkEthernet===true[\s\S]+return claim\(\)/);
  assert.ok(step.includes("screen('Return to your home network',5)"));
  assert.ok(step.includes("screen('Return to your home Wi-Fi',5)"));
  assert.ok(step.includes('Private Ethernet') && step.includes('Discover in Settings'));
  assert.equal(step.split('setup/ap-return').length,2);
  assert.equal(step.split('setup/claim-device').length,2);
  assert.match(step,/data\?\.networkReady===false\)return returnHome\(true\)/);
  assert.doesNotMatch(step,/setup\/start|setup\/ap-purple|setup\/ap-rejoin/);
});

test('ineligible paths cannot opt into the wired lookup or create transports',async()=>{
  for(const change of [{allowWired:false},{allowWired:1},{allowHomeRebind:false},{reportOnly:false},
    {interfaceId:undefined},{mac:undefined},{ip:null},{hotspot:mac},{signal:AbortSignal.abort()}]){
    const f=fixture();await f.check(change);
    assert.ok(!f.queries.includes('ethernet'));assert.deepEqual(f.routes,[]);assert.deepEqual(f.forbidden,[]);
  }
  const darwin=fixture({extra:{platform:'darwin',binding:{snapshot:()=>'[]'}}});
  await darwin.check({interfaceId:'en0'});assert.deepEqual(darwin.queries,[]);assert.deepEqual(darwin.forbidden,[]);
});
test('Windows rejects public, ambiguous, VPN, internal switch and off-subnet Ethernet',async()=>{
  const opts=[{inventory:[]},{inventory:[nic,nic]},{inventory:[nic,{...nic,Name:'Duplicate'}]},
    {rows:[row,{...row,address:'10.23.45.6',interface:'VPN'}]}, {rows:[{...row,internal:true}]},
    {rows:[row,{...row,interface:'Other'}]}, {rows:[{...row,netmask:'255.255.0.0'}]}];
  for(const change of [{Private:false},{Private:'true'},{Guid:id},{Gateway:ip},{InterfaceType:71},
    {DefaultRoute:false},{InterfaceDescription:'VPN TAP'},{Name:'vEthernet (Default Switch)'},
    {Name:'vEthernet (WSL)'},{Prefix:25},{Index:0},{Mac:''}])opts.push({adapter:{...nic,...change}});
  for(const opt of opts){
    const f=fixture(opt);assert.equal((await f.check()).networkReady,false,JSON.stringify(opt));
    assert.deepEqual(f.routes,[]);assert.deepEqual(f.forbidden,[]);
  }
  for(const address of ['10.23.46.1',row.address,'10.23.45.0','10.23.45.255','192.168.1.1']){
    const f=fixture();await f.check({ip:address});assert.deepEqual(f.routes,[]);assert.deepEqual(f.forbidden,[]);
  }
});
test('the exact home WLAN is still used when no eligible wired link exists',async()=>{
  const wifi={...row,interface:'Wi-Fi'},radio={interface:wifi.interface,localIp:row.address,bssid:mac,ssid64:Buffer.from('Home').toString('base64')};
  for(const ssid of ['Home','Other']){
    const f=fixture({rows:[wifi],inventory:[],wireless:[radio]});
    assert.equal((await f.check({ssid})).networkReady,ssid==='Home');
    assert.deepEqual(f.routes,ssid==='Home'?[[wifi.interface,row.address,ip]]:[]);assert.deepEqual(f.forbidden,[]);
  }
});
test('an eligible route never overrules changed Windows adapter proof',async()=>{
  for(const change of [{Private:false},{Guid:id},{Index:12},{Gateway:'10.23.45.3'},
    {Mac:'02-00-11-22-33-44'},{Netmask:'255.255.0.0'},{Address:'10.23.45.6'}]){
    const f=fixture({recheck:()=>[{...nic,Netmask:row.netmask,...change}],extra:{direct:async()=>true}});
    assert.deepEqual(await f.check(),{networkReady:true,devices:[]});
    assert.ok(f.queries.includes('recheck'));assert.ok(!f.queries.includes('wlan'));assert.deepEqual(f.forbidden,[]);
  }
});

for(const adapter of [physical,nic])test(`private ${adapter.Name} pin stays live only on the original link`,async()=>{
  let rows=[{...row,interface:adapter.Name}],proof={...adapter,Netmask:row.netmask};
  const list=()=>rows,run=async()=>({stdout:JSON.stringify([proof])});
  const [sender]=windowsWiredSenders(rows,[adapter]);
  const associated=signal=>checkWiredLink(sender,signal,{run,list});
  const pin=pinHandoffLink(sender,ip,associated,list);
  assert.ok(pin?.current());assert.ok(Object.isFrozen(pin));
  assert.equal(await pin.associated(new AbortController().signal),true);
  assert.equal(await pin.associated(AbortSignal.abort()),false);
  assert.ok(!JSON.stringify(pin).includes(sender.wiredKey));
  proof={...proof,Guid:id};assert.equal(await pin.associated(new AbortController().signal),false);
  rows.push({...row,interface:'Other',address:'10.23.45.88'});assert.equal(pin.current(),false);
  rows=[{...row,interface:adapter.Name,address:'10.23.45.6'}];assert.equal(pin.current(),false);
});

test('rejected Private profile is visible without implying Wi-Fi permission failure',async()=>{
  const f=fixture({adapter:{...nic,Private:false}});
  await f.check();
  assert.ok(f.trace.includes('wired-profile'));
  assert.ok(!f.trace.includes('home-ethernet'));assert.deepEqual(f.forbidden,[]);
});
