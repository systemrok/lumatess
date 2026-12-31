// Pure policies and source wiring only. Never create a session or run the wizard.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as policy from '../app/src/setup-session.js';
import * as home from '../app/src/setup-home-find.js';
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8').replaceAll('\r\n','\n');
test('B5-035: report Mac Ethernet without claiming a Windows Private profile',()=>{
 const finder=read('app/src/setup-home-find.js');
 const wired=finder.slice(finder.indexOf('function macWiredHome('),finder.indexOf('async function wiredHome('));
 assert.ok(wired.includes("trace('home-mac-ethernet',{interface:link.interface,localIp:link.localIp})"));
 assert.ok(read('app/src/network-log.js').includes("'home-mac-ethernet':'Mac Ethernet candidate; checking reported address'"));
});
const options={host:'mac',macWiredReceiver:true};
const job={method:'ap',attempted:true,interfaceId:'en0'};
const report={ip:'10.8.4.23',mac:'60:01:94:ab:cd:ef',name:'Desk',completion:'confirmed',finishAttempted:true};

test('B5-035: only native Mac AP with a complete report and Finish ACK can check Ethernet',()=>{
 const eligible=policy.canCheckAPEthernet;
 assert.equal(typeof eligible,'function');
 assert.equal(eligible(options,job,report),true);
 for(const change of [{host:'web'},{macWiredReceiver:false},{macWiredReceiver:1},{smartOnly:true}])
  assert.equal(eligible({...options,...change},job,report),false);
 for(const change of [{method:'smart'},{attempted:false},{interfaceId:''},{interfaceId:'utun1'},{ambiguous:true},{recovery:true}])
  assert.equal(eligible(options,{...job,...change},report),false);
 for(const change of [{ip:null},{ip:'192.168.1.1'},{mac:null},{mac:'ff:ff:ff:ff:ff:ff'},{name:null},{name:'  '},
   {name:'x'.repeat(21)},{completion:'unconfirmed'},{completion:'not-sent'},{finishAttempted:false},
   {ambiguous:true},{incompleteReport:true},{ip:null,mac:null,name:null}])
  assert.equal(eligible(options,{...job,purpleConfirmed:true},{...report,...change}),false);
 assert.equal(eligible({winAPPrepare:true},{...job,interfaceId:'12345678-1234-1234-1234-123456789abc'},report),true);
});

const row={interface:'en5',address:'10.8.4.20',netmask:'255.255.255.0',mac:'02:cd:ef:ab:12:34'};
const port={...row,macPort:'a'.repeat(64)};
const ap={interface:'en0',address:'192.168.1.2',netmask:row.netmask};
const choose=(rows=[row,ap],ports=[port],ip=report.ip,mac=report.mac,id='en0')=>
 home.selectMacAPLink(rows,ports,id,ip,mac);

test('B5-035: select one attested port for the reported subnet, never a name or alternate route',()=>{
 assert.equal(typeof home.selectMacAPLink,'function');
 const {link,sender}=choose();
 assert.equal(link.interface,row.interface);assert.equal(link.localIp,row.address);
 assert.equal(sender.wiredKind,'mac-ethernet');assert.equal(sender.wiredKey,port.macPort);
 const other={...port,interface:'en6',address:'10.8.5.20',macPort:'b'.repeat(64)};
 assert.equal(choose([row,other],[other,port]).sender.choice,sender.choice);
 for(const ports of [[],[row],[port,port],[other],[{...port,macPort:'bad'}],[{...port,netmask:'255.255.0.0'}]])
  assert.equal(choose([row],ports),null);
 for(const rows of [[],[row,row],[{...row,internal:true}],[{...row,address:'10.8.4.21'}],
    [row,{...row,interface:'utun0',address:'10.8.4.21'}],[row,{...row,interface:'en6',address:report.ip}]])
  assert.equal(choose(rows),null);
 for(const ip of ['10.8.4.0','10.8.4.255',row.address,'10.8.5.23','192.168.1.1',null])
  assert.equal(choose([row],[port],ip),null);
 assert.equal(choose([row],[port],report.ip,row.mac),null);
 assert.equal(choose([row],[port],report.ip,report.mac,row.interface),null);
});

test('B5-035: a pin cannot move with an address, mask or replacement physical port',()=>{
 const original=choose();
 assert.equal(typeof home.sameMacAPLink,'function');
 assert.equal(home.sameMacAPLink(original,choose()),true);
 for(const change of [{address:'10.8.4.21'},{interface:'en6'},{netmask:'255.255.0.0'},{macPort:'b'.repeat(64)}]){
  const next=choose([{...row,...change}],[{...port,...change}]);
  assert.ok(next);assert.equal(home.sameMacAPLink(original,next),false);
 }
 assert.equal(home.sameMacAPLink(original,null),false);
});

test('B5-035: native direct check, scoped neighbor and pinned handoff stay on the same port',()=>{
 const finder=read('app/src/setup-home-find.js'),session=read('app/src/setup-session.js');
 const wired=finder.slice(finder.indexOf('function macWiredHome('),finder.indexOf('async function wiredHome('));
 assert.match(wired,/listMacEthernetRows\([^]*selectMacAPLink\([^]*sameMacAPLink\([^]*checkWiredLink\(/);
 assert.doesNotMatch(wired,/readWindows|discover\(|readMacWifi|smartNetworks/);
 const work=finder.slice(finder.indexOf('async function work(){'),finder.indexOf('const checked=new Map()'));
 assert.match(work,/env\.platform==='darwin' && allowHomeRebind===true && reportOnly===true[^]*allowWired===true && expected && homeAddress\(ip\) && hotspot===undefined[^]*macWiredHome\([^]*linkCommitted=Boolean\(wired\)/);
 assert.match(work,/wired\?\.link \?\? await snapshot/);
 assert.match(work,/readDirectRoute\)\([^]*wired\.associated\(ctx.signal\)[^]*readMacNeighbor\([^]*macPort/);
 assert.match(finder,/pinHandoffLink\(link,address,associated,wired\?\.currentRows \?\? env.list\)[^]*pinned.current\(\)[^]*onVerifiedLink\([^]*macPort:wired.macPort/);
 assert.match(session,/job.allowWired=canCheckAPEthernet\(options,job,result\)/);
 assert.match(session,/job.allowWideDiscover=options.winAPPrepare===true && canDiscoverWideAP/);
 assert.match(session,/!claim.link.current\(\)[^]*acceptsSetupSave/);
 assert.match(session,/return publish\(receiptDevice\(expected,r.devices\[0\]\),link\)/);
 assert.match(read('app/src/setup-handoff.js'),/macPort:link.macPort[^]*readDirectRoute\(context\)[^]*link.associated\(signal\)[^]*neighbor\(context\)[^]*checkLink\(true\);live\(\)[^]*send\(createLightPacket/);
 assert.doesNotMatch(session,/\bb\.(allowWired|macPort|checkEthernet)/);
});

test('B5-035: only trusted Continue checks Mac Ethernet; fallback and Retry keep the Wi-Fi deadline',()=>{
 const ui=read('app/public/setup-wizard.js');
 const watch=ui.slice(ui.indexOf('function watch()'),ui.indexOf('const recovering='));
 const step=ui.slice(ui.indexOf('async function returnHome('),ui.indexOf('function result()'));
 assert.match(watch,/macWifiAutofill && job.state==='ap-completed' && validIp\(job.ip\)[^]*Ethernet[^]*button\(actions,'Continue'/);
 assert.match(step,/!failed\?\.isTrusted[^]*setup\/ap-return[^]*current\(target,token\)[^]*target.returnUntil=started[^]*macWifiAutofill && target.state==='ap-completed' && validIp\(target.ip\)[^]*data.checkEthernet===true[^]*if\(target.checkEthernet\)return claim\(\)/);
 assert.match(step,/job.checkEthernet && \(macHost \|\| !job.ip\)[^]*job.checkEthernet=false;[^]*failed=false;[^]*Reconnect to your home Wi-Fi/);
 assert.match(step,/data\?\.networkReady===false\)return returnHome\(true\)/);
 assert.equal(step.split('setup/ap-return').length,2);
 assert.doesNotMatch(step,/setup\/(?:start|ap-purple|ap-rejoin)/);
 assert.match(read('app/src/setup-session.js'),/j.operation.waitForHome\(performance.now\(\)\)[^]*options.macWiredReceiver===true\)j.allowWired=false;[^]*j.consumed=false/);
});

test('B5-035: Mac instructions distinguish Ethernet verification from the Wi-Fi return prompt',()=>{
 const guide=read('docs/Lumatess-AP-Setup.md').split('## 5. ')[1];
 assert.match(guide,/\*\*macOS only:\*\* [^\n]*Ethernet/);
 for(const source of [guide,read('platforms/desktop/MAC.md').split('**4. Return to your home Wi-Fi.**')[1]]){
  assert.match(source,/Mac[^\n]*Ethernet[^\n]*complete address report[^\n]*acknowledged \*\*Finish\*\*[^\n]*\*\*Continue\*\*[^]*If prompted, choose \*\*Open Wi-Fi settings\*\*/);
  if(source===guide)assert.match(source,/Reconnect to your home Wi-Fi on \*\*2\.4, 5 or 6 GHz\*\*[^]*Settings → Discover/);
  else assert.match(source,/Retry does not restart the timer/);
 }
});

test('B5-035: invalid physical proof, ambiguous ownership and contradictory receipts fail closed',()=>{
 const original=choose();
 for(const name of ['utun1','bridge1','en3:1']){
  assert.equal(choose([{...row,interface:name}],[{...port,interface:name}]),null);
 }
 for(const change of [{wired:false},{wiredKey:null},{wiredKind:'other'}]){
  const bad={...original,sender:{...original.sender,...change}};
  assert.equal(home.sameMacAPLink(bad,bad),false);
 }
 const device={...report,firmware:'2.10'};
 assert.equal(policy.receiptDevice(report,device).ipAddress,report.ip);
 for(const change of [{ip:row.address},{mac:row.mac},{name:'Other'},{firmware:'2.11'}])
  assert.equal(policy.receiptDevice(report,{...device,...change}),null);
 const finder=read('app/src/setup-home-find.js');
 assert.match(finder,/const guardedList=[^]*wired\?\.currentRows[^]*same\(link,linkFor\(rows,link\)\)[^]*createAPCompletion\(\{list:guardedList/);
 assert.match(finder,/ctx.mac!==expected[^]*mac:expected[^]*readDirectRoute\)\(route\)/);
 const mac=read('app/src/setup-mac.js');
 assert.match(mac,/function readMacNeighbor\([^]*macPort!==undefined\?wired\(\)[^]*'\/sbin\/route',\['-n','get',ip\][^]*directRoute\(route.stdout,ip,name\)[^]*'\/usr\/sbin\/arp',\['-n','-i',name,ip\][^]*macPort===undefined \|\| wired\(\)/);
});
