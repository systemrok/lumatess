import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createSetupNetworkLog} from '../app/src/network-log.js';
import {smartNetworks,readWindowsWlan} from '../app/src/setup-smart.js';
const logger=()=>createSetupNetworkLog('win32',()=>({}));
const source=n=>readFileSync(new URL('../app/src/'+n,import.meta.url),'utf8');
const network={interface:'Wi-Fi',localIp:'192.168.1.10',ssid:'Study',bssid:'0a:11:22:33:44:55'};
const secret='never-retain-this';
test('only permitted setup labels and observation fields enter the copyable in-memory log',()=>{
 for(const enabled of [false,true]){
  const log=createSetupNetworkLog('win32',()=>({}),{replyDiagnostics:enabled}),note=log.beginSetup('smart'),ap=log.beginSetup('ap');
  note('eligible',{...network,ssid:'Loft|\r\n\u202eSSID\u2028',password:secret,choice:secret,bytes:64,token:secret});
  note('attempted',{...network,ssid:secret,password:secret});
  note('no-match',{interface:'LAN\n|switch',localIp:'10.0.0.2',bssid:secret,ssid:secret});
  note(secret);note('__proto__');note('constructor');note({toString(){throw Error(secret);}});
  ap('ap-ready',{...network,bssid:secret});
 const {events}=log.snapshot();assert.equal(events.length,4);
 assert.ok(!JSON.stringify(events).includes(secret));
 const [ok,send,skip,joined]=events;
 assert.equal(ok.operation,'Smart setup');assert.equal(joined.operation,'AP setup');
 assert.equal(ok.operationId,send.operationId);assert.notEqual(joined.operationId,ok.operationId);
 assert.match(ok.outcome,/SSID: Loft.*SSID/);assert.match(ok.outcome,/BSSID: 0a:11:22:33:44:55/);
 assert.doesNotMatch(ok.outcome,/[\r\n\u202e\u2028|]/);assert.doesNotMatch(skip.interface,/[\n|]/);
 assert.equal(skip.address,'10.0.0.2');assert.match(send.outcome,/\+\d+ ms/);
 assert.ok(events.every(e=>e.direction==='local' && !('bytes' in e) && !('replyHex' in e)));
 }
 assert.equal(logger().snapshot().events.length,0);
});

// Exercise the read-only selector with inventory values, never a session, radio or socket.
const lan={interface:'vEthernet (LAN-Switch)',address:'10.77.0.51',netmask:'255.255.255.0'};
const wifi={...lan,interface:network.interface,address:network.localIp};
const record={...network,ssid64:Buffer.from(network.ssid).toString('base64'),password:secret};
async function filter(rows,records,platform='win32'){
 const log=logger(),trace=log.beginSetup('smart');
 const options=await smartNetworks({platform,trace,list:()=>rows,read:typeof records==='function'?records:()=>records});
 const text=JSON.stringify(log.snapshot().events);assert.ok(!text.includes(secret));return {options,text};
}
test('Ethernet without a WLAN match does not imply a permissions failure',async()=>{
 const {options,text}=await filter([lan,{...lan,address:'100.64.0.11',interface:'VPN'}],[]);
 assert.deepEqual(options,[]);assert.match(text,/vEthernet/);assert.match(text,/10\.77\.0\.51/);
 assert.match(text,/no matching Wi-Fi association/);assert.match(text,/ineligible IPv4/);
 assert.doesNotMatch(text,/denied/i);
});
test('distinguishes WLAN access denial, inactive adapters, enumeration failures and a failed helper',async()=>{
 for(const [snapshot,pattern] of [
  [{openError:5},/access denied/i],[{openError:1062},/service not running/i],
  [{active:0},/No active/],[{active:1,denied:true},/access denied/i],
  [{active:1,failed:true},/query failed/i],[{active:1},/no usable IPv4/i]]){
  const log=logger();assert.deepEqual(await readWindowsWlan(async()=>({stdout:JSON.stringify({...snapshot,rows:[],error:secret})}),log.beginSetup('smart')),[]);
  const text=JSON.stringify(log.snapshot().events);assert.match(text,pattern);assert.ok(!text.includes(secret));
 }
 const failed=await filter([wifi],()=>{throw Error(secret);});assert.match(failed.text,/lookup failed/i);
 const late=await filter([wifi],()=>{throw Object.assign(Error(secret),{killed:true});});assert.match(late.text,/lookup timed out/i);
});
test('radio labels and rejection reasons come from observed metadata, not arbitrary helper fields',async()=>{
 for(const platform of ['win32','darwin']){
  const {options,text}=await filter([wifi],[record],platform);assert.equal(options.length,1);
  assert.match(text,/SSID: Study/);assert.match(text,/0a:11:22:33:44:55/);
  assert.ok(!text.includes(options[0].choice));assert.ok(!text.includes(record.ssid64));
  assert.match((await filter([wifi],[record,record],platform)).text,/ambiguous/i);
  assert.match((await filter([wifi],[{...record,interface:'Elsewhere'}],platform)).text,/adapter name mismatch/i);
  const bad=await filter([wifi],[{...record,otherBand:true}],platform);
  assert.equal(bad.options[0].blocked,true);assert.match(bad.text,/not 2.4 GHz/);
 }
 const redacted=await filter([wifi],[{...record,bssid:'',bssidReason:'redacted'}],'darwin');assert.match(redacted.text,/redacted/);
});

test('local stages stay correlated after asynchronous work; no credential fragments or protocol tokens',async()=>{
 const log=logger(),smart=log.beginSetup('smart'),ap=log.beginSetup('ap');
 const details={message:secret,error:secret,operation:secret,ssid:secret,bssid:secret,password:secret,bytes:123};
 const stages=['start','attempted','reported','smart-checking','finishing','completed','claim','saved','selected','lamp-write','lamp-ack'];
 const errors=['profile','port-busy','no-wifi','bad-gateway','ap-await-purple','ap-finish-unconfirmed','timed-out','cancelled','missing-proof','network-wait','save-failed','probe-failed','lamp-unconfirmed'];
 for(const key of stages)smart(key,details);
 await Promise.resolve();for(const key of errors)ap(key,details);
 const rows=log.snapshot().events;
 assert.equal(rows.length,stages.length+errors.length);assert.ok(!JSON.stringify(rows).includes(secret));
 assert.ok(rows.slice(0,stages.length).every(r=>r.operationId===1));assert.ok(rows.slice(stages.length).every(r=>r.operationId===2));
 assert.match(rows.at(-1).outcome,/unconfirmed/i);
});
test('handoff diagnostics identify pending Windows checks without logging input or peer data',()=>{
 const log=logger(),note=log.beginSetup('smart');
 const stages=['handoff-route-check','handoff-connect','handoff-link-check','handoff-route-ok',
   'handoff-adapter-ok','handoff-neighbor-check','handoff-status','handoff-status-ok',
   'handoff-link-check','handoff-route-ok','verification-timeout','probe-failed'];
 for(const code of stages)note(code,{interface:secret,localIp:network.localIp,password:secret,ssid:secret});
 const events=log.snapshot().events;
 assert.equal(events.length,stages.length);
 assert.ok(events.every(e=>e.operationId===1 && !e.address && !e.interface));
 assert.ok(!JSON.stringify(events).includes(secret));
 assert.match(events.at(-4).outcome,/route and adapter/i);
 assert.match(events.at(-3).outcome,/route verified/i);
 assert.match(events.at(-2).outcome,/deadline/i);
 const wire=source('setup-handoff.js');
 for(const code of stages.slice(0,8))assert.ok(wire.includes(`'${code}'`),code);
 // An aborted OS query returns null. Never report it as a neighbor mismatch.
 const neighbor=wire.slice(wire.indexOf('await neighbor(context)'),wire.indexOf("trace('bad-neighbor')"));
 assert.ok(neighbor.includes('live();'));
 const ui=readFileSync(new URL('../app/public/setup-wizard.js',import.meta.url),'utf8');
 for(const code of ['hidden','route','view','command','selection','preference','identity','expired','used','error','busy'])
   assert.ok(ui.includes(`'handoff-${code}':`),code);
});

test('the authenticated desktop session wires the real checks, send and one-shot handoff to the recorder',()=>{
 const session=source('setup-session.js'),server=source('server.js');
 assert.ok(server.includes('beginSetup:networkLog?.beginSetup'));
 assert.ok(session.includes('detectNetworks({trace,...diagnostics})'));
 for(const label of ['ap-await-purple','finishing','selected','lamp-ack','network-wait','missing-proof','attempted'])assert.ok(session.includes(`trace('${label}'`),label);
 assert.ok(session.includes('job.trace(job.state)'));assert.ok(server.includes("trace('save-failed')"));
 assert.ok(source('setup-handoff.js').includes("trace('lamp-write')"));
 assert.ok(source('setup-ap.js').includes("trace('bad-gateway')"));
 assert.ok(source('setup-smart.js').includes("trace('profile')"));
 assert.ok(!/trace\??\.?\((?:b|body|password|payload|e\.message|error\.message)\b/.test(session));
});

test('setup decision and recovery screens have a bounded local timeline without credentials',()=>{
 const ui=readFileSync(new URL('../app/public/setup-wizard.js',import.meta.url),'utf8');
 const fields=readFileSync(new URL('../app/public/mode-log-fields.js',import.meta.url),'utf8');
 assert.ok(fields.includes('const screens=logHistory(256)') && ui.includes('const {page,screens}=desktopTimeline(document)'));
 for(const term of ['uiNote(\'retry\')','uiNote(\'permissions\')','uiNote(\'start-refused\')','uiNote(\'poll-failed\',error?.status)','uiNote(\'return-home\')','uiNote(\'closed\')'])assert.ok(ui.includes(term),term);
 assert.ok(!/uiNote\([^\n)]*(?:\.value|payload|password|\.message|ticket|device\.)/.test(ui));
 assert.ok(ui.includes('...screens') && ui.includes('field.select()'));
 assert.ok(source('setup-home-find.js').includes("trace('home-radio'"));
 const note=logger();note.beginSetup('ap')('home-radio',{...network,password:secret});
 assert.match(note.snapshot().events[0].outcome,/SSID: Study; BSSID: 0a:11:22:33:44:55/);
 assert.ok(!JSON.stringify(note.snapshot()).includes(secret));
});

test('Windows PowerShell preserves the new snapshot shape without querying a radio',{skip:process.platform!=='win32'},async()=>{
 const {execFileSync}=await import('node:child_process');
 const log=logger();
 const rows=await readWindowsWlan(async(exe,args,options)=>{
  const cmd=args.at(-1);assert.ok(cmd.endsWith('([LumatessWlan]::Inspect())'));
  const fixture=`$s=[LumatessWlan+Snapshot]::new();$s.active=1;$r=[LumatessWlan+Record]::new();$r.interface='Wi-Fi';$r.localIp='192.168.1.10';$s.rows.Add($r);`;
  const script=cmd.replace('ConvertTo-Json',fixture+'ConvertTo-Json').replace('([LumatessWlan]::Inspect())','$s');
  assert.doesNotMatch(script,/::Inspect|::Read/);
  return {stdout:execFileSync(exe,[...args.slice(0,-1),script],{...options,encoding:'utf8'})};
 },log.beginSetup('smart'));
 assert.equal(rows.length,1);assert.equal(rows[0].interface,'Wi-Fi');assert.equal(rows[0].localIp,network.localIp);
 assert.equal(log.snapshot().events.length,0);
});

test('Help never recommends sharing setup logs without a privacy warning',async()=>{
 const diagnostics=readFileSync(new URL('../docs/startup-diagnostics.md',import.meta.url),'utf8');
 assert.match(diagnostics,/Settings → Logs.*Copy log.*does not send it anywhere/);
 const {guides}=await import('../app/public/platform-guide-content.js');
 for(const key of ['windows','macos','android']){
  if(!/Settings → Logs|Copy log|share (?:the |your )?log/i.test(guides[key]))continue;
  assert.match(guides[key],/Settings → Logs/);
  assert.match(guides[key],/Wi-Fi name and access point address \(BSSID\), but not your password/);
 }
 assert.doesNotMatch(guides.web,/(?:radio|access point) address \(BSSID\)/);
});

test('AP discovery counters are bounded; drop arbitrary response fields',()=>{
  const log=logger(),trace=log.beginSetup('ap');
  trace('home-scan',{sends:3,replies:4,rejected:1,device:secret});
  trace('home-scan',{sends:4,replies:4,rejected:1});
  trace('home-scan',{sends:1,replies:1,rejected:2});
  trace('home-scan',{sends:1,replies:secret,rejected:1});
  const rows=log.snapshot().events;
  assert.equal(rows.length,1);
  assert.match(rows[0].outcome,/Sends: 3; Replies: 4; Rejected: 1/);
  assert.ok(!JSON.stringify(rows).includes(secret));
});

test('access point checks log only bounded outcome, match count, code and elapsed time',()=>{
 const log=logger(),trace=log.beginSetup('smart');
 trace('scan-request');trace('scan-result',{status:'denied',error:5,count:0,ssid:secret,detail:secret});
 trace('scan-result',{status:'recent',count:2,error:0,radios:[network]});
 for(const extra of [{count:300},{status:secret},{status:'constructor'},{error:-1},{error:secret}])
  trace('scan-result',{status:'ok',error:0,count:1,...extra});
 const events=log.snapshot().events;assert.equal(events.length,3);
 assert.match(events[1].outcome,/denied.*0.*5.*\+\d+ ms/);
 assert.match(events[2].outcome,/recent.*2/);assert.equal(events[0].operationId,events[2].operationId);
 assert.doesNotMatch(JSON.stringify(events),/Study|never-retain|0a:11:22/);
});