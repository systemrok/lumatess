// Exercise the integrated desktop sender using only in-memory proof and transport.
import {createDesktopModes} from '../../../app/src/studio-mode-trial.js';
const ip='10.87.0.2';let packet;
const svc=createDesktopModes({neighbor:()=>{throw Error('mode sender consulted neighbor');},exchange:async(host,port,p)=>{
 if(host!==ip||port!==9999)throw Error('unexpected target');if(p[0]===0x60){const b=Buffer.alloc(27);b.set([0x60,2,5]);b[6]=84;b.set([13,10],25);return b;}
 packet=p.toString('hex');return Buffer.from([0,0,p[0],0,13,10]);}});
const {device:{modeSelection:selection}}=await svc.probe(ip,async()=>({device:{source:'device-status',ipAddress:ip,firmwareVersionHigh:2,firmwareVersionLow:5}}));
for(const [index,preset] of svc.list().presets.entries()){
 const args=index<7?{brightness:44,local:{year:2028,month:2,day:29,hour:23,minute:58,second:59}}:{intensity:44,sensitivity:53};
 packet=null;const r=await svc.start({ip,preset,selection,...args});if(!packet||!r.modeAckVerified)throw Error(preset);console.log(preset+' '+packet);
}
