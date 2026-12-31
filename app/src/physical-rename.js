import net from 'node:net';
import {setTimeout as pause} from 'node:timers/promises';
import {captureTittleReads, createDeviceStatusPacket, parseDeviceStatus, parseDeviceInfo, TITTLE_TCP_PORT, noteIdentityReply, waitForStatus} from './tittle-protocol.js';
import {traffic} from './network-log.js';
import {DeviceError} from './rc-device.js';

// Retail Tittle 2.2.25: CommandUtils.onCreateSetDeviceNamePacket.
// Both tested versions returned 20 ASCII bytes plus NUL. The identity query has no IP payload.
const identityQuery=Buffer.from([0x70,3,13,10]);
const ack=Buffer.from([0,0,13,10]);
// Both versions can still be busy after replying to the identity query. Keep this
// verified socket quiet before writing. Reserve time for a fresh readback.
const quietMs=2000, ackMs=1000, settleMs=1700, totalMs=10000;
async function waitUntil(until,signal){
  while(performance.now()<until)await pause(Math.max(1,Math.ceil(until-performance.now())),undefined,{signal});
  signal.throwIfAborted();
}
function validate({ip,expectedMac,name,...extra}) {
  if(Object.keys(extra).length || !net.isIPv4(ip) || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip) ||
     typeof expectedMac!=='string' || !/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(expectedMac) ||
     expectedMac==='00:00:00:00:00:00' || (parseInt(expectedMac,16)&1))
    throw new DeviceError('Discover and select the Tittle before renaming it.');
  if(typeof name!=='string' || name.length<1 || name.length>20 || /[^\x20-\x7e]/.test(name) || name.trim()!==name)
    throw new DeviceError('Use 1–20 printable ASCII characters without leading or trailing spaces.');
}

// A single absolute deadline covers connect, fragmented reads, the one write
// and verification. Never let trickling bytes reset it or reopen the write.
async function session(connect,ip,signal,end,operation) {
  await waitForStatus(ip,end,signal);
  signal.throwIfAborted();
  const socket=connect({host:ip,port:TITTLE_TCP_PORT,family:4});
  // Keep bounded status and identity chunks private on each connection until both
  // match this MAC and IP. Only then expose reads, including an invalid ACK.
  const receive=captureTittleReads('TCP');
  const preflight=receive ? [] : null;
  let pending, verified=false;
  const logs={status:traffic('status','TCP'),info:traffic('device info','TCP'),command:traffic('command','TCP')};
  const record=(direction,length)=>pending?.log(direction,ip,TITTLE_TCP_PORT,length);
  async function verify(mac,firmware){
    const result=await identify(exchange,ip,mac,firmware);
    verified=true;
    if(receive)preflight.forEach(receive);
    return result;
  }
  const close=()=>{
    const request=pending;pending=null;
    socket.destroy();request?.reject(new Error('Incomplete Tittle reply'));
  };
  const abort=()=>{
    if(signal.reason?.name==='TimeoutError')record('timeout');
    close();
  };
  socket.on('error',()=>{record('error');close();}).once('close',close);
  function silent(){
    // Silence after a flushed write is not a negative ACK. Never accept a
    // partial response, a write error or an aborted request as silence.
    if(pending?.optional && pending.flushed && !pending.data.length && !signal.aborted){
      pending.resolve(null);pending=null;
    }
    close();
  }
  socket.once('end',silent);
  signal.addEventListener('abort',abort,{once:true});
  socket.on('data',part=>{
    record('receive',part.length);
    if(verified)receive?.(part);
    if(!pending || pending.data.length+part.length>pending.max)return close();
    if(!verified && part.length)preflight?.push(part);
    const data=pending.data=Buffer.concat([pending.data,part]);
    // The version byte of 2.10 is itself LF; don't parse by line endings.
    const nul=pending.variable ? data.indexOf(0,2) : -1;
    const length=pending.variable ? (nul<0 ? Infinity : nul+13) : pending.max;
    if(data.length>length)return close();
    if(data.length===length){const {resolve}=pending;pending=null;resolve(data);}
  });
  function exchange(frame,max,{variable=false,optional=false}={}){
    let timer;
    return new Promise((resolve,reject)=>{
      if(socket.destroyed || signal.aborted || pending)throw Error('Closed rename session');
      const log=optional ? logs.command : variable ? logs.info : logs.status;
      const request=pending={resolve,reject,data:Buffer.alloc(0),max,variable,optional,log};
      if(optional)timer=setTimeout(()=>{record('timeout');silent();},ackMs);
      record('send',frame.length);
      socket.write(frame,err=>{if(err){record('error');close();}else request.flushed=true;});
    }).finally(()=>clearTimeout(timer));
  }
  try{return await operation(exchange,verify);}finally{signal.removeEventListener('abort',abort);socket.destroy();}
}

async function identify(exchange,ip,mac,expectedFirmware) {
  const frame=await exchange(createDeviceStatusPacket(),29);
  const status=parseDeviceStatus(frame);
  const {firmwareVersionLabel}=status;
  if(!['2.5','2.10'].includes(firmwareVersionLabel))
    throw new DeviceError('Renaming requires Tittle firmware 2.5 or 2.10. No rename sent.',409);
  if(expectedFirmware!==undefined && firmwareVersionLabel!==expectedFirmware)throw Error('Firmware changed during rename');
  // A rename needs the full, zero-padded 21-byte field, not only the
  // name prefix accepted by inventory discovery.
  const field=Buffer.alloc(21);field.write(status.name);
  if(!frame.subarray(6,27).equals(field))throw Error('Invalid status name');
  const raw=await exchange(identityQuery,35,{variable:true});
  const device=parseDeviceInfo(raw,[0x70,3]);
  if(!raw.subarray(-2).equals(ack.subarray(-2)) || device.ipAddress!==ip || device.macAddress!==mac ||
     device.name!==status.name || !raw.subarray(2,-13).equals(Buffer.from(status.name)))
    throw new DeviceError('Tittle identity changed or could not be verified. No rename sent.',409);
  noteIdentityReply(ip);
  return {name:device.name,firmwareVersionLabel};
}

export function createPhysicalRename(connect=options=>net.createConnection(options)) {
  const busy=new Set();
  return async (body,cancel)=>{
    validate(body);
    const {ip,expectedMac,name}=body;
    if(busy.has(ip) || busy.has(expectedMac))throw new DeviceError('A rename is already in progress.',409);
    busy.add(ip);busy.add(expectedMac);
    let attempted=false,renameAck='not-needed',verifyAfter=0;
    try {
      const end=performance.now()+totalMs;
      const signal=AbortSignal.any([cancel,AbortSignal.timeout(totalMs)]);
      const prior=await session(connect,ip,signal,end,async (exchange,verify)=>{
        const current=await verify(expectedMac);
        if(current.name===name)return current; // Already verified. Do not immediately re-query a busy device.
        await waitUntil(performance.now()+quietMs,signal);
        if(end-performance.now()<settleMs+2000)throw Error('Insufficient time for verification');
        const command=Buffer.concat([Buffer.from([0x70,2]),Buffer.from(name,'ascii'),Buffer.from([0,13,10])]);
        verifyAfter=performance.now()+settleMs;
        attempted=true;
        const reply=await exchange(command,4,{optional:true});
        if(reply && !reply.equals(ack))throw Error('Unexpected rename acknowledgement');
        renameAck=reply?'received':'missing';
        return current;
      });
      await waitUntil(verifyAfter,signal);
      const confirmed=prior.name===name ? prior : await session(connect,ip,signal,end,
        (_,verify)=>verify(expectedMac,prior.firmwareVersionLabel));
      if(confirmed.name!==name)throw Error('Name readback mismatch');
      return {ok:true,verified:true,renameAck,device:{ipAddress:ip,macAddress:expectedMac,name:confirmed.name,firmwareVersionLabel:confirmed.firmwareVersionLabel}};
    } catch(e) {
      if(attempted)throw new DeviceError('Rename unconfirmed. Discover the Tittle again to check its name. No retry sent.',502);
      if(e instanceof DeviceError)throw e;
      throw new DeviceError('Could not verify this Tittle. No rename sent.',502);
    } finally {busy.delete(ip);busy.delete(expectedMac);}
  };
}
