import test from 'node:test';
import assert from 'node:assert/strict';
import * as smart from '../app/src/setup-smart.js';
import {createSetupSession} from '../app/src/setup-session.js';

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
 for(const [patch,ssid,bssid] of [
   [{frequencyMHz:null},n.ssid,n.bssid], [{ssid64:null},'',n.bssid], [{ssid64:'/w=='},'',n.bssid],
   [{bssid:null},n.ssid,''], [{bssid:'01:00:00:00:00:01'},n.ssid,''], [{ssid64:'',bssid:''},'',''],
 ]) assert.deepEqual(await detect([{...wlan,...patch}]),[{...n,ssid,bssid}]);
});
test('unavailable or ambiguous hints leave eligible local senders available for manual setup',async()=>{
 const [n]=await detect();const manual=[{...n,ssid:'',bssid:''}];
 for(const result of [detect([]),detect(null),detect([wlan,wlan]),detect([{...wlan,interface:'Elsewhere'}]),
   detect([{...wlan,localIp:'192.168.3.8'}]),smart.smartNetworks({platform:'win32',list:()=>[row],read:async()=>{throw Error();}})])
   assert.deepEqual(await result,manual);
 for(const result of [detect([wlan],[row],'linux'),detect([wlan],[row,row]),detect([],[{...row,address:'8.8.8.8'}]),
   detect([],[{...row,address:'192.168.3.bad'}]),detect([],[{...row,netmask:'255.255.255.255'}])]) assert.deepEqual(await result,[]);
 for(const change of [{address:'192.168.3.7'},{interface:'Other'},{netmask:'255.255.255.128'}])
   assert.notEqual((await detect([],[{...row,...change}]))[0].choice,n.choice);
});
test('only a fixed missing-BSSID reason from the matched Mac adapter reaches Smart details',async()=>{
 const request=async(records,platform='darwin')=>(await createSetupSession({smartNetworks:()=>detect(records,[row],platform)}).handle('smart-networks')).networks[0];
 for(const code of ['location-off','location-restricted','location-denied','location-undecided','authorized-no-bssid','no-bssid','redacted','invalid-bssid','association-changed','read-error']) {
   const n=await request([{...wlan,bssid:'',bssidReason:code}]);assert.equal(n.bssidReason,code);assert.equal(n.ssid,' Café 5G ');assert.equal(n.bssid,'');
 }
 assert.equal((await request([])).bssidReason,'no-match');
 assert.equal((await request([{...wlan,bssid:'',bssidReason:'fixture-unexpected-detail'}])).bssidReason,'no-bssid');
 assert.ok(!('bssidReason' in await request([{...wlan,bssidReason:'read-error'}])));
 assert.ok(!('bssidReason' in await request([{...wlan,bssid:'',bssidReason:'location-denied'}],'win32')));
});
test('legal space-only SSIDs are not trimmed into another name or rejected',async()=>{
 const records=[{...wlan,ssid64:Buffer.from('   ').toString('base64')}];
 const [n]=await detect(records);assert.equal(n?.ssid,'   ');
 let sent;const session=createSetupSession({smartNetworks:()=>detect(records),runSmart:async p=>{sent=p.ssid;return {};}});
 await session.handle('start',{method:'smart',ssid:n.ssid,password:'fixture-only',choice:n.choice,bssid:n.bssid,confirmed:true});assert.equal(sent,'   ');
});
test('two real Wi-Fi associations remain distinct even on the same SSID',async()=>{
 const other={...wlan,localIp:'192.168.8.5',interface:'USB',guid:wlan.guid.replace(/1$/,'2')};
 const networks=await detect([other,wlan],[row,{...row,address:other.localIp,interface:other.interface}]);
 assert.equal(new Set(networks.map(n=>n.choice)).size,2);
});
test('session resolves only the chosen current sender and keeps edited target values',async()=>{
 const second={...row,interface:'Ethernet',address:'10.1.0.9'};
 let records=[wlan],rows=[row,second],reads=0;
 const sends=[];
 const session=createSetupSession({smartNetworks:async()=>{reads++;return detect(records,rows);},
   runSmart:async opts=>{sends.push(opts);return {};}});
 const {networks:[wifi,manual]}=await session.handle('smart-networks');assert.equal(reads,1);
 assert.deepEqual(Object.keys(wifi).sort(),['bssid','choice','interface','localIp','ssid']);
 assert.equal(wifi.bssid,wlan.bssid);assert.equal(manual.ssid,'');assert.equal(manual.bssid,'');
 for(const selected of [wifi,manual]) {
   const input={method:'smart',ssid:'Edited SSID',bssid:'02:00:00:00:00:AB',password:'fixture-only',choice:selected.choice,confirmed:true};
   const job=await session.handle('start',input);await new Promise(r=>setImmediate(r));
   const sent=sends.at(-1);assert.equal(sent.localIp,selected.localIp);assert.equal(sent.interface,selected.interface);
   assert.equal(sent.ssid,input.ssid);assert.equal(sent.password,input.password);assert.equal(sent.bssid.toLowerCase(),input.bssid.toLowerCase());
   assert.equal((await session.handle('status',job)).state,'unverified');
 }
 assert.equal(sends.length,2);assert.equal(reads,3);
});
test('stale or ambiguous sender, injected address and malformed fields never replace a job or send',async()=>{
 let networks=await detect(),sends=0;
 const session=createSetupSession({smartNetworks:async()=>networks,runSmart:async()=>{sends++;return {};}});
 const [n]=networks,input={method:'smart',ssid:n.ssid,bssid:n.bssid,password:'fixture-only',choice:n.choice,confirmed:true};
 const job=await session.handle('start',input);await new Promise(r=>setImmediate(r));const prior=await session.handle('status',job);
 for(const rows of [[],[n,n],[{...n,choice:'b'.repeat(64)}],[{...n,localIp:'198.51.100.1'}]]){
   networks=rows;await assert.rejects(session.handle('start',input),{status:422});
 }
 networks=[n];for(const delta of [{choice:null},{choice:n.choice+'\n'},{localIp:n.localIp},{interface:n.interface},{ssid:''},{ssid:'A'.repeat(33)},
   {ssid:'\uD800'},{ssid:'x\n'},{password:'short'},{password:null},{password:'p'.repeat(64)},{bssid:null},{bssid:undefined},
   {bssid:'00:00:00:00:00:00'},{bssid:'ff:ff:ff:ff:ff:ff'},{bssid:'01:00:00:00:00:01'},{bssid:'02-00-00-00-00-01'}]){
   await assert.rejects(session.handle('start',{...input,...delta}),{status:400});
 }
 assert.equal(sends,1);assert.equal(session.busy(),false);assert.deepEqual(await session.handle('status',job),prior);
});