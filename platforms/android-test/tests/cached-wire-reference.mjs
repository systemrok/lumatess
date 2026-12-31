// Exercise the bundled sender with real source assets; only the peer is simulated.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createBundledModes} from '../../../app/src/studio-mode-trial.js';
const ip='10.87.0.2', status=Buffer.alloc(27);status.set([0x60,2,10]);status[6]=84;status.set([13,10],25);
let writes=[];
const svc=createBundledModes({connect:options=>{
  assert.deepEqual(options,{host:ip,port:9999,family:4});
  const socket=new EventEmitter();socket.destroy=()=>{};
  socket.write=(p,flushed)=>{
    writes.push(p);flushed();socket.emit('data',p[0]===0x60?status:Buffer.from([0,0,p[0],0,13,10]));
  };
  return socket;
}});
const {device:{modeSelection:selection}}=await svc.probe(ip,async()=>({device:{source:'device-status',ipAddress:ip,firmwareVersionHigh:2,firmwareVersionLow:10}}));
for(const [index,preset] of (await svc.list()).presets.entries()){
  const args=index<7?{brightness:44,local:{year:2028,month:2,day:29,hour:23,minute:58,second:59}}:{intensity:44,sensitivity:53};
  writes=[];const r=await svc.start({ip,preset,selection,...args});
  assert.deepEqual(writes.map(p=>p[0]),[0x60,index<7?0x34:0x41]);assert.equal(r.modeAckVerified,true);
  console.log(preset+' '+writes[1].toString('hex'));
}
