import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {createSetupNetworkLog} from '../app/src/network-log.js';
import {EventEmitter} from 'node:events';
import dgram from 'node:dgram';
import {createStudioServer} from '../app/src/server.js';
import {scanForTittles, createLightPacket, sendTcpPacket} from '../app/src/tittle-protocol.js';

test('session start includes timestamped runtime and local adapter inventory without reading process environment',()=>{
 const log=createSetupNetworkLog(undefined,()=>({Ethernet:[{family:'IPv4',address:'192.0.2.3',cidr:'192.0.2.3/24',internal:false,mac:'secret-placeholder'}]}));
 const {startup}=log.snapshot();assert.ok(Array.isArray(startup));assert.equal(startup[0].operation,'Startup');assert.equal(startup[0].node,process.versions.node);assert.equal(startup[0].arch,process.arch);
 assert.ok(startup.some(r=>r.interface==='Ethernet' && r.address==='192.0.2.3'));assert.ok(startup.every(r=>Number.isFinite(Date.parse(r.time))));assert.ok(!JSON.stringify(startup).includes('secret-placeholder'));
});
test('real TCP write and reply are separately timestamped without retaining payloads',async t=>{
 const server=net.createServer(s=>s.once('data',()=>s.end('secret-reply')));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const log=createSetupNetworkLog();assert.equal(typeof log.run,'function');
 const reply=await log.run('/api/light',()=>sendTcpPacket('127.0.0.1',server.address().port,Buffer.from('secret-command')));
 assert.equal(reply.toString(),'secret-reply');const events=log.snapshot().events;assert.deepEqual(events.map(e=>e.direction),['send','receive']);assert.ok(events.every(e=>e.operation==='Lamp' && e.protocol==='TCP' && e.peer==='127.0.0.1' && e.port===server.address().port && Number.isFinite(Date.parse(e.time))));assert.ok(!JSON.stringify(events).includes('secret'));
});

// Neither the scan's broadcast nor its listeners touch the LAN.
test('Discover records the outgoing broadcast, both UDP listeners and the TCP callback independently',async t=>{
 const sockets=[];let accept;
 class UDP extends EventEmitter {
   bind(...args){queueMicrotask(args.at(-1));} close(){} setBroadcast(){}
   send(packet,port,address){
     assert.equal(address,'127.0.0.1');const frame=Buffer.from('700443756265000211223344557f0000010d0a','hex');
     for(const s of sockets)s.emit('message',frame,{address,port});
     const client=Object.assign(new EventEmitter(),{remoteAddress:address,remotePort:port});accept(client);client.emit('data',frame);client.emit('end');
   }
 }
 t.mock.method(dgram,'createSocket',()=>{const s=new UDP();sockets.push(s);return s;});
 t.mock.method(net,'createServer',fn=>{accept=fn;return Object.assign(new EventEmitter(),{listen(...args){queueMicrotask(args.at(-1));},close(){}});});
 t.mock.method(net,'createConnection',()=>{throw Error('no real socket');});
 const log=createSetupNetworkLog();await log.run('/api/scan',()=>scanForTittles({localIp:'127.0.0.1',targetIp:'127.0.0.1',timeoutMs:1}));
 assert.deepEqual(log.snapshot().events.map(e=>[e.operation,e.protocol,e.direction]),[
 ['Discover','UDP','send'],['Discover','UDP','receive'],['Discover','UDP','receive'],['Discover','TCP','receive']]);
});

test('desktop Logs endpoint shows a Lamp exchange from the HTTP action, not a manufactured UI event',async t=>{
 const peer=net.createServer(s=>s.once('data',()=>s.end(Buffer.from('000010000d0a','hex'))));await new Promise(r=>peer.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>peer.close(r)));
 const app=createStudioServer({desktopModes:true,desktopPlatform:'win32',authorizeClient:()=>true,setupOptions:{},
   deviceProtocol:{async sendLightCommand(ip,light){assert.equal(ip,'10.0.0.12');const result=await sendTcpPacket('127.0.0.1',peer.address().port,createLightPacket(light.red,light.green,light.blue,light.intensity));return {ok:true,responseHex:[...result].map(n=>n.toString(16).padStart(2,'0')).join(' ')};}}});
 await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(()=>{app.closeAllConnections();return new Promise(r=>app.close(r));});
 const base='http://127.0.0.1:'+app.address().port;const snap=async()=>{const r=await fetch(base+'/api/setup/network-log');assert.equal(r.status,200);return r.json();};
 assert.equal((await snap()).events.length,0);
 const res=await fetch(base+'/api/light',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({ip:'10.0.0.12',red:3,green:4,blue:5})});assert.equal(res.status,200);
 const logged=(await snap()).events.filter(e=>e.protocol);assert.deepEqual(logged.map(e=>[e.operation,e.direction,e.bytes]),[['Lamp','send',7],['Lamp','receive',6]]);
 assert.deepEqual((await snap()).events.filter(e=>e.protocol),logged);
 const rejected=await fetch(base+'/api/light',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({ip:'10.0.0.12',red:-1,green:4,blue:5})});assert.equal(rejected.status,400);
 const after=(await snap()).events;assert.equal(after.at(-1).operation,'Lamp');assert.equal(after.at(-1).direction,'local');assert.equal(after.at(-1).code,400);assert.deepEqual(after.filter(e=>e.protocol),logged);
});
