import {tcpTraffic} from './network-log.js';
import net from 'node:net';
import {TITTLE_TCP_PORT,captureTittleReads,releaseStatusReads,statusDelayMs,waitForStatus} from './tittle-protocol.js';

// Unlike tcpExchange (one connection per command), all replies here belong to
// this one mode selection. Never reconnect, consume queued replies, or retry.
export function openModeSession(host,deadline,connect=options=>net.createConnection(options)) {
  const socket=connect({host,port:TITTLE_TCP_PORT,family:4});
  const log=tcpTraffic(socket,'mode exchange',host,TITTLE_TCP_PORT);
  const receive=captureTittleReads('TCP'), preflight=[];
  let identified=false;
  let closed=false,waiting=null,last=null;
  function close(){
    if(closed)return;
    closed=true;socket.destroy();waiting?.reject(new Error('Mode session closed'));waiting=null;
  }
  socket.once('error',close);socket.once('end',close);socket.once('close',close);
  socket.on('data',part=>{
    if(identified)receive?.(part);
    log('receive',part.length);
    if(!waiting?.sent)return close();
    waiting.received+=part.length;
    // Count a rejected overlength read, but never retain more than the frame limit.
    waiting.bytes=Buffer.concat([waiting.bytes,part],Math.min(waiting.received,waiting.max));
    if(waiting.received>waiting.max)return close();
    const {bytes,min,resolve,shortWeatherAck}=waiting;
    const status=!identified && waiting.packet[0]===0x60;
    if(status)preflight.push(part);
    const shortWeatherFrame=shortWeatherAck && bytes.length===4 && bytes[0]===0 && bytes[1]===0;
    if((bytes.length>=min || shortWeatherFrame) && bytes.at(-2)===13 && bytes.at(-1)===10){
      if(status){identified=releaseStatusReads(receive,preflight,bytes);preflight.length=0;}
      waiting=null;resolve(bytes);
    }
  });
  // Caller owns the total deadline and closes this socket in its finally block,
  // including while connect is pending or a fragmented reply is incomplete.
  function exchange(packet,{shortWeatherAck=false,until=deadline,live=()=>true,expectOff=false}={}){
    const cutoff=Math.min(deadline,until);
    if(closed || waiting)throw Error('Mode session not available');
    return new Promise((resolve,reject)=>{
      // Music and Original verification require an exact record; CRLF may occur inside it.
      const [min,max]=packet[0]===0x70 && packet[1]===5?(expectOff?[14,14]:[20,20]):packet[0]===0x60?[27,29]:[0x34,0x41].includes(packet[0])?[4,7]:packet[0]===0x20?[6,7]:[6,6];
      const pending=last=waiting={packet,flushed:false,received:0,min,max,shortWeatherAck:shortWeatherAck && packet[0]===0xb0,resolve,reject,bytes:Buffer.alloc(0)};
      const write=()=>{
        if(closed || waiting!==pending || !live() || !(performance.now()<cutoff))return close();
        if(packet[0]===0x60 && statusDelayMs(host)){
          waitForStatus(host,cutoff).then(write,close);
          return;
        }
        log('send',packet.length);
        if(!live() || !(performance.now()<cutoff))return close();
        pending.sent=true;socket.write(packet,e=>{if(!e)pending.flushed=true;});
      };
      if(socket.connecting)socket.once('connect',write);else write();
    });
  }
  // Only a completed local write followed by silence is a missing final ACK.
  // Truncated replies and failed/never-started writes stay separate failures.
  const flushedWithoutReply=packet=>waiting?.packet===packet && waiting.flushed && !waiting.bytes.length;
  // Diagnostic only, including after timeout, close, or rejection. Never reuse a prior exchange.
  const receiptFor=packet=>last?.packet===packet?{flushed:last.flushed,received:last.received,prefix:Buffer.from(last.bytes)}:null;
  return {exchange,close,flushedWithoutReply,receiptFor};
}
// Retain the legacy clock-session test/API seam.
export {openModeSession as openClockSession};