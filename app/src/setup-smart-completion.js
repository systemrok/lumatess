import {tcpTraffic} from './network-log.js';
import { isIPv4, createConnection } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { win32 } from 'node:path';
import { listIPv4Interfaces, createDeviceStatusPacket, parseDeviceStatus, TITTLE_TCP_PORT, waitForStatus } from './tittle-protocol.js';

function usableMac(mac) {
  return typeof mac==='string' && mac.length===17 && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac) &&
    mac!=='00:00:00:00:00:00' && !(parseInt(mac.slice(0,2),16)&1);
}

// Parse only `arp.exe -a <peer> -N <local>` output, not an unscoped inventory.
// Unknown/localized entry types fail closed; static mappings are not observations.
export function scopedNeighborMac(text,ip,localIp) {
  if(!isIPv4(ip) || !isIPv4(localIp) || typeof text!=='string' || text.length>16384) return null;
  const lines=text.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const scope=/^Interface:\s*([\d.]+)\s+---\s+0x[\da-f]+$/i.exec(lines[0]);
  if(!scope || scope[1]!==localIp || lines.length!==3 || !/^Internet Address\s+Physical Address\s+Type$/i.test(lines[1])) return null;
  const [peer,address,type,...extra]=lines[2].split(/\s+/);
  if(!/^(?:[\da-f]{2}-){5}[\da-f]{2}$/i.test(address)) return null;
  const mac=address?.replaceAll('-',':').toLowerCase();
  return peer===ip && type==='dynamic' && !extra.length && usableMac(mac) ? mac : null;
}

const exec=promisify(execFile);
export async function readWindowsNeighbor({ip,localIp,interface:name,signal},
  {root=process.env.SystemRoot,list=listIPv4Interfaces,run=exec}={}) {
  const ownsAddress=()=>{
    const matches=list().filter(iface=>iface.address===localIp);
    return matches.length===1 && matches[0].interface===name;
  };
  try {
    if(!isIPv4(ip) || !isIPv4(localIp) || !name || signal?.aborted || !win32.isAbsolute(root) || !ownsAddress()) return null;
    const {stdout}=await run(win32.join(root,'System32','arp.exe'),['-a',ip,'-N',localIp],
      {signal,windowsHide:true,timeout:1500,maxBuffer:16384,env:{SystemRoot:root}});
    return !signal?.aborted && ownsAddress() ? scopedNeighborMac(stdout,ip,localIp) : null;
  } catch { return null; }
}

// Construct only for the first independently identified peer. A failed comparison
// also spends the decision: it must never become valid for a later peer.
export function finishPermit({name,mac,ip,firmware},deadline,signal) {
  let spent=false;
  return (fresh,now)=>{
    if(spent)return false;
    spent=true;
    return !signal.aborted && Number.isFinite(now) && now<deadline && fresh?.name===name &&
      fresh.mac===mac && fresh.ip===ip && fresh.firmware===firmware;
  };
}

// The pinned 2.10 reply builder emits an identity frame, not a generic ACK.
// expected is built locally from the already matched peer. Compare bytes, not
// characters or delimiters (both NUL and CR/LF can occur inside an address).
export function compareSmartFinish(received,expected) {
  if(!Buffer.isBuffer(received) || !Buffer.isBuffer(expected) || expected.length<16 ||
     expected[0]!==0x70 || expected[1]!==3 || expected.indexOf(0,2)!==expected.length-13 ||
     expected.at(-2)!==13 || expected.at(-1)!==10)return 'smart-reply-header';
  const end=expected.length;
  if(received.length>end)return 'smart-reply-extra';
  for(let i=0;i<received.length;i++){
    if(received[i]===expected[i])continue;
    if(i<2)return 'smart-reply-header';
    if(i<end-13)return 'smart-reply-name';
    if(i===end-13)return 'smart-reply-separator';
    if(i<end-6)return 'smart-reply-mac';
    if(i<end-2)return 'smart-reply-ip';
    return 'smart-reply-terminator';
  }
  return received.length===end?'confirmed':'pending';
}

// The caller supplies a candidate only from its active, explicitly initiated
// Smart session. No endpoint or candidate field selects a port or resolver.
export function createSmartCompletion(options={}) {
  const {port=TITTLE_TCP_PORT,neighbor=readWindowsNeighbor}=options;
  const initialMs=options.budgetMs??10000;
  const sessions=new WeakMap();
  let active;
  return async function complete(candidate) {
    const {ip,localIp,mac,interface:name,signal,confirmSmart,beforeFinish,onLink,stopAt,trace=()=>{}}=candidate??{};
    if(!isIPv4(ip) || !isIPv4(localIp) || ip===localIp || !usableMac(mac) || mac==='02:00:00:00:00:00' ||
      typeof name!=='string' || !name || !(signal instanceof AbortSignal) || signal.aborted ||
      !Number.isFinite(stopAt) || stopAt<=performance.now() || typeof confirmSmart!=='function' ||
      typeof beforeFinish!=='function' || typeof onLink!=='function') return 'unverified';
    const key=JSON.stringify([ip,localIp,name,mac.toLowerCase()]);
    // Both Windows paths recheck the sender and route three times after
    // the first proof. These checks share the window with the Finish reply.
    const windowsSender=candidate.windowsWifi===true || candidate.windowsWired===true;
    const budgetMs=options.budgetMs??(windowsSender?10000:5000);
    const previous=sessions.get(signal) || active;
    if(previous) return previous.key===key && previous.signal===signal ? previous.result : 'unverified';
    const lifetime=new AbortController();
    const context={ip,localIp,interface:name,signal:lifetime.signal,...(candidate.macPort?{macPort:candidate.macPort}:{})};
    const expectedMac=mac.toLowerCase();
    const result=new Promise(resolve=>{
      let socket,expectedReply,first,firstReply,fresh,permit,deadline,timer;
      let settled=false,attempted=false,reconnected=false,connectTimer;
      signal.addEventListener('abort',fail,{once:true});
      function bound(end){
        clearTimeout(timer);deadline=end;
        timer=setTimeout(expire,Math.max(0,Math.ceil(end-performance.now())));
      }
      function finish(result) {
        if(settled) return;
        settled=true;clearTimeout(timer);clearTimeout(connectTimer);signal.removeEventListener('abort',fail);
        lifetime.abort();socket?.destroy();resolve(result);
      }
      function fail() { finish(attempted?'unconfirmed':first?'not-sent':'unverified'); }
      function expire(){
        if(settled)return;
        trace(attempted?'smart-reply-timeout':'verification-timeout');
        fail();
      }
      function live() {
        if(signal.aborted)fail();
        else if(performance.now()>=deadline)expire();
        return !settled;
      }
      async function identified() {
        trace('smart-neighbor');
        const found=await neighbor(context);
        if(!live())return false;
        if(!usableMac(found) || found.toLowerCase()!==expectedMac){trace('bad-neighbor');return false;}
        trace('smart-link');
        return await onLink(lifetime.signal)===true && live();
      }
      function open(stopPhase) {
        if(!live()) return;
        trace(stopPhase?'smart-finish-connect':'smart-connect');
        const s=socket=createConnection({host:ip,port,localAddress:localIp,family:4});
        const log=tcpTraffic(s,stopPhase?'setup finish':'setup verification',ip,port);
        const cap=stopPhase?expectedReply.length:29;
        const frame=Buffer.alloc(cap);let length=0,sent=false;
        // Only retire a stalled first connect, never a connected socket, a status
        // write, or a socket with even one unsolicited byte. Keep the outer clock.
        const initial=!stopPhase && !first && !reconnected;
        let connected=false;
        function retryConnect(){
          if(s!==socket || !live())return;
          if(!initial || connected || sent || length || s.readableLength || deadline-performance.now()<2500)return fail();
          reconnected=true;socket=undefined;clearTimeout(connectTimer);s.destroy();
          trace('smart-connect-retry');
          connectTimer=setTimeout(async()=>{
            try {
              if(!live())return;
              trace('smart-retry-link');
              const verified=await onLink(lifetime.signal);
              if(!live())return;
              if(verified!==true){trace('smart-retry-denied');return fail();}
              open(false);
            } catch { fail(); }
          },500);
        }
        if(initial && deadline-performance.now()>=8500)connectTimer=setTimeout(retryConnect,4000);
        const failed=()=>{
          if(settled || s!==socket)return;
          if(stopPhase && attempted)trace(length?'smart-reply-partial':'smart-reply-missing');
          fail();
        };
        s.on('error',error=>{
          if(initial && !connected && ['ETIMEDOUT','EHOSTUNREACH','ECONNREFUSED'].includes(error?.code))retryConnect();
          else failed();
        });
        s.once('close',failed);
        s.once('connect',async()=>{
          if(s!==socket || !live())return;
          connected=true;clearTimeout(connectTimer);
          try {
            if(!live() || s.localAddress!==localIp || s.remoteAddress!==ip) return fail();
            if(!stopPhase){
              trace('smart-connected');
              await waitForStatus(ip,deadline,lifetime.signal);
            }
            if(stopPhase && !await identified()) return fail();
            const packet=stopPhase?Buffer.from([0x70,3,...localIp.split('.').map(Number),13,10]):createDeviceStatusPacket();
            if(!live() || s!==socket || s.destroyed || !s.writable || s.readableLength) return fail();
            if(stopPhase) {
              // Additional verification time must not extend the Finish reply wait.
              const replyBy=performance.now()+5000;
              if(replyBy<deadline)bound(replyBy);
              // No asynchronous boundary between spending the permit and the only write.
              if(!permit(fresh,performance.now()) || beforeFinish(first)!==true)return fail();
              attempted=true;
            }
            sent=true;s.write(packet);log('send',packet.length);
            trace(stopPhase?'smart-finish-wait':'smart-status-write');
          } catch { fail(); }
        });
        s.on('data',async chunk=>{
          if(s!==socket || !live())return;
          log('receive',chunk.length);
          try {
            if(!sent)return fail();
            if(chunk.length>cap-length){
              if(stopPhase)trace('smart-reply-extra');
              return fail();
            }
            chunk.copy(frame,length);length+=chunk.length;
            if(stopPhase) {
              const verdict=compareSmartFinish(frame.subarray(0,length),expectedReply);
              if(verdict==='pending')return;
              if(verdict!=='confirmed'){trace(verdict);return fail();}
              if(length===cap)finish('confirmed');
              return;
            }
            if(length!==29 && !(length===27 && frame[25]===13 && frame[26]===10))return;
            const full=frame.subarray(0,length);
            const status=parseDeviceStatus(full);
            trace('smart-status-received');
            const rawName=full.subarray(6,full.indexOf(0,6));
            if(!rawName.equals(Buffer.from(status.name)) || !['2.5','2.10'].includes(status.firmwareVersionLabel))return fail();
            expectedReply=Buffer.concat([Buffer.from([0x70,3]),rawName,Buffer.from([0]),
              Buffer.from(expectedMac.replaceAll(':',''),'hex'),Buffer.from([...ip.split('.').map(Number),13,10])]);
            socket=undefined;s.destroy();
            if(!await identified() || !live())return fail();
            fresh=Object.freeze({name:status.name,firmware:status.firmwareVersionLabel,ip,mac:expectedMac});
            if(!first){
              first=fresh;firstReply=expectedReply;
              // Do not keep a TCP connection open or extend the sender's deadline between reads.
              bound(stopAt);
              if(await confirmSmart(first,lifetime.signal)!==true || !live())return fail();
              bound(Math.min(stopAt,performance.now()+budgetMs));
              permit=finishPermit(first,deadline,lifetime.signal);
              if(await onLink(lifetime.signal)!==true || !live())return fail();
              open(false); // New status and independent neighbor proof before finish.
              return;
            }
            if(!firstReply.equals(expectedReply) || first.firmware!==fresh.firmware){trace('identity-changed');return fail();}
            open(true);
          } catch { fail(); }
        });
      }
      bound(Math.min(stopAt,performance.now()+initialMs));
      try {open(false);} catch {fail();}
    });
    active={key,signal,result};
    sessions.set(signal,active);
    try {return await result;} finally {active=undefined;}
  };
}
export const completeSmart=createSmartCompletion({neighbor:process.platform==='darwin'
  ? async ctx=>(await import('./setup-mac.js')).readMacNeighbor(ctx) : readWindowsNeighbor});