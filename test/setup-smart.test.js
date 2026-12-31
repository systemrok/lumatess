import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createSetupSession, smartOperation } from '../app/src/setup-session.js';
import {createSetupNetworkLog} from '../app/src/network-log.js';
import * as smart from '../app/src/setup-smart.js';
import { encodeEsptouch } from '../app/src/studio-esptouch.js';

const opts = {interface:'test NIC',localIp:'192.168.1.5', bssid:'02:00:00:00:00:01', ssid:'Lab', password:'',confirmed:true};
const peer = '192.168.1.6';
const valid = Buffer.from([12,2,0,0,0,0,42,192,168,1,6]);
const rows = [{interface:'test NIC', address:opts.localIp, netmask:'255.255.255.0'},
  {interface:'other', address:'192.168.1.7', netmask:'255.255.255.0'}];
// Two matched 2.4 GHz stations; the second withholds both target hints.
const stations=[{interface:opts.interface,localIp:opts.localIp,band:'2.4',
  ssid64:Buffer.from(opts.ssid).toString('base64'),bssid:opts.bssid},
  {interface:rows[1].interface,localIp:rows[1].address,band:'2.4',ssid64:'',bssid:''}];
const detect=(platform='win32')=>smart.smartNetworks({platform,read:async()=>stations,list:()=>rows,readWired:null});
const inventory=await detect();
opts.choice=inventory.find(n=>n.interface===opts.interface && !n.blocked).choice;
// Direct transport tests supply the Finish gate normally owned by the session.
const wifi={...opts,wired:false,recheckRadio:async()=>true,
  beforeFinish:device=>device.ip===peer && device.mac==='02:00:00:00:00:2a'};
function fixture(overrides = {}) {
  let now = 0, id = 0;
  const timers = new Map(), wires = [], sockets = [], binds = [], settings = [];
  class Socket extends EventEmitter {
    bind(args, cb) { binds.push(args); queueMicrotask(cb); }
    close(cb) { this.closed = true; cb(); }
    setMulticastTTL(n) { settings.push(n); }
    setMulticastLoopback(on) { settings.push(on); }
    setMulticastInterface(ip) { settings.push(ip); }
    send(b, port, ip, cb) { wires.push([b.length, port, ip, b.every(x => x === 0x31), now]); queueMicrotask(cb); }
  }
  const runner = smart.createSmartRunner({platform:'win32', list:()=>rows, directRoute:async()=>true, completeSmart:async()=>'unverified',
    socket:()=>{ const s = new Socket(); sockets.push(s); return s; }, now:()=>now,
    later:(fn,ms)=>{ timers.set(++id,{fn, at:now+ms}); return id; }, clear:id=>timers.delete(id), ...overrides});
  async function advance(ms) {
    await turn(); const end = now+ms;
    for (;;) {
      const entry = [...timers].sort(([,a],[,b])=>a.at-b.at)[0];
      if (!entry || entry[1].at>end) break;
      now = entry[1].at; timers.delete(entry[0]); entry[1].fn(); await turn();
    }
    now=end;
  }
  const report = (packet=valid, ip=peer)=>sockets[0].emit('message',packet,{address:ip,family:'IPv4'});
  return {runner, advance, wires, sockets, binds, settings, report, timers};
}

test('Smart Setup records one event per datagram without carrying the credential-encoded lengths',async()=>{
  const log=createSetupNetworkLog('win32',()=>({})),f=fixture(),controller=new AbortController();
  const job=log.run('/api/setup/start',()=>f.runner({...opts,password:'credential-test-value',signal:controller.signal}));
  await f.advance(100);f.report();controller.abort();await assert.rejects(job,{code:'SMART_CANCELLED'});
  const {events}=log.snapshot();assert.ok(f.wires.length>1);assert.equal(events.filter(e=>e.direction==='send').length,f.wires.length);
  assert.equal(events.filter(e=>e.direction==='receive').length,1);assert.ok(events.every(e=>e.protocol==='UDP' && !('bytes' in e)));
  assert.ok(!JSON.stringify(events).includes('credential-test-value'));
});

test('Mac Wi-Fi sender uses the shared session and performs one bounded completion', async()=>{
  const net=await detect('darwin');
  assert.equal(net[0]?.interface,opts.interface);
  let attempts=0;const f=fixture({platform:'darwin',list:async()=>[rows[0]],allLocal:()=>rows,
    completeSmart:async args=>{
      attempts++;assert.equal(args.localIp,opts.localIp);assert.equal(await args.onLink(),true);
      assert.equal(args.beforeFinish(args),true);return 'confirmed';
    }});
  const pending=f.runner({...wifi,choice:net[0].choice});await f.advance(2400);
  const alias=Buffer.from(valid);alias[10]=7;f.report(alias,rows[1].address);await turn();assert.equal(attempts,0);
  f.report();f.report();await f.advance(2000);
  assert.deepEqual(await pending,{ip:peer,mac:'02:00:00:00:00:2a',completion:'confirmed'});assert.equal(attempts,1);
});

test('Windows transport pins both sockets and ends credential transmission before one completion attempt', async()=>{
  assert.equal(typeof smart.runSmart, 'function');
  const stages=[], attempts=[]; let payload,release;
  const f=fixture({encode:o=>(payload=encodeEsptouch(o)),completeSmart:args=>{
    attempts.push({args,txClosed:f.sockets[1].closed,rxClosed:!!f.sockets[0].closed,wiped:payload.data.every(n=>n===0)});
    return new Promise(r=>{release=r;});
  }});
  const result=f.runner({...wifi,onStage:s=>stages.push(s)});
  await f.advance(2400);
  assert.deepEqual(f.binds,[18266,0].map(port=>({address:opts.localIp,port,exclusive:true})));
  assert.deepEqual(new Set(f.settings), new Set([opts.localIp,1,false]));
  assert.ok(f.wires.every(([,port,ip,filled])=>port===7001 && /^234\.(\d+)\.\1\.\1$/.test(ip) && filled));
  assert.deepEqual(f.wires.slice(0,5).map(([size,,ip,,time])=>[size,ip,time]),[
    [515,'234.1.1.1',0],[514,'234.1.1.1',10],[513,'234.1.1.1',20],[512,'234.1.1.1',30],[515,'234.2.2.2',40]]);
  const data=encodeEsptouch(opts).data;
  assert.deepEqual(f.wires.slice(200,200+data.length).map(w=>w[0]), data);
  // Replay the queued datagram, not the independent radio watchdog.
  const queued=[...f.timers.values()].find(t=>t.at===2410).fn;
  const n=f.wires.length;
  f.report(); f.report(); queued();
  // Leave RX open for competing reports, but never restart the credential stream.
  await f.advance(1999);assert.equal(attempts.length,0);assert.equal(f.wires.length,n);
  await f.advance(1);assert.equal(attempts.length,1);
  const [{args,txClosed,rxClosed,wiped}]=attempts;
  assert.ok(txClosed && !rxClosed && wiped); assert.ok(args.signal instanceof AbortSignal && !args.signal.aborted);
  const {stopAt,onLink,confirmSmart,beforeFinish,trace,...address}=args;
  assert.equal(typeof trace,'function');
  assert.equal(stopAt,60000);assert.equal(await onLink(),true);
  assert.deepEqual({...address,signal:null},{ip:peer,mac:'02:00:00:00:00:2a',localIp:opts.localIp,interface:opts.interface,
    macPort:undefined,windowsWifi:true,windowsWired:false,signal:null});
  await assert.rejects(f.runner(opts),{code:'SMART_BUSY'});
  f.report(); queued();
  assert.equal(beforeFinish(address),true);assert.equal(beforeFinish(address),false);
  release('confirmed');
  assert.deepEqual(await result,{ip:peer,mac:'02:00:00:00:00:2a',completion:'confirmed'});
  assert.deepEqual(stages,['sending','attempted','reported','smart-inventory','smart-path',
    'smart-route-ok','smart-wifi-ok','smart-inventory-ok']);
  await f.advance(70000); assert.equal(f.wires.length,n); assert.equal(attempts.length,1);
  assert.ok(f.sockets.every(s=>s.closed)); assert.equal(f.timers.size,0);
});

test('a routed Windows peer fails the actual sender link guard despite unchanged inventory',async()=>{
  const checks=[];
  let direct;
  const f=fixture({directRoute:async ctx=>{checks.push(ctx);return false;},
    completeSmart:async args=>{direct=await args.onLink(args.signal);return 'unverified';}});
  const pending=f.runner(wifi);await f.advance(2400);f.report();await f.advance(2000);
  assert.deepEqual(await pending,{ip:peer,completion:'unverified'});
  assert.equal(direct,false);assert.equal(checks.length,1);
  const [{signal,...link}]=checks;
  assert.ok(signal instanceof AbortSignal && !signal.aborted);
  assert.deepEqual(link,{ip:peer,interface:opts.interface,localIp:opts.localIp,netmask:rows[0].netmask});
});

test('stale and malformed receipts never nominate a peer, even with the right marker',async()=>{
  const early=fixture(),earlyStages=[];
  const rejected=assert.rejects(early.runner({...wifi,onStage:s=>earlyStages.push(s)}),{code:'SMART_IO'});
  await early.advance(100);early.report();await rejected;
  assert.deepEqual(earlyStages,['sending','attempted','early-reply']);
  assert.ok(early.sockets.every(s=>s.closed));assert.equal(early.timers.size,0);

  const f=fixture(), stages=[];const task=f.runner({...wifi,onStage:s=>stages.push(s)});
  await f.advance(2400);
  f.report(Buffer.concat([valid,Buffer.alloc(1)])); f.report(valid.subarray(0,10));
  const wrong=Buffer.from(valid); wrong[0]++; f.report(wrong); f.report(valid,'192.168.1.8');
  for(const ip of ['192.168.1.0','192.168.1.255','192.168.2.6',opts.localIp,'192.168.1.7','127.0.0.1','224.0.0.1']) {
    const packet=Buffer.from(valid); Buffer.from(ip.split('.').map(Number)).copy(packet,7); f.report(packet,ip);
  }
  for(const bytes of [[0,0,0,0,0,0],[1,0,0,0,0,1],[255,255,255,255,255,255],[2,0,0,0,0,1]]) {
    const packet=Buffer.from(valid); Buffer.from(bytes).copy(packet,1); f.report(packet);
  }
  const n=f.wires.length;await f.advance(10);assert.ok(f.wires.length>n);
  assert.deepEqual(stages,['sending','attempted','bad-reply']);
  f.report(); f.report();await f.advance(2000);
  assert.deepEqual(await task,{ip:peer,completion:'unverified'});
});

async function sessionFixture(f) {
  let operation;
  const session=createSetupSession({smartOperation:()=>operation,smartNetworks:()=>detect(),runSmart:f.runner});
  const {networks}=await session.handle('smart-networks');
  async function start(input) {
    // Even a rejected body can consume its one-shot native intent.
    operation?.revoke();
    operation=smartOperation(performance.now()+60000);
    const job=await session.handle('start',{...input,operation:operation.id});
    await turn();assert.equal(f.sockets.length,0,'start must be delivered before binding');
    assert.equal(operation.deliver(performance.now()),true);
    return job;
  }
  return {session,networks,start};
}

test('manual session encodes the submitted details and binds the chosen 2.4 GHz sender without SSID or BSSID hints',async()=>{
  // A bare IP without a matching station is not a manual sender.
  assert.deepEqual(await smart.smartNetworks({platform:'win32',read:async()=>[],list:()=>rows,readWired:null}),[]);
  const f=fixture();
  const {session,networks,start}=await sessionFixture(f);
  const n=networks.find(n=>n.interface==='other');
  assert.equal(n.band,'2.4');assert.equal(n.ssid,'');assert.equal(n.bssid,'');
  const submitted={method:'smart',choice:n.choice,ssid:' Edited AP ',bssid:'02:AB:00:00:00:32',password:'synthetic-key',confirmed:true};
  const job=await start(submitted);await f.advance(3000);
  assert.ok(f.binds.length===2 && f.binds.every(b=>b.address===n.localIp));
  const data=encodeEsptouch({...submitted,localIp:n.localIp}).data;
  assert.deepEqual(f.wires.slice(200,200+data.length).map(w=>w[0]),data);
  assert.equal((await session.handle('cancel',job)).state,'cancelled');await turn();
  assert.ok(f.sockets.every(s=>s.closed));assert.equal(session.busy(),false);
});
for(const [outcome,state] of [['confirmed','completed'],['unconfirmed','completion-unconfirmed'],['unverified','reported'],['error','reported']]) {
  test(`authorized Smart session publishes ${state} for ${outcome}; polling and Done never repeat completion`, async()=>{
    let release,attempts=0;
    const f=fixture({completeSmart:async args=>{attempts++; await new Promise(r=>{release=r;});
      if(outcome==='error') throw Error('fixture-only');
      if(outcome!=='unverified'){
        const device={name:'Fixture',ip:args.ip,mac:args.mac,firmware:'2.10'};
        if(!await args.confirmSmart(device,args.signal) || !args.beforeFinish(device))return 'not-sent';
      }
      return outcome;}});
    const {session:s,networks,start}=await sessionFixture(f);
    const {choice}=networks.find(n=>n.interface===opts.interface);
    const input={method:'smart',choice,ssid:opts.ssid,bssid:opts.bssid,password:'fixture-only',confirmed:true};
    await assert.rejects(s.handle('start',input),{status:409});
    for(const delta of [{confirmed:false},{ip:peer},{mac:'02:00:00:00:00:2a'}])
      await assert.rejects(start({...input,...delta}),{status:400});
    assert.equal(f.sockets.length,0);
    const {id}=await start(input); await f.advance(3000); let late;
    f.sockets[1].send=(_b,_p,_ip,cb)=>{late=cb;}; await f.advance(10); assert.equal(typeof late,'function');
    const packet=Buffer.from(valid);packet[0]=encodeEsptouch({...opts,password:input.password}).marker;
    f.report(packet);f.report(packet);await f.advance(2000);assert.equal(attempts,1);assert.equal(s.busy(),true);
    await assert.rejects(s.handle('start',input),{status:409,message:'Another setup is in progress.'});
    assert.equal((await s.handle('status',{id})).state,'sending');
    await assert.rejects(s.handle('done',{id,ip:peer}),{status:404});
    let resends=0; f.sockets[1].send=()=>{resends++;}; late(); await f.advance(100); release(); await turn();
    const result=await s.handle('status',{id});
    assert.ok(result.message);
    // A completion is not a persisted device. Status reports only the send attempt and outcome.
    assert.deepEqual(result,{id,attempted:true,ip:peer,message:result.message,state});
    assert.deepEqual(await s.handle('status',{id}),result);
    assert.doesNotMatch(JSON.stringify(result),/fixture-only|02:00:00/i);
    assert.deepEqual(await s.handle('cancel',{id}),result);assert.equal(s.busy(),false);
    assert.equal(attempts,1);assert.equal(resends,0);
  });
}

test('invalid or ambiguous OS addresses and masks fail before opening either socket',async()=>{
  for(const [ip,mask,duplicate] of [
    [opts.localIp,'255.255.255.0',true],['198.51.100.7','255.255.255.0'],['127.0.0.1','255.0.0.0'],
    ['192.168.1.0','255.255.255.0'],['192.168.1.255','255.255.255.0'],[opts.localIp,'255.255.255.254'],
    [opts.localIp,'255.0.255.0'],[opts.localIp,'255.0.0.0']]) {
    const row={interface:opts.interface,address:ip,netmask:mask};const f=fixture({list:()=>duplicate?[row,row]:[row]});
    await assert.rejects(f.runner({...opts,localIp:ip}),{code:'SMART_ADAPTER'});assert.equal(f.sockets.length,0);
  }
});
test('stale choice, changed mask, renamed or removed adapter and forged source are rejected at transport',async()=>{
  for(const [now,request] of [[[],opts],[[{...rows[0],netmask:'255.255.255.128'}],opts],[[{...rows[0],interface:'New name'}],opts],
    [rows,{...opts,choice:'a'.repeat(64)}],[rows,{...opts,interface:'other',localIp:rows[1].address}],[rows,{...opts,localIp:'10.10.10.1'}]]) {
    const f=fixture({list:()=>now});await assert.rejects(f.runner(request),{code:'SMART_ADAPTER'});
    assert.equal(f.wires.length,0);assert.equal(f.sockets.length,0);
  }
});
test('TX stops after 45s, RX expires at 60s, no unicast or delayed resend',async()=>{
  const f=fixture(),task=assert.rejects(f.runner(opts),{code:'SMART_TIMEOUT'});
  await f.advance(45000);const n=f.wires.length; assert.ok(n>0 && n<=4500);
  assert.ok(f.wires.at(-1)[4]<45000); await f.advance(15000); await task;
  assert.equal(f.wires.length,n);assert.equal(f.timers.size,0);assert.ok(f.sockets.every(s=>s.closed));
});

test('abort is immediate during inventory or transmission; concurrent run cannot open sockets',async()=>{
  let release; const controller=new AbortController(), f=fixture({list:()=>new Promise(r=>{release=r;})});
  const task=f.runner({...opts,signal:controller.signal}); await assert.rejects(f.runner(opts),{code:'SMART_BUSY'});
  controller.abort(new Error('private marker')); await assert.rejects(task,{code:'SMART_CANCELLED',message:'Smart Config cancelled.'});
  release(rows); await turn(); assert.equal(f.sockets.length,0);
  const g=fixture(), running=new AbortController();const second=g.runner({...opts,signal:running.signal});
  await g.advance(2200);const n=g.wires.length;running.abort();await assert.rejects(second,{code:'SMART_CANCELLED'});
  g.report();await g.advance(90000);assert.equal(g.wires.length,n);assert.ok(g.sockets.every(s=>s.closed));
});

test('runner requires explicit Smart authorization before even looking up the sender',async()=>{
  let reads=0; const f=fixture({list:()=>{reads++;return [];}});
  for(const confirmed of [undefined,false,'true'])
    await assert.rejects(f.runner({...opts,confirmed}),{code:'SMART_INPUT'});
  assert.equal(reads,0); assert.equal(f.sockets.length,0);
});

test('a pre-cancelled send never creates a credential payload',async()=>{
  let encodes=0;
  const f=fixture({encode:o=>{encodes++;return encodeEsptouch(o);}});
  await assert.rejects(f.runner({...opts,signal:AbortSignal.abort()}),{code:'SMART_CANCELLED'});
  assert.equal(encodes,0); assert.equal(f.sockets.length,0);
});

test('abort between receipt and completion prevents the handoff',async()=>{
  const controller=new AbortController(); let attempts=0;
  const f=fixture({completeSmart:async()=>{attempts++;return 'confirmed';}});
  const task=f.runner({...wifi,signal:controller.signal});
  await f.advance(2400); f.report(); controller.abort();
  await assert.rejects(task,{code:'SMART_CANCELLED'}); assert.equal(attempts,0);
});

test('cancel or deadline aborts an in-flight completion and fences late success',async()=>{
  for(const interrupt of ['cancel','deadline']) {
    let signal,release,attempts=0; const controller=new AbortController();
    const f=fixture({completeSmart:args=>{
      attempts++;signal=args.signal;assert.equal(args.beforeFinish(args),true);
      return new Promise(r=>{release=r;});
    }});
    const task=f.runner({...wifi,signal:controller.signal});
    await f.advance(2400); f.report(); await f.advance(2000); const n=f.wires.length;
    if(interrupt==='cancel') controller.abort(); else await f.advance(60000);
    assert.equal(signal.aborted,true); await assert.rejects(f.runner(opts),{code:'SMART_BUSY'});
    release('confirmed');
    if(interrupt==='cancel') await assert.rejects(task,{code:'SMART_CANCELLED'});
    else assert.deepEqual(await task,{ip:peer,completion:'unverified'});
    await f.advance(90000); assert.equal(f.wires.length,n); assert.equal(attempts,1); assert.equal(f.timers.size,0);
  }
});

test('invalid requests and native socket errors expose only fixed public messages',async()=>{
  const f=fixture();
  for(const invalid of [{password:'short'},{bssid:'01:00:00:00:00:01'},{ssid:'\0'},{password:'synthetic\nkey'},{ssid:'target\r'},{signal:'noise'}])
    await assert.rejects(f.runner({...opts,...invalid}),{code:'SMART_INPUT',message:'Invalid Smart Config settings.'});
  assert.equal(f.sockets.length,0);
  const failed=f.runner(opts);await f.advance(10);f.sockets[1].emit('error',new Error('private marker'));
  await assert.rejects(failed,{code:'SMART_IO',message:'Smart Config transport failed.'});assert.ok(f.sockets.every(s=>s.closed));
  const other=f.runner(opts);await f.advance(10);f.sockets.at(-2).emit('error',Object.assign(new Error('private marker'),{code:'EADDRINUSE'}));
  await assert.rejects(other,{code:'SMART_PORT',message:'Smart Config result port is unavailable.'});
});

test('stage observer failures cannot disclose their errors or keep a session alive',async()=>{
  const f=fixture(),task=f.runner({...opts,onStage:async()=>{throw new Error('synthetic observer failure');}});
  await f.advance(2400); f.report(); await f.advance(2000);assert.deepEqual(await task,{ip:peer,completion:'unverified'});
  await turn(); assert.equal(f.timers.size,0);
});

test('cancelling pending binds or sends closes resources; late callbacks never restart TX',async()=>{
  for(const pending of ['rx','tx','send']) {
    const sockets=[];let resume,sends=0;
    class Held extends EventEmitter {
      bind({port}, cb) { if((port===18266 && pending==='rx') || (port===0 && pending==='tx')) resume=cb; else queueMicrotask(cb); }
      close(cb) { this.closed=true;cb(); }
      setMulticastInterface(){} setMulticastTTL(){} setMulticastLoopback(){}
      send(b,p,ip,cb){sends++;resume=cb;}
    }
    const f=fixture({socket:()=>{const s=new Held();sockets.push(s);return s;}});
    const a=new AbortController(), task=f.runner({...opts,signal:a.signal});await turn();
    a.abort();await assert.rejects(task,{code:'SMART_CANCELLED'}); const n=sends;
    resume();await f.advance(90000);assert.equal(sends,n);assert.ok(sockets.every(s=>s.closed));
    assert.equal(f.timers.size,0);
  }
});