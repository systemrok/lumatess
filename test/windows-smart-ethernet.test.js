import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as smart from '../app/src/setup-smart.js';
import {createSetupNetworkLog} from '../app/src/network-log.js';
const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
// Fixed adapter snapshots only. No setup session, wizard, discovery or transport.
const lan={interface:'vEthernet (LAN-Switch)',address:'10.77.0.51',netmask:'255.255.255.0'};
const ethernet={...lan,interface:'Ethernet'};
const nic={Name:lan.interface,HardwareInterface:false,InterfaceType:6,InterfaceDescription:'Hyper-V Virtual Ethernet Adapter #3',
  DefaultRoute:true,Private:true,Guid:'00000000-0000-0000-0000-000000000001',Index:7,Mac:'02-11-22-33-44-55',
  Address:lan.address,Prefix:24,Gateway:'10.77.0.1'};
const target={ssid:'Home',bssid:'02:ab:22:33:44:55'};
const wifi={interface:'Wi-Fi',address:'192.168.3.5',netmask:lan.netmask};
const associated={frequencyMHz:2412,interface:wifi.interface,localIp:wifi.address,ssid64:Buffer.from('Home').toString('base64'),bssid:target.bssid};
const observe=(rows=[lan],adapters=[nic],records=[],opts={})=>smart.smartNetworks({platform:'win32',list:()=>rows,
 read:async()=>records,readWired:async()=>adapters,...opts});
test('Windows offers verified routed Hyper-V Ethernet with manual fields and a pinned wired identity',async()=>{
 const log=createSetupNetworkLog('win32',()=>({}));
 const [option]=await observe([lan],[nic],[],{trace:log.beginSetup('smart')});
 assert.equal(option?.interface,lan.interface);assert.equal(option.wired,true);
 assert.equal(option.localIp,lan.address);assert.equal(option.ssid,'');assert.equal(option.bssid,'');
 assert.match(option.wiredKey,/^[0-9a-f]{64}$/);assert.equal(option.blocked,undefined);
 const text=JSON.stringify(log.snapshot().events);assert.match(text,/Ethernet/);assert.match(text,/manual/i);
 for(const value of [nic.Guid,nic.Mac,option.wiredKey,'No usable Wi-Fi sender','access denied'])assert.ok(!text.includes(value),value);
 const [direct]=await observe([ethernet],[{...nic,Name:'Ethernet',HardwareInterface:true,InterfaceDescription:'PCI Ethernet',DefaultRoute:false,Gateway:''}]);
 assert.equal(direct?.wired,true);
});
test('no inference from names, private IPs, VPN/TAP, internal switches, or incomplete OS inventory',async()=>{
 for(const change of [{Private:false},{Private:'true'},{DefaultRoute:false},{InterfaceType:71},{Index:0},
   {Guid:''},{Mac:''},{Gateway:'not-an-ip'},{Prefix:28},{Name:'other'},{Address:'10.77.0.52'},
   {InterfaceDescription:'VPN TAP Ethernet'},{HardwareInterface:null}])assert.deepEqual(await observe([lan],[{...nic,...change}]),[],JSON.stringify(change));
 for(const name of ['vEthernet (WSL (Hyper-V firewall))','vEthernet (Default Switch)','vEthernet (WSL)']){
  assert.deepEqual(await observe([{...lan,interface:name}],[{...nic,Name:name}]),[]);
 }
 for(const rows of [[lan,lan],[lan,{...lan,address:'10.77.0.7'}],[{...lan,address:'100.64.0.11'}]])assert.deepEqual(await observe(rows),[]);
 assert.deepEqual(await observe([lan],[nic,nic]),[]);
 assert.deepEqual(await observe([lan],[],[]),[]);
 assert.deepEqual(await observe([lan],[nic],[],{platform:'darwin'}),[]);
 assert.deepEqual(await observe([lan],[nic],[],{platform:'linux'}),[]);
});
test('Wi-Fi stays automatic; Ethernet is independent of denied WLAN access and cannot override a radio',async()=>{
 const fail=()=>{throw Error('Not permitted');};
 const [wired]=await observe([lan],[nic],[],{read:fail});assert.equal(wired?.wired,true);
 const choices=await observe([lan,wifi],[nic],[associated]);assert.equal(choices.length,2);
 assert.equal(choices[0].ssid,'Home');assert.equal(choices[0].bssid,target.bssid);assert.equal(choices[1].ssid,'');
 const [only]=await observe([wifi],[],[associated],{readWired:fail});assert.equal(only.ssid,'Home');
 assert.deepEqual(await observe([lan],[nic],[{...associated,localIp:lan.address}]),[]);
 assert.deepEqual(await observe([lan],[nic],[{...associated,interface:lan.interface}]),[]);
});

test('manual Wi-Fi fields can fill only a fresh match for the same verified Ethernet sender',async()=>{
 const [wire]=await observe();assert.ok(wire);const [station]=await observe([wifi],[],[associated]);
 assert.equal(smart.sameRadio(wire,wire,target),false,'wired evidence is not a radio observation');
 assert.equal(typeof smart.sameSmartSender,'function');assert.ok(smart.sameSmartSender(wire,wire,target));
 assert.ok(smart.sameSmartSender(station,station,target));
 for(const change of [{Guid:nic.Guid.replace(/1$/,'2')},{Index:8},{Mac:'02-11-22-33-44-66'},
   {Gateway:'10.77.0.2'},{HardwareInterface:true},{Private:false},{DefaultRoute:false}]){
  const [different]=await observe([lan],[{...nic,...change}]);
  assert.ok(!smart.sameSmartSender(wire,different,target));
 }
 for(const patch of [{wired:false},{wiredKey:null},{choice:'changed'},{ssid:'unexpected'},
    {bssid:target.bssid},{blocked:true},{interface:'elsewhere'},{localIp:'10.77.0.52'}]){
  const fresh={...wire,...patch};assert.ok(!smart.sameSmartSender(wire,fresh,target));
  assert.ok(!smart.sameSmartSender(fresh,wire,target));
 }
 for(const patch of [{ssid:''},{ssid:'Tittle-AP'},{bssid:'02:00:00:00:00:00'},{bssid:'ff:ff:ff:ff:ff:ff'}])
  assert.ok(!smart.sameSmartSender(wire,wire,{...target,...patch}));
});
test('wired rechecks use an OS-bound adapter, not a radio match or browser-supplied endpoint',async()=>{
 const [wire]=await observe();assert.equal(typeof smart.checkWiredLink,'function');
 const details={Guid:nic.Guid,Name:lan.interface,Index:nic.Index,Mac:nic.Mac,Address:lan.address,
    Netmask:lan.netmask,Gateway:nic.Gateway,Private:true};
 const check=(record,rows=[lan],signal)=>smart.checkWiredLink(wire,signal,{list:()=>rows,run:async(exe,args,opts)=>{
   assert.match(exe,/powershell\.exe$/i);assert.ok(!args.join(' ').includes(nic.Mac));
   assert.deepEqual(Object.keys(opts.env).filter(k=>k.startsWith('LUMATESS_')),[]);
   return {stdout:JSON.stringify(record)};
 }});
 assert.equal(await check([details]),true);
 for(const change of [{Guid:'changed'},{Name:'Elsewhere'},{Index:10},{Mac:'12-34-56-78-90-12'},{Gateway:'10.77.0.3'},
  {Netmask:'255.255.0.0'},{Address:'10.77.0.99'},{Private:false}])assert.equal(await check([{...details,...change}]),false);
 assert.equal(await check([details,details]),false);assert.equal(await check([details],[lan,lan]),false);
 assert.equal(await check([details],[lan],AbortSignal.abort()),false);
 const session=source('app/src/setup-session.js');
 assert.match(session,/sameSmartSender\(offeredMatches\[0\],matches\[0\],b\)/);
 assert.ok(session.includes('checkWiredLink(pinned,') && session.includes('pinHandoffLink(pinned,ip,'));
 assert.ok(session.includes("const fields=['method','choice','ssid','bssid','password','confirmed','operation']"));
 // Match the request body, not native state such as job.wiredPending.
 assert.doesNotMatch(session,/\bb\s*(?:\??\.\s*|(?:\?\.)?\s*\[\s*['"])wired/);
});

test('only a Windows access-denied result can trigger the Smart permissions branch',async()=>{
 for(const [header,expected] of [[{openError:5},true],[{active:1,denied:true},true],[{active:0},false],
  [{openError:1062},false],[{openError:1},false],[{failed:true},false],[{denied:'true'},false]]){
   let denied=false;
   const rows=await smart.readWindowsWlan(async()=>({stdout:JSON.stringify({rows:[],...header})}),undefined,()=>{denied=true;});
   assert.deepEqual(rows,[]);assert.equal(denied,expected,JSON.stringify(header));
 }
 const session=source('app/src/setup-session.js'), ui=source('app/public/setup-wizard.js');
 assert.match(session,/onDenied:.*accessDenied=true/);assert.ok(session.includes('accessDenied:true'));
 assert.doesNotMatch(ui,/!macHost && !rows.length\?permission/);
 assert.match(ui,/function entryProblem\([^]*if\(data.accessDenied===true\)return 'denied'/);
 assert.match(ui,/const problem=entryProblem\(data,wired,apWifiAvailable\);[^]*smartHelp\(problem,checkSmart,undefined,wired\)/);
 assert.match(ui,/if\(!networks.length\)return smartHelp\(linkProblem\(data/);
 assert.match(ui,/!macHost && ap\)settings\('App permissions'/);
});
test('Ethernet form shows the interface and manual target; only Connect can send on the pinned sender',()=>{
 const ui=source('app/public/setup-wizard.js'),session=source('app/src/setup-session.js');
 assert.ok(session.includes('wired===true?{wired:true}'));assert.ok(!session.includes('wiredKey'));
 const form=ui.slice(ui.indexOf('function details(sender)'),ui.indexOf('async function lifetime('));
 for(const s of ['sender.wired','Network interface','sender.interface','sender.localIp','Wi-Fi name (SSID)',
     'Access point address (BSSID)','Wi-Fi password',"connectButton(token,label='Connect')","button(actions,label,event=>",'choice:sender.choice'])assert.ok(form.includes(s),s);
 assert.match(ui,/Check your network/);assert.match(ui,/Private Ethernet/);
 assert.ok(!form.includes('Wi-Fi settings\',checkSmart'));assert.ok(!form.includes('sender.wiredKey'));
});
test('Ethernet Smart Setup keeps Wi-Fi name and password first, with an accessible advanced override',()=>{
 const ui=source('app/public/setup-wizard.js');
 const form=ui.slice(ui.indexOf('function details(sender)'),ui.indexOf('async function lifetime('));
 const order=(...items)=>{
  let last=-1;
  for(const item of items){
   const pos=form.indexOf(item);
   assert.ok(pos>last,`Missing or out of order: ${item}`);last=pos;
  }
 };
 order("field('Wi-Fi name (SSID)')","field('Wi-Fi password','password')","'Advanced Wi-Fi settings'","field('Access point address (BSSID)'");
 order('return invalid(ssid,','return invalid(password,','function accessPoint(', 'return invalid(\'Check the 2.4 GHz');
 assert.match(form,/if\(sender\.crossBand \|\| \(sender\.wired && !manualOnly\)\)\{\s*radioPicker\(sender/);
 assert.match(form,/function invalid\(message\)[^}]*advanced\.open=true/);
 assert.doesNotMatch(form,/Find access points/);
 assert.match(form,/accessPoint\(true\)[^]*radioPicker\(sender/);
});
test('Windows Help and README explain Ethernet; other editions do not claim wired setup',async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 for(const doc of [guides.windows,source('platforms/desktop/WINDOWS.md')]){
  for(const term of ['Private Ethernet','2.4 GHz','SSID','BSSID','multicast','cannot verify'])assert.ok(doc.includes(term),term);
  assert.doesNotMatch(doc,/Use Wi-Fi, not Ethernet|Hyper-V/i);
 }
 for(const doc of [guides.macos,guides.android,guides.web])assert.doesNotMatch(doc,/Private Ethernet|Hyper-V/);
});

test('Windows reads active routed Hyper-V metadata using fixed, read-only PowerShell',{skip:process.platform!=='win32'},async()=>{
 const {execFileSync}=await import('node:child_process');
 for(const [profile,nextHop,ok] of [['Private','10.77.0.1',true],['Public','10.77.0.1',false],['Private','0.0.0.0',false]]){
  const inventory=await smart.readWindowsEthernet(async(exe,args,opt)=>{
   const command=args.at(-1);
   assert.doesNotMatch(command,/Set-|New-|Remove-|netsh|ping|vEthernet|LUMATESS_|10\.77\.0\./i);
   const fixtures=`
    function Get-NetAdapter { [pscustomobject]@{Name='vEthernet (LAN-Switch)';Status='Up';InterfaceType=6;InterfaceDescription='Hyper-V Virtual Ethernet Adapter #3';HardwareInterface=$false;InterfaceGuid='00000000-0000-0000-0000-000000000001';ifIndex=7;MacAddress='02-11-22-33-44-55'} }
    function Get-NetRoute($AddressFamily,$PolicyStore) { [pscustomobject]@{InterfaceIndex=7;DestinationPrefix='0.0.0.0/0';NextHop='${nextHop}'} }
    function Get-NetConnectionProfile { [pscustomobject]@{InterfaceIndex=7;InterfaceAlias='vEthernet (LAN-Switch)';NetworkCategory='${profile}'} }
    function Get-NetIPAddress($AddressFamily) { [pscustomobject]@{InterfaceIndex=7;AddressState='Preferred';SkipAsSource=$false;IPAddress='10.77.0.51';PrefixLength=24} }
   `;
   return {stdout:execFileSync(exe,[...args.slice(0,-1),fixtures+command],{...opt,encoding:'utf8'})};
  });
  assert.equal(inventory.length,1);assert.equal((await observe([lan],inventory)).length,ok?1:0);
 }
});

test('wired proof rejects malformed or duplicate identifiers and pins the active route through rechecks',async()=>{
 const [wire]=await observe();
 for(const proof of ['bad',{},null]){
  const row={...wire,wiredKey:proof};assert.equal(smart.sameSmartSender(row,row,target),false);
 }
 for(const change of [{Index:nic.Index},{Guid:nic.Guid.toUpperCase()}]){
  const other={...nic,Name:'Other',Address:'10.77.0.60',Index:9,Guid:nic.Guid.replace(/1$/,'7'),...change};
  assert.deepEqual(await observe([lan],[nic,other]),[]);
 }
 const code=source('app/src/setup-smart.js');
 let command;await smart.checkWiredLink(wire,undefined,{list:()=>[lan],run:async(_,args)=>{command=args.at(-1);return {stdout:'[]'};}});
 assert.match(command,/Get-NetRoute .*ActiveStore/);assert.match(command,/\$gw=@\(\$routes/);
 assert.match(code,/env.directRoute\(ctx\).*options.recheckRadio\(scope\)/);
});

test('B5-028: only a pinned Windows Ethernet sender supplies the wired completion flag',()=>{
 assert.match(source('app/src/setup-session.js'),/wired:pinned\.wired===true,/);
 assert.match(source('app/src/setup-smart.js'),/env\.completeSmart\(\{[^}]*windowsWired:env\.platform==='win32' && options\.wired===true,/);
});

test('B5-023: overlap fresh Windows Wi-Fi and route reads, require both before proceeding',async()=>{
 const code=source('app/src/setup-smart.js');
 assert.equal(typeof smart.checkWindowsWifiPath,'function');
 assert.match(code,/const windowsWifi=env.platform==='win32' && options.wired===false;[^]*env\.completeSmart\(\{[^]*windowsWifi,/);
 assert.match(code,/await checkWindowsWifiPath[^]*Boolean\(await senderNow\(\)\) && live\(\)/);
 for(const mode of ['route-first','radio-first','bad-route','bad-radio','cancel','missing']){
  const log=[],start=[],a=new AbortController(),ctx={signal:a.signal};
  const r=Promise.withResolvers(),w=Promise.withResolvers();let done=false;
  const pending=smart.checkWindowsWifiPath(ctx,x=>{start.push(x);return r.promise;},
   s=>{start.push(s);return w.promise;},code=>log.push(code)).then(ok=>{done=true;return ok;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(start,[ctx,a.signal]);
  if(mode==='radio-first')w.resolve(true);else r.resolve(mode!=='bad-route');
  await new Promise(resolve=>setImmediate(resolve));assert.equal(done,false);
  if(mode==='cancel')a.abort();
  if(mode==='radio-first')r.resolve(true);else w.resolve(mode==='missing'?undefined:mode!=='bad-radio');
  assert.equal(await pending,mode.endsWith('-first'),mode);
  if(mode.endsWith('-first')){
   assert.ok(log.includes('smart-route-ok') && log.includes('smart-wifi-ok'));
   assert.equal(log.indexOf('smart-route-ok')<log.indexOf('smart-wifi-ok'),mode==='route-first');
  }
 }
});