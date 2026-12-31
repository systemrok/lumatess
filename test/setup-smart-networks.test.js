import test from 'node:test';
import assert from 'node:assert/strict';
import * as smart from '../app/src/setup-smart.js';
import {createSetupSession,smartOperation} from '../app/src/setup-session.js';

const wlan={guid:'00000000-0000-0000-0000-000000000001',interface:'Lab Wi-Fi',localIp:'192.168.3.5',
 ssid64:Buffer.from(' Café 5G ').toString('base64'),bssid:'02:00:00:00:00:17',frequencyMHz:5220,channel:44};
const row={interface:wlan.interface,address:wlan.localIp,netmask:'255.255.255.0'};
const detect=(records=[wlan],rows=[row],platform='win32')=>smart.smartNetworks({platform,list:()=>rows,read:async()=>records});
test('Windows WLAN helper receives only a fixed command and a bounded, credential-free environment',{skip:process.platform!=='win32'},async()=>{
 assert.equal(typeof smart.readWindowsWlan,'function');
 const records=await smart.readWindowsWlan(async(exe,args,opt)=>{
   assert.match(exe,/System32.*WindowsPowerShell.*powershell\.exe$/i);
   assert.ok(opt.windowsHide && opt.timeout>0 && opt.timeout<10000 && opt.maxBuffer<=65536);
   const permitted=['SystemRoot','SystemDrive','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','PATH','PSModulePath','LUMATESS_WLAN_SOURCE'];
   assert.ok(Object.keys(opt.env).every(k=>permitted.includes(k)));
   assert.match(opt.env.LUMATESS_WLAN_SOURCE,/setup-wlan\.cs$/);assert.doesNotMatch(args.join(' '),/GetNetworkBssList|WlanScan|fixture-only|Café|netsh/i);
   return {stdout:JSON.stringify([wlan])};
 });assert.deepEqual(records,[wlan]);
});
test('channel 44 association supplies independent hints, not sender identity',async()=>{
 const [n]=await detect(); assert.equal(n.ssid,' Café 5G ');assert.equal(n.bssid,wlan.bssid);
 assert.equal(n.localIp,row.address);assert.equal(n.interface,row.interface);assert.match(n.choice,/^[a-f0-9]{64}$/);
 const {crossBand,...base}=n;
 assert.equal(crossBand,true);assert.equal(n.band,'5');
 for(const [patch,ssid,bssid] of [
   [{frequencyMHz:null},n.ssid,n.bssid], [{ssid64:null},'',n.bssid], [{ssid64:'/w=='},'',n.bssid],
   [{bssid:null},n.ssid,''], [{bssid:'01:00:00:00:00:01'},n.ssid,''], [{ssid64:'',bssid:''},'',''],
 ]) assert.deepEqual(await detect([{...wlan,...patch}]),
   [{...base,ssid,bssid,blocked:true,band:patch.frequencyMHz===null?'unknown':'5'}]);
});
test('unavailable or ambiguous hints require independent Ethernet proof, never a bare IPv4 sender',async()=>{
 const [n]=await detect();
 for(const result of [detect([]),detect(null),detect([wlan,wlan]),detect([{...wlan,interface:'Elsewhere'}]),
   detect([{...wlan,localIp:'192.168.3.8'}]),smart.smartNetworks({platform:'win32',list:()=>[row],read:async()=>{throw Error();}})])
   assert.deepEqual(await result,[]);
 for(const result of [detect([wlan],[row],'linux'),detect([wlan],[row,row]),detect([],[{...row,address:'8.8.8.8'}]),
   detect([],[{...row,address:'192.168.3.bad'}]),detect([],[{...row,netmask:'255.255.255.255'}])]) assert.deepEqual(await result,[]);
 for(const change of [{address:'192.168.3.7'},{interface:'Other'},{netmask:'255.255.255.128'}]){
   const fresh={...row,...change};
   const [option]=await detect([{...wlan,interface:fresh.interface,localIp:fresh.address}],[fresh]);
   assert.notEqual(option.choice,n.choice);
 }
});
test('only a fixed missing-BSSID reason from the matched Mac adapter reaches Smart details',async()=>{
 const request=async(records,platform='darwin')=>(await detect(records,[row],platform))[0];
 for(const code of ['location-off','location-restricted','location-denied','location-undecided','authorized-no-bssid','no-bssid','redacted','invalid-bssid','association-changed','read-error']) {
   const n=await request([{...wlan,bssid:'',bssidReason:code}]);assert.equal(n.bssidReason,code);assert.equal(n.ssid,' Café 5G ');assert.equal(n.bssid,'');
 }
 assert.equal(await request([]),undefined);
 assert.equal((await request([{...wlan,bssid:'',bssidReason:'fixture-unexpected-detail'}])).bssidReason,'no-bssid');
 assert.ok(!('bssidReason' in await request([{...wlan,bssidReason:'read-error'}])));
 assert.ok(!('bssidReason' in await request([{...wlan,bssid:'',bssidReason:'location-denied'}],'win32')));
});
test('space-only observations stay blocked, without trimming meaningful spaces',async()=>{
 const [n]=await detect([{...wlan,ssid64:Buffer.from('   ').toString('base64')}]);
 assert.equal(n.ssid,'   ');assert.equal(n.blocked,true);assert.equal(n.crossBand,undefined);
 const [direct]=await detect([{...wlan,frequencyMHz:2412,channel:1}]);
 assert.equal(direct.ssid,' Café 5G ');assert.equal(direct.band,'2.4');assert.ok(smart.sameRadio(direct,direct,direct));
});
test('two real Wi-Fi associations remain distinct even on the same SSID',async()=>{
 const other={...wlan,localIp:'192.168.8.5',interface:'USB',guid:wlan.guid.replace(/1$/,'2')};
 const networks=await detect([other,wlan],[row,{...row,address:other.localIp,interface:other.interface}]);
 assert.equal(new Set(networks.map(n=>n.choice)).size,2);
});
test('session resolves only the chosen current sender and keeps edited target values',async()=>{
 const second={...row,interface:'USB',address:'10.1.0.9'};
 const records=[wlan,{interface:second.interface,localIp:second.address,band:'2.4',ssid64:'',bssid:''}];
 const rows=[row,second];let reads=0,operation;
 const sends=[];
 const session=createSetupSession({smartOperation:()=>operation,smartNetworks:async()=>{reads++;return detect(records,rows);},
   runSmart:async opts=>{sends.push(opts);return {};}});
 const {networks:[wifi,manual]}=await session.handle('smart-networks');assert.equal(reads,1);
 assert.deepEqual(Object.keys(wifi).sort(),['band','bssid','choice','crossBand','interface','localIp','ssid']);
 assert.equal(wifi.band,'5');assert.equal(wifi.crossBand,true);assert.equal(manual.band,'2.4');
 assert.equal(wifi.bssid,wlan.bssid);assert.equal(manual.ssid,'');assert.equal(manual.bssid,'');
 for(const selected of [wifi,manual]) {
   operation=smartOperation(performance.now()+60000);
   const input={method:'smart',operation:operation.id,ssid:selected===wifi?wifi.ssid:'Edited SSID',bssid:'02:00:00:00:00:AB',password:'fixture-only',choice:selected.choice,confirmed:true};
   const job=await session.handle('start',input);assert.ok(operation.deliver(performance.now()));await new Promise(r=>setImmediate(r));
   const sent=sends.at(-1);assert.equal(sent.localIp,selected.localIp);assert.equal(sent.interface,selected.interface);
   assert.equal(sent.ssid,input.ssid);assert.equal(sent.password,input.password);assert.equal(sent.bssid.toLowerCase(),input.bssid.toLowerCase());
   // A returned empty result is unverified, not a thrown transport failure.
   assert.equal((await session.handle('status',job)).state,'unverified');
 }
 assert.equal(sends.length,2);assert.equal(reads,3);
});
test('stale or ambiguous sender, injected address and malformed fields never replace a job or send',async()=>{
 let networks=await detect(),sends=0,operation;
 const session=createSetupSession({smartOperation:()=>operation,smartNetworks:async()=>networks,runSmart:async()=>{sends++;return {};}});
 const {networks:[n]}=await session.handle('smart-networks');
 const start=body=>{
   operation=smartOperation(performance.now()+60000);
   return session.handle('start',{...body,operation:operation.id});
 };
 const input={method:'smart',ssid:n.ssid,bssid:'02:00:00:00:00:ab',password:'fixture-only',choice:n.choice,confirmed:true};
 const job=await start(input);assert.ok(operation.deliver(performance.now()));await new Promise(r=>setImmediate(r));const prior=await session.handle('status',job);
 for(const rows of [[],[n,n],[{...n,choice:'b'.repeat(64)}],[{...n,localIp:'198.51.100.1'}]]){
   networks=rows;await assert.rejects(start(input),{status:422});
 }
 networks=[n];for(const delta of [{choice:null},{choice:n.choice+'\n'},{localIp:n.localIp},{interface:n.interface},{ssid:''},{ssid:'A'.repeat(33)},
   {ssid:'\uD800'},{ssid:'x\n'},{password:'short'},{password:null},{password:'p'.repeat(64)},{bssid:null},{bssid:undefined},
   {bssid:'00:00:00:00:00:00'},{bssid:'ff:ff:ff:ff:ff:ff'},{bssid:'01:00:00:00:00:01'},{bssid:'02-00-00-00-00-01'}]){
   await assert.rejects(start({...input,...delta}),{status:400});
 }
 assert.equal(sends,1);assert.equal(session.busy(),false);assert.deepEqual(await session.handle('status',job),prior);
});