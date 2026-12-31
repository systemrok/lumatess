// Desktop only. The target and link come from the native transcript. Each step
// has its own source-bound socket. Lamp preflight and write share that socket.
import {Socket} from 'node:net';
import {once} from 'node:events';
import {tcpTraffic} from './network-log.js';
import {readDirectRoute} from './setup-ap-completion.js';
import {readMacNeighbor} from './setup-mac.js';
import {readWindowsNeighbor} from './setup-smart-completion.js';
import {captureTittleReads,createLightPacket,createDeviceStatusPacket,parseDeviceStatus,TITTLE_TCP_PORT,
  waitForStatus,statusDelayMs} from './tittle-protocol.js';

export function matchingStatus(device,status){
  return status?.name===device.name && status.firmwareVersionHigh===2 &&
    status.firmwareVersionLow===Number(device.firmwareVersionLabel.split('.')[1]) &&
    status.firmwareVersion===device.firmwareVersionLabel && status.firmwareVersionLabel===device.firmwareVersionLabel;
}
const long=Buffer.from('000010000d0a','hex'),short=Buffer.from('00000d0a','hex');
export function lampAck(frame,device,neighborVerified){
  if(frame.equals(long))return {ok:true,lightOutcome:'acknowledged',responseHex:'00 00 10 00 0d 0a'};
  if(frame.equals(short) && neighborVerified===true)return {ok:true,lightOutcome:'acknowledged',
    responseHex:'00 00 0d 0a',lightAckVerified:true,lightAckFirmware:device.firmwareVersionLabel};
  return null;
}

export async function exchange({device,link,deadline,signal,current,report,trace=()=>{}}){
  const {ipAddress:ip,macAddress:mac}=device;
  const {localIp,netmask,interface:name}=link;
  const context={ip,mac,localIp,netmask,interface:name,signal,...(link.macPort?{macPort:link.macPort}:{})};
  const neighbor=process.platform==='darwin'?readMacNeighbor:readWindowsNeighbor;
  const socket=new Socket();
  // This is the authorized, post-provisioning Probe or Lamp, never setup
  // traffic. Keep the original bounded reads until the link and frame pass.
  const receive=captureTittleReads('TCP');
  let pending,invalid=false,complete=false,log=tcpTraffic(socket,'status',ip,TITTLE_TCP_PORT);
  function stop(){
    invalid=true;socket.destroy();pending?.reject(Error('Incomplete reply.'));pending=null;
  }
  function live(){
    if(invalid || signal.aborted || performance.now()>=deadline || !current() || !link.current())throw Error();
  }
  function connected(){
    live();
    if(socket.destroyed || !socket.writable || socket.writableEnded || socket.readableEnded || socket.readableLength ||
       socket.localAddress!==localIp || socket.remoteAddress!==ip || socket.remotePort!==TITTLE_TCP_PORT)throw Error();
  }
  async function checkLink(verify){
    live();
    trace(verify?'handoff-link-check':'handoff-route-check');
    // These run concurrently. Record each result so a cutoff identifies which
    // OS query was still pending, without logging adapter data or late replies.
    const observed=async (task,ok,failed)=>{
      const result=await task;
      if(!invalid && !signal.aborted && performance.now()<deadline)trace(result===true?ok:failed);
      return result;
    };
    const [direct,associated]=await Promise.all([
      observed(readDirectRoute(context),'handoff-route-ok','bad-route'),
      verify?observed(link.associated(signal),'handoff-adapter-ok','handoff-adapter-failed'):true
    ]);
    live();
    if(direct!==true || associated!==true)throw Error();
    // Do not rely on an ARP result sampled before a slow OS radio lookup.
    if(verify){
      trace('handoff-neighbor-check');
      const address=await neighbor(context);
      live();
      if(address?.toLowerCase()!==mac){trace('bad-neighbor');throw Error();}
    }
  }
  // Reject unsolicited, overlong or malformed replies. Never treat an old
  // status frame or just the first byte of a reply as a command receipt.
  // A normal EOF after a full terminal frame is allowed while the OS checks
  // settle. EOF before Lamp on its status socket still forbids the write.
  const ended=()=>{if(!pending && complete)return;stop();};
  socket.on('error',stop).once('close',ended).once('end',ended);
  socket.on('data',part=>{
    log('receive',part.length);
    if(!pending || pending.data.length+part.length>(pending.lamp?6:29))return stop();
    pending.parts?.push(part);
    const frame=pending.data=Buffer.concat([pending.data,part]);
    if(pending.lamp){
      if(!long.subarray(0,frame.length).equals(frame) && !short.subarray(0,frame.length).equals(frame))return stop();
      if(!frame.equals(long) && !frame.equals(short))return;
    }else if(frame.length!==29 && !(frame.length===27 && frame.at(-2)===13 && frame.at(-1)===10))return;
    complete=pending.lamp || !report;
    pending.resolve({frame,parts:pending.parts});pending=null;
  });
  signal.addEventListener('abort',stop,{once:true});
  try{
    await checkLink(false);live();
    trace('handoff-connect');
    socket.connect({host:ip,port:TITTLE_TCP_PORT,localAddress:localIp,family:4});
    await once(socket,'connect',{signal});connected();
    do{
      await waitForStatus(ip,deadline,signal);
      await checkLink(true);connected();
    }while(statusDelayMs(ip));
    trace('handoff-status');
    const {frame,parts:statusParts}=await send(createDeviceStatusPacket(),false);
    const status=parseDeviceStatus(frame);
    if(!matchingStatus(device,status) || !frame.subarray(6,frame.indexOf(0,6)).equals(Buffer.from(device.name))){trace('identity-changed');throw Error();}
    trace('handoff-status-ok');
    await checkLink(true);live();
    statusParts?.forEach(receive);
    if(!report)return {ok:true,setupVerified:true,device:{...device,...status,source:'device-status'}};
    connected();
    log=tcpTraffic(socket,'command',ip,TITTLE_TCP_PORT);
    const {frame:reply,parts:lampParts}=await send(createLightPacket(0,255,0,32),true);
    // A short ACK carries no opcode. Re-read the scoped neighbor and route.
    if(reply.equals(short))await checkLink(true);
    live();
    const result=lampAck(reply,device,true);
    if(result)lampParts?.forEach(receive);
    return result;
  }finally{signal.removeEventListener('abort',stop);socket.destroy();}

  function send(packet,lamp){
    return new Promise((resolve,reject)=>{
      connected();
      pending={lamp,resolve,reject,data:Buffer.alloc(0),parts:receive?[]:null};
      if(lamp){report('unknown');trace('lamp-write');}
      socket.write(packet,error=>{if(error)stop();else if(lamp)report('sent-unverified');});
      log('send',packet.length);
    });
  }
}
