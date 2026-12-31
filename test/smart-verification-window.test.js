// Smart TCP verification only. No credential sender, wizard, OS lookup or real sockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {createSmartCompletion} from '../app/src/setup-smart-completion.js';

function pending(t,{stopAt=60000,link=async()=>true,peer,windowsWifi=false,windowsWired=false}={}) {
  let now=0, linkChecks=0, forbidden=0;
  const timers=new Map(), sockets=[], writes=[], trace=[];
  const abort=new AbortController();
  const unexpected=()=>{forbidden++;throw Error('unexpected authority');};
  t.mock.method(performance,'now',()=>now);
  t.mock.method(globalThis,'setTimeout',(callback,ms)=>{
    const id=Symbol();timers.set(id,{at:now+ms,callback});return id;
  });
  t.mock.method(globalThis,'clearTimeout',id=>timers.delete(id));
  t.mock.method(net.Socket.prototype,'connect',unexpected);
  t.mock.method(net,'createConnection',opts=>{
    const s=Object.assign(new EventEmitter(),{opts,localAddress:opts.localAddress,remoteAddress:opts.host,
      destroyed:false,writable:true,readableLength:0,destroy(){this.destroyed=true;},
      write(packet){writes.push(packet.toString('hex'));return true;}});
    sockets.push(s);return s;
  });
  syncBuiltinESMExports();
  t.after(()=>{
    abort.abort();t.mock.restoreAll();syncBuiltinESMExports();
    assert.equal(forbidden,0);assert.ok(sockets.every(s=>s.destroyed));assert.equal(timers.size,0);
    if(!peer)assert.ok(writes.every(w=>w==='6001000d0a'));
  });
  const complete=createSmartCompletion({neighbor:peer?.neighbor??unexpected});
  const result=complete({ip:'192.0.2.10',localIp:'192.0.2.2',interface:'Test LAN',mac:'02:01:02:03:04:05',
    signal:abort.signal,stopAt,windowsWifi,windowsWired,confirmSmart:peer?.confirmSmart??unexpected,beforeFinish:peer?.beforeFinish??unexpected,
    onLink:async signal=>{linkChecks++;return link(signal);},trace:code=>trace.push(code)});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  async function at(ms){
    now=ms;
    for(const [id,task] of [...timers]) if(task.at<=now && timers.delete(id))task.callback();
    await flush();
  }
  return {at,flush,sockets,writes,trace,abort,result,checks:()=>linkChecks,expiry:()=>Math.max(...Array.from(timers.values(),x=>x.at))};
}

test('a stalled initial connection gets one fresh link-checked connection inside ten seconds',async t=>{
  const p=pending(t);
  assert.equal(p.expiry(),10000);
  await p.at(4000);assert.ok(p.sockets[0].destroyed);
  await p.at(4499);assert.equal(p.sockets.length,1);
  await p.at(4500);assert.equal(p.checks(),1);assert.equal(p.sockets.length,2);
  const [old,fresh]=p.sockets;assert.deepEqual(fresh.opts,old.opts);
  old.emit('connect');old.emit('close');old.emit('data',Buffer.alloc(3));await p.flush();
  assert.deepEqual(p.writes,[]);
  await p.at(6100);fresh.emit('connect');await p.flush();
  assert.deepEqual(p.writes,['6001000d0a']);assert.equal(p.expiry(),10000);
  await p.at(10000);assert.equal(await p.result,'unverified');assert.equal(p.sockets.length,2);
  assert.deepEqual(p.trace,['smart-connect','smart-connect-retry','smart-retry-link','smart-connect',
    'smart-connected','smart-status-write','verification-timeout']);
});

for(const code of ['ETIMEDOUT','EHOSTUNREACH','ECONNREFUSED'])test(`retry one pre-connect ${code}, never a second failure`,async t=>{
  const p=pending(t);await p.at(3400);
  const error=()=>Object.assign(Error('not for diagnostics'),{code});
  p.sockets[0].emit('error',error());p.sockets[0].emit('close');
  await p.at(3900);assert.equal(p.sockets.length,2);assert.equal(p.checks(),1);
  p.sockets[1].emit('error',error());await p.at(10000);
  assert.equal(await p.result,'unverified');assert.equal(p.sockets.length,2);
  assert.deepEqual(p.writes,[]);assert.ok(!p.trace.join(' ').includes('not for diagnostics'));
});
for (const event of ['silent-connected','partial','early-byte','buffered','denied','close','cancel','changed','late-route','abort-route','short','delayed']) {
  test(`never extend or reopen on ${event}`,async t=>{
    let release;
    const p=pending(t,{stopAt:event==='short'?6200:60000,link:()=>event==='changed'?false:new Promise(resolve=>{release=resolve;})});
    const s=p.sockets[0];
    if(event==='silent-connected' || event==='partial'){s.emit('connect');await p.flush();}
    if(event==='partial' || event==='early-byte')s.emit('data',Buffer.from([0x60]));
    if(event==='buffered')s.readableLength=1;
    if(event==='denied')s.emit('error',Object.assign(Error(),{code:'EACCES'}));
    if(event==='close')s.emit('close');
    if(event==='short')assert.equal(p.expiry(),6200);
    await p.at(event==='delayed'?10001:4000);
    if(event==='cancel')p.abort.abort();
    if(event!=='delayed')await p.at(4500);
    if(event==='abort-route')p.abort.abort();
    await p.at(10001);release?.(true);await p.flush();
    assert.equal(p.checks(),['changed','late-route','abort-route'].includes(event)?1:0);
    assert.equal(await p.result,'unverified');assert.equal(p.sockets.length,1);
    if(event==='changed')assert.equal(p.trace.at(-1),'smart-retry-denied');
    assert.equal(p.writes.length,['silent-connected','partial'].includes(event)?1:0);
  });
}

function identityFrames(){
  const mac='02:01:02:03:04:05',frame=Buffer.alloc(29);
  frame.set([0x60,2,10,0,1,8]);frame.write('Fixture',6);frame.set([13,10],27);
  const ack=Buffer.concat([Buffer.from([0x70,3]),Buffer.from('Fixture'),Buffer.from([0,2,1,2,3,4,5,192,0,2,10,13,10])]);
  return {mac,frame,ack};
}

// RC14 Ethernet took 4,973 ms to authorize Finish. A 65 ms reply (RC13)
// would arrive after the old shared five-second deadline.
for(const scenario of ['delayed reply','silent Finish','outer deadline','late link','changed link']){
 test(`B5-028: Windows Ethernet ${scenario}`,async t=>{
  const {mac,frame,ack}=identityFrames();
  const lastLink=Promise.withResolvers();
  let approvals=0;
  const peer={neighbor:async()=>mac,confirmSmart:()=>true,beforeFinish:()=>++approvals===1};
  const stopAt=scenario==='outer deadline'?5000:60000;
  const p=pending(t,{peer,windowsWired:true,stopAt,link:()=>p.checks()===4?lastLink.promise:true});
  for(const index of [0,1]){
    const s=p.sockets[index];s.emit('connect');await p.flush();s.emit('data',frame);await p.flush();
  }
  const finish=p.sockets[2];finish.emit('connect');await p.flush();
  assert.equal(approvals,0);
  assert.equal(p.expiry(),Math.min(10000,stopAt));
  await p.at(scenario==='late link'?10000:4973);
  lastLink.resolve(scenario!=='changed link');await p.flush();
  assert.equal(p.checks(),4);
  if(scenario==='late link' || scenario==='changed link'){
    assert.equal(await p.result,'not-sent');assert.equal(approvals,0);
    assert.deepEqual(p.writes,['6001000d0a','6001000d0a']);return;
  }
  assert.equal(approvals,1);
  if(scenario==='delayed reply'){
    await p.at(4973+65);finish.emit('data',ack);await p.flush();
    assert.equal(await p.result,'confirmed');
  }else{
    const cutoff=Math.min(4973+5000,stopAt);
    assert.equal(p.expiry(),cutoff);
    await p.at(cutoff);assert.equal(await p.result,'unconfirmed');
    assert.equal(p.trace.at(-1),'smart-reply-timeout');
    finish.emit('data',ack);await p.flush(); // Late bytes cannot revive the attempt.
    assert.equal(p.trace.at(-1),'smart-reply-timeout');
  }
  assert.deepEqual(p.writes,['6001000d0a','6001000d0a','7003c00002020d0a']);
 });
}

// B5-023: native RC12 timings, measured from the first verified identity.
// All reads and replies below are inert; no setup session or multicast sender.
for(const scenario of ['slow Windows Wi-Fi','normal deadline','outer deadline','equal cutoff','cancel',
                       'radio changed','neighbor changed','late reply','silent Finish']){
 test(`B5-023: ${scenario}`,async t=>{
  const {mac,frame,ack}=identityFrames();
  let approvals=0,neighbors=0;
  const links=[true,...Array.from({length:3},()=>Promise.withResolvers())];
  let index=0;
  const peer={neighbor:async()=>++neighbors===3 && scenario==='neighbor changed'?'02:01:02:03:04:06':mac,
   confirmSmart:()=>true,beforeFinish:()=>++approvals===1};
  const fast=scenario==='silent Finish';
  const p=pending(t,{peer,windowsWifi:scenario!=='normal deadline',stopAt:scenario==='outer deadline'?5100:60000,
   link:()=>{const next=links[index++];return next===true || next.promise;}});
  async function status(s){s.emit('connect');await p.flush();s.emit('data',frame);await p.flush();}
  await status(p.sockets[0]);
  await p.at(1928);links[1].resolve(true);await p.flush();
  await status(p.sockets[1]);
  await p.at(4038);links[2].resolve(true);await p.flush();
  await p.at(4154);p.sockets[2].emit('connect');await p.flush();
  assert.deepEqual(p.writes,['6001000d0a','6001000d0a']);assert.equal(approvals,0);
  if(scenario==='cancel')p.abort.abort();
  await p.at(fast?4400:scenario==='equal cutoff'?10000:6107);
  links[3].resolve(scenario!=='radio changed');await p.flush();
  if(['slow Windows Wi-Fi','late reply','silent Finish'].includes(scenario)){
   assert.equal(p.checks(),4);assert.equal(approvals,1);assert.equal(p.writes[2],'7003c00002020d0a');
   assert.equal(p.expiry(),fast?9400:10000);
   if(scenario!=='slow Windows Wi-Fi')await p.at(p.expiry());
   p.sockets[2].emit('data',ack);await p.flush();
   assert.equal(await p.result,scenario==='slow Windows Wi-Fi'?'confirmed':'unconfirmed');
   assert.equal(p.writes.length,3);
  }else{
   assert.equal(await p.result,'not-sent');assert.equal(approvals,0);assert.equal(p.writes.length,2);
  }
  assert.equal(neighbors,3);assert.equal(p.sockets.length,3);
 });
}
