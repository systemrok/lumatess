import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as ap from '../app/src/setup-ap.js';
import {readMacAPRows} from '../app/src/setup-mac.js';
import {createSetupNetworkLog} from '../app/src/network-log.js';

// Passive inventory only: no setup sessions, Wi-Fi changes, listeners or device traffic.
const row={id:'en7',address:'192.168.1.22',prefix:24,ssid:'Tittle-AP',gateway:'192.168.1.1',bssid:'02:11:22:33:44:55'};
function clock(){
 let time=0;
 return {now:()=>time,wait:async ms=>{time+=ms;},advance:ms=>{time+=ms;}};
}
function reader(inventory,options={}){
 return ap.createAPBackend({platform:'darwin',inventory,makeSocket:assert.fail,makeServer:assert.fail,runFile:assert.fail,...options});
}
test('B5-037: a late Mac hotspot becomes ready without another manual check',async()=>{
 const timing=clock(),calls=[],events=[];
 const backend=reader(async()=>{calls.push(timing.now());return timing.now()>=8500?[row]:[];},{timing});
 const answer=await backend.checkAP(undefined,false,code=>events.push(code));
 assert.deepEqual(answer,{ready:true});
 assert.deepEqual(calls,[0,1000,2000,3000,4000,5000,6000,7000,8000,9000]);
 assert.equal(events.filter(code=>code==='ap-ready').length,1);
 assert.ok(!events.includes('wrong-ap'));
});

const source=path=>readFileSync(new URL('../app/'+path,import.meta.url),'utf8').replaceAll('\r\n','\n');
test('B5-037: preflight cancellation propagates from Mac focus loss and request close to inventory',()=>{
 const ui=source('public/setup-wizard.js'),server=source('src/server.js'),session=source('src/setup-session.js');
 assert.match(ui,/macHost && inlineAP\?\.checking[^]*?prepare\(\);[^]*?pendingReturn\.left=true/);
 assert.match(server,/action==='ap-check'[^]*?res\.once\('close',abort\)[^]*?setup\.handle\(action,payload,controller\.signal,visit\)/);
 assert.match(session,/checkAP\(signal,false,trace\)/);
 assert.match(session,/if\(action==='ap-check'\)[^]*?shutdown\.signal,clientSignal[^]*?checkAP\(review\.observe,signal\)/);
});
test('B5-037: no second read on cancellation, supersession, conflict or Windows',async()=>{
 const c=new AbortController();let calls=0;
 const backend=reader(async()=>{calls++;return [];},{timing:{now:()=>0,wait:async()=>c.abort()}});
 assert.deepEqual(await backend.checkAP(c.signal),{ready:false});assert.equal(calls,1);
 let release;
 const delayed=reader(()=>new Promise(resolve=>{release=resolve;}));
 const first=delayed.checkAP();const stale=release;const next=delayed.checkAP();
 stale([row]);assert.equal((await first).ready,false);release([row]);assert.equal((await next).ready,true);
 for(const [platform,rows] of [['darwin',[row,row]],['win32',[]]]){
  let n=0;
  const check=reader(async()=>{n++;return rows;},{timing:clock(),platform});
  assert.equal((await check.checkAP()).ready,false);assert.equal(n,1);
 }
});
test('B5-037: failed reads stop within ten seconds and cannot publish a late success',async()=>{
 for(const late of [false,true]){
  const timing=clock();let count=0;
  const backend=reader(async()=>{count++;if(late){timing.advance(10000);return [row];}return [];},{timing});
  assert.equal((await backend.checkAP()).ready,false);assert.equal(count,late?1:10);
 }
});

const station={interface:row.id,ssid64:Buffer.from(row.ssid).toString('base64'),bssid:row.bssid};
const ip={interface:row.id,address:row.address,netmask:'255.255.255.0'};
const router=`route to: default\ndestination: default\ngateway: ${row.gateway}\ninterface: ${row.id}\nflags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>`;
const direct=`route to: ${row.gateway}\ndestination: ${row.gateway}\ninterface: ${row.id}\nflags: <UP,HOST,DONE,LLINFO,WASCLONED,IFSCOPE,IFREF,ROUTER>`;
function observe({rows=[station],link='connected',ips=[ip],gateway=router,path=direct,change=false}={},monitor,signal){
 let n=0;
 return readMacAPRows({monitor,signal,list:()=>ips,binding:{linkState:()=>link,
  snapshot:()=>JSON.stringify(change && n++ ? [{...station,bssid:'02:11:22:33:44:56'}] : rows)},
  run:async(_exe,args)=>{if(args.includes('-ifscope'))return {stdout:gateway};if(path===null)throw Error('DO-NOT-LOG');return {stdout:path};}});
}
test('B5-037: Mac snapshots classify association, source, router and route without leaking inputs',async()=>{
 const other={...station,ssid64:Buffer.from('DO-NOT-LOG').toString('base64')};
 const log=createSetupNetworkLog('darwin',()=>({}));const record=log.beginSetup('ap');
 const cases=[
  [{rows:[]},'mac-ap-unknown'],[{rows:[other]},'mac-ap-other',true],
  [{rows:[],link:'disconnected'},'mac-ap-disconnected',true],
  [{rows:[station,{...station,interface:'en8'}]},'mac-ap-ambiguous'],
  [{ips:[]},'mac-ap-ip'],[{gateway:'DO-NOT-LOG'},'mac-ap-router'],
  [{path:'DO-NOT-LOG'},'mac-ap-route'],[{change:true},'mac-ap-changed'],[{path:null},'mac-ap-route']
 ];
 for(const [opts,expected,away=false] of cases){
  const reasons=[];let left=false;
  const monitor={id:row.id,away:()=>{left=true;},issue:code=>{reasons.push(code);record(code);}};
  assert.deepEqual(await observe(opts,monitor),[]);assert.deepEqual(reasons,[expected]);assert.equal(left,away);
 }
 assert.deepEqual(await observe({}, {id:row.id,away:assert.fail,issue:assert.fail}),[row]);
 record('mac-ap-retry');record('mac-ap-radio');record('mac-ap-expired');
 const events=log.snapshot().events;assert.equal(events.length,cases.length+3);
 assert.doesNotMatch(JSON.stringify(events),/DO-NOT-LOG|192\.168|02:11:22|en7/);
});
test('B5-037: transient Mac preflight logs why it retried; confirmed wrong network stops',async()=>{
 for(const wrong of [true,false]){
  const timing=clock(),events=[];let count=0;
  const backend=reader((signal,monitor)=>observe(count++?{}:wrong?{rows:[{...station,ssid64:'T3RoZXI='}]}:{ips:[]},monitor,signal),{timing});
  const {ready}=await backend.checkAP(undefined,false,code=>events.push(code));
  assert.equal(ready,!wrong);assert.equal(count,wrong?1:2);
  assert.deepEqual(events,wrong?['mac-ap-other']:['mac-ap-ip','mac-ap-retry','ap-ready']);
 }
});

test('B5-037: only the inconclusive Mac report wait uses the bounded read loop',()=>{
 const file=source('src/setup-ap.js');
 const recovery=file.slice(file.indexOf("if (['lost','uncertain','away'].includes(decision))"),file.indexOf('const mode = apRejoinMode(initial, current)'));
 const seq=['retireListener();','socket.destroy();','!ack.equals(ACK)','reports.blocked','reports.reported','clickSettled',
  "if(decision==='uncertain')", "stage('ap-link-checking')",'await settleMacAP(', 'readLink(end,stop)',
  'automatic=sameBinding(active,current)', 'await bounded(onRejoin(reason)', 'await readLink(deadline)'];
 let index=-1;
 for(const text of seq){index=recovery.indexOf(text,index+1);assert.notEqual(index,-1,text);}
 assert.match(recovery,/signal:scope.signal,until,[^]*?active:[^]*?live\(\)[^]*?!clickSettled && !reports.blocked && !reports.reported/);
 assert.doesNotMatch(recovery,/await write\(|socket\.write\(|authorizeFinish\(|\bdeadline\s*=/);
 assert.match(file,/until=automatic\?Math.min\(until,restoredUntil\):restoredUntil/);
 assert.equal(file.match(/await write\(socket, packet/g).length,1);
 assert.equal(file.match(/await write\(finishSocket, FIN/g).length,1);
});
test('B5-037: rechecking stops as soon as the radio, lease or adapter changes',async()=>{
 for(const change of [{bssid:'02:11:22:33:44:66'},{address:'192.168.1.28'},{id:'en9'},{prefix:25}]){
  const timing=clock();let count=0;
  const other={...row,...change};
  const result=await ap.settleMacAP({timing,until:45000,trace:()=>{},active:()=>true,
   read:async()=>[null,null,other,row][count++]});
  assert.equal(result,other);assert.equal(count,3);
  assert.notEqual(ap.apRejoinMode(row,result),'rearm');
 }
});
test('B5-037: phase expiry, cancellation and lost authority veto a late exact match',async()=>{
 for(const reason of ['expiry','cancel','stale','short','done']){
  const timing=clock(),controller=new AbortController();let current=true;const calls=[];
  const until=reason==='short'?1800:reason==='done'?0:2200;
  const result=await ap.settleMacAP({timing,signal:controller.signal,until,active:()=>current,trace:()=>{},
   read:async(signal,end)=>{
    assert.equal(end,until);calls.push(timing.now());if(calls.length<3)return null;
    if(reason==='expiry')timing.advance(200);
    if(reason==='cancel')controller.abort();
    if(reason==='stale')current=false;
    return row;
   }});
  assert.equal(result,null);assert.deepEqual(calls,reason==='short'?[0,1000]:reason==='done'?[]:[0,1000,2000]);
 }
});
test('B5-037: caller abort ends even a pending inventory read and ignores its late completion',async()=>{
 const c=new AbortController();let release,stop;const events=[];
 const pending=reader(signal=>{stop=signal;return new Promise(resolve=>{release=resolve;});})
  .checkAP(c.signal,false,code=>events.push(code));
 c.abort();assert.deepEqual(await pending,{ready:false});assert.ok(stop.aborted);
 release([row]);await Promise.resolve();assert.deepEqual(events,[]);
});

test('B5-037: a contradictory radio within a snapshot cannot be cleared by another automatic read',async()=>{
 let count=0;const events=[];
 const backend=reader((signal,monitor)=>observe({change:count++===0},monitor,signal),{timing:clock()});
 assert.equal((await backend.checkAP(undefined,false,code=>events.push(code))).ready,false);
 assert.equal(count,1);assert.deepEqual(events,['mac-ap-changed']);
});
test('B5-037: passive report reader waits out missing metadata, but never retries a binding conflict',async()=>{
 const {runInNewContext}=await import('node:vm');
 // Extract only the passive inventory function with no session, socket or callback reader.
 const read=source('src/setup-ap.js').match(/^      async function readLink\([^]*?^      \}/m)[0];
 const away=Symbol('away');
 for(const scenario of ['route','changed','away','redacted','ambiguous']){
  const timing=clock(),events=[];let calls=0;
  const ctx={AbortController,AbortSignal,scope:new AbortController(),initial:row,platform:'darwin',away,
   performance:timing,snapshotMs:8000,stage:code=>events.push(code),live:()=>{},failure:()=>Error('conflict'),
   bounded:async work=>work,usableMac:v=>!!v,binding:rows=>rows[0],rejected:assert.fail,
   inspect:async(signal,monitor)=>{
    calls++;if(calls>=4)return [row];
    if(scenario==='redacted')return [{...row,bssid:''}];
    const opts={changed:{change:true},route:{path:'unverified'},away:{rows:[],link:'radio-off'},
     ambiguous:{rows:[station,{...station,interface:'en8'}]}};
    return observe(opts[scenario],monitor,signal);
   }};
  const readLink=runInNewContext(`(${read})`,ctx);
  const pending=ap.settleMacAP({timing,trace:()=>{},active:()=>true,until:20000,read:(stop,end)=>readLink(end,stop)});
  if(['changed','ambiguous'].includes(scenario)){
   await assert.rejects(pending,/conflict/);assert.equal(calls,1);
  }else if(scenario==='away'){
   assert.equal(await pending,away);assert.equal(calls,1);
  }else{
   assert.equal(await pending,row);assert.equal(calls,4);
   assert.deepEqual(events,Array(3).fill(scenario==='route'?'mac-ap-route':'mac-ap-radio'));
  }
 }
});
