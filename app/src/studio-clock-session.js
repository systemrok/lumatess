import net from 'node:net';
import {TITTLE_TCP_PORT} from './tittle-protocol.js';

// Unlike tcpExchange (one connection per command), all replies here belong to
// this one mode selection. Never reconnect, consume queued replies, or retry.
export function openModeSession(host,deadline,connect=options=>net.createConnection(options)) {
  const socket=connect({host,port:TITTLE_TCP_PORT,family:4});
  let closed=false,waiting=null,last=null;
  function close(){
    if(closed)return;
    closed=true;socket.destroy();waiting?.reject(new Error('Mode session closed'));waiting=null;
  }
  socket.once('error',close);socket.once('end',close);socket.once('close',close);
  socket.on('data',part=>{
    if(!waiting)return close();
    waiting.received+=part.length;
    // Count a rejected overlength read, but never retain more than the frame limit.
    waiting.bytes=Buffer.concat([waiting.bytes,part],Math.min(waiting.received,waiting.max));
    if(waiting.received>waiting.max)return close();
    const {bytes,min,resolve}=waiting;
    if(bytes.length>=min && bytes.at(-2)===13 && bytes.at(-1)===10){waiting=null;resolve(bytes);}
  });
  // Caller owns the total deadline and closes this socket in its finally block,
  // including while connect is pending or a fragmented reply is incomplete.
  function exchange(packet){
    if(closed || waiting)throw Error('Mode session not available');
    return new Promise((resolve,reject)=>{
      const [min,max]=packet[0]===0x60?[27,29]:[0x34,0x41].includes(packet[0])?[4,7]:[6,6];
      const pending=last=waiting={packet,flushed:false,received:0,min,max,resolve,reject,bytes:Buffer.alloc(0)};
      const write=()=>{
        if(!closed && performance.now()<deadline)socket.write(packet,e=>{if(!e)pending.flushed=true;});
        else close();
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