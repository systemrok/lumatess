import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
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
