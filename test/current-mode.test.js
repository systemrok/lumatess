import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {EventEmitter} from 'node:events';
import {createSetupNetworkLog} from '../app/src/network-log.js';
import * as proto from '../app/src/tittle-protocol.js';
import {createDeviceOperations} from '../app/src/rc-device.js';
const frame=(code,intensity=1)=>Buffer.from([0x70,5,code,intensity,...Array(code===16?3:9).fill(0),255,255,255,255,255,13,10]);
test('one fixed read on a new TCP connection; fragmentation, silence and a bare ACK',async t=>{
 const rx=[];let scenario='split';const peers=new Set();const server=net.createServer(s=>{peers.add(s);s.on('close',()=>peers.delete(s));s.on('error',()=>{});s.once('data',d=>{rx.push(d.toString('hex'));if(scenario==='split'){const b=frame(0x30);b[4]=13;b[5]=10;s.write(b.subarray(0,6));setTimeout(()=>s.end(b.subarray(6)),5);}else if(scenario==='ack')s.end(Buffer.from('00000d0a','hex'));});});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{for(const s of peers)s.destroy();await new Promise(r=>server.close(r));});
 const dial=opts=>{assert.equal(opts.port,9999);return net.createConnection({...opts,port:server.address().port});};
 assert.equal(typeof proto.readCurrentMode,'function');
 for(const [s,expect] of [['split','Clock'],['ack',null],['silence',null]]){scenario=s;assert.equal(await proto.readCurrentMode('127.0.0.1',150,dial),expect);}
 assert.deepEqual(rx,Array(3).fill('70050d0a'));
});
test('exact short reply ends a verified probe immediately and logs only its meaning',async()=>{
 const ip='10.1.0.23', exact=Buffer.from('700500ffffffffff0d0a','hex');
 const clock=Buffer.from('70053000000000001300042000ffffffffff0d0a','hex');
 const music=Buffer.from('700540000000000008cb05203fffffffffff0d0a','hex');
 const cases=[[[exact],true,null],[[exact.subarray(0,4),exact.subarray(4)],true,null],
   [[clock.subarray(0,10),clock.subarray(10)],false,'Clock'],[[music],false,'Music'],[[frame(16,0)],false,'Lamp (off)'],
   [[exact.subarray(0,9)],false,null],[[Buffer.from('700501ffffffffff0d0a','hex')],false,null],
   [[Buffer.from('700500fffffffffe0d0a','hex')],false,null],[[Buffer.concat([exact,Buffer.from([0])])],false,null]];
 for(const [parts,match,mode] of cases){
   const socket=new EventEmitter(), writes=[];let closed=false,ready;
   socket.destroy=()=>{closed=true;};socket.write=bytes=>writes.push(bytes.toString('hex'));
   const log=createSetupNetworkLog(),connected=new Promise(resolve=>{ready=resolve;});
   const info={ipAddress:ip,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:5};
   const ops=createDeviceOperations({probeTittle:async()=>info,readCurrentMode:host=>proto.readCurrentMode(host,5000,()=>{ready();return socket;})},undefined,async()=>null);
   const pending=log.run('/api/probe',()=>ops('/api/probe',{ip,includeCurrentMode:true}));
   await connected;socket.emit('connect');
   for(const part of parts){assert.equal(closed,false);socket.emit('data',part);}
   // Keep the peer open: a complete exact short frame must finish on data, not close or timeout.
   const closedOnData=closed;socket.emit('close');const {device}=await pending;
   if(match || mode)assert.equal(closedOnData,true);
   assert.equal(device.currentMode,mode);assert.equal(device.currentModeResult,match?'not-reported':undefined);
   const entries=log.snapshot().events.filter(e=>e.outcome==='Cube replied; current mode not reported');
   assert.equal(entries.length,match?1:0);if(match){assert.equal(entries[0].peer,ip);assert.equal(entries[0].firmware,'2.5');}
   assert.deepEqual(writes,['70050d0a']);assert.ok(!JSON.stringify(entries).includes(exact.toString('hex')));
 }
});
test('probe diagnostics retain validated replies on RC startup; malformed data is shape only',async()=>{
 let log=createSetupNetworkLog(undefined,()=>({}),{replyDiagnostics:false}); const clock=frame(48), short=Buffer.from('700500ffffffffff0d0a','hex');
 async function replay(parts,route='/api/probe'){
   const socket=new EventEmitter();socket.write=()=>{};socket.destroy=()=>{};
   const before=log.snapshot().events.length;
   const pending=log.run(route,()=>proto.readCurrentMode('127.0.0.1',500,()=>socket));
   socket.emit('connect');for(const part of parts)socket.emit('data',part);socket.emit('close');await pending;
   return log.snapshot().events.slice(before);
 }
 const music=Buffer.from('700540000000000008cb05203fffffffffff0d0a','hex');
 const record=Buffer.from('70052012340889abcdef00ff00ffffffffff0d0a','hex');
 for(const [b,expected] of [[music,{frameCount:0,frameInterval:0,presetId:2251,presetVersion:5,brightness:32,micSensitivity:63}],
   [record,{frameCount:0x1234,frameInterval:8,presetId:0x89abcdef,presetVersion:0,brightness:255}],
   [frame(16,0),{brightness:0}]]){
   const events=await replay([b.subarray(0,4),b.subarray(4)]);
   assert.deepEqual(events.filter(e=>e.modeFields).map(e=>e.modeFields),[expected]);assert.ok(events.every(e=>!e.replyHex));
 }
 assert.ok((await replay([short])).every(e=>!e.modeFields));
 const normal=await replay([clock]);assert.ok(normal.some(e=>e.outcome==='Current mode: Clock'));
 assert.ok(!JSON.stringify(normal).includes(clock.toString('hex')));assert.equal(log.snapshot().replyDiagnostics,false);
 log=createSetupNetworkLog(undefined,()=>({}));
 const enabled=false;
 assert.equal(log.snapshot().replyDiagnostics,enabled,'Raw replies must be disabled before Logs opens');
 for(const b of [clock,short,frame(16,0)])assert.deepEqual((await replay([b.subarray(0,4),b.subarray(4)])).flatMap(e=>e.replyHex?[e.replyHex]:[]),[]);
 for(const b of [Buffer.from('secret-token'),clock.subarray(0,-1),Buffer.concat([clock,Buffer.from('secret-token')]),frame(0x77)]){
  const events=await replay([b]);assert.equal(events.some(e=>e.bytes===b.length && typeof e.prefixMatched==='boolean' && typeof e.endsCRLF==='boolean'),enabled);
  assert.ok(events.every(e=>!e.replyHex && !e.modeFields));assert.ok(!JSON.stringify(events).includes('secret-token'));
 }
 assert.ok((await replay([clock],'/api/setup/start')).every(e=>!e.replyHex));
 assert.equal(log.setReplyDiagnostics,undefined,'no mutable diagnostic preference');
});
test('mode lookup is selection-only and optional after matching verified identity',async()=>{
 const ip='10.1.0.22',d={ipAddress:ip,name:'Cube',source:'device-info'};let response=d,checks=0;
 const call=createDeviceOperations({probeTittle:async()=>response,readCurrentMode:async target=>{assert.equal(target,ip);if(++checks===2)throw Error();return 'Music';}});
 const select={ip,includeCurrentMode:true};assert.equal((await call('/api/probe',{ip})).device.currentMode,undefined);assert.equal(checks,0);
 assert.equal((await call('/api/probe',select)).device.currentMode,'Music');assert.equal((await call('/api/probe',select)).device.currentMode,null);
 for(const invalid of [{...d,source:'manual-probe'},{...d,ipAddress:'10.1.0.23'}]){response=invalid;assert.equal((await call('/api/probe',select)).device.currentMode,undefined);}
 assert.equal(checks,2);
});
test('retail current-mode reply is separate from status, ACK and the selected controls',()=>{
 assert.equal(typeof proto.parseCurrentMode,'function');
 for(const [code,mode] of [[0x10,'Lamp'],[0x20,'Animation'],[0x30,'Clock'],[0x40,'Music'],[0x50,'Mood lighting'],[0x90,'Paint'],[0x77,null]])assert.equal(proto.parseCurrentMode(frame(code)),mode);
 assert.equal(proto.parseCurrentMode(frame(16,0)),'Lamp (off)');
 assert.equal(proto.parseCurrentMode(Buffer.from('70053000000000001300042000ffffffffff0d0a','hex')),'Clock');
 assert.equal(proto.parseCurrentMode(Buffer.from('700540000000000008cb05203fffffffffff0d0a','hex')),'Music');
 const bad=frame(48);bad[14]=0; const short=frame(16);short[2]=48;
 for(const b of [bad,short,Buffer.alloc(0),Buffer.from('00000d0a','hex'),frame(48).subarray(1),Buffer.from([0x70,8,...frame(48).subarray(2)]),frame(48).subarray(0,-1)])assert.equal(proto.parseCurrentMode(b),null);
});