import { isIPv4, createConnection } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { win32 } from 'node:path';
import { listIPv4Interfaces, createDeviceStatusPacket, parseDeviceStatus, TITTLE_TCP_PORT } from './tittle-protocol.js';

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

// The caller supplies a candidate only from its active, explicitly initiated
// Smart session. No endpoint or candidate field selects a port or resolver.
export function createSmartCompletion({port=TITTLE_TCP_PORT,budgetMs=5000,neighbor=readWindowsNeighbor}={}) {
  const sessions=new WeakMap();
  let active;
  return async function complete(candidate) {
    const {ip,localIp,mac,interface:name,signal}=candidate??{};
    if(!isIPv4(ip) || !isIPv4(localIp) || ip===localIp || !usableMac(mac) || typeof name!=='string' || !name ||
      (signal!==undefined && !(signal instanceof AbortSignal)) || signal?.aborted) return 'unverified';
    const key=JSON.stringify([ip,localIp,name,mac.toLowerCase()]);
    const previous=(signal && sessions.get(signal)) || active;
    if(previous) return previous.key===key && previous.signal===signal ? previous.result : 'unverified';
    const deadline=performance.now()+budgetMs;
    const lifetime=new AbortController();
    const context={ip,localIp,interface:name,signal:lifetime.signal};
    const expectedMac=mac.toLowerCase();
    const result=new Promise(resolve=>{
      let socket,expectedReply,settled=false,attempted=false;
      const timer=setTimeout(fail,budgetMs);
      signal?.addEventListener('abort',fail,{once:true});
      function finish(result) {
        if(settled) return;
        settled=true; clearTimeout(timer);signal?.removeEventListener('abort',fail);
        lifetime.abort(); socket?.destroy();resolve(result);
      }
      function fail() { finish(attempted?'unconfirmed':'unverified'); }
      function live() {
        if(signal?.aborted || performance.now()>=deadline) fail();
        return !settled;
      }
      async function identified() {
        const found=await neighbor(context);
        return live() && usableMac(found) && found.toLowerCase()===expectedMac;
      }
      function open(stopPhase) {
        if(!live()) return;
        const s=socket=createConnection({host:ip,port,localAddress:localIp,family:4});
        const cap=stopPhase?expectedReply.length:29;
        const frame=Buffer.alloc(cap);let length=0,sent=false;
        const failed=()=>{ if(s===socket) fail(); };
        s.on('error',failed);s.once('close',failed);
        s.once('connect',async()=>{
          try {
            if(!live() || s.localAddress!==localIp || s.remoteAddress!==ip) return fail();
            if(stopPhase && !await identified()) return fail();
            if(!live() || s.destroyed) return fail();
            sent=true;
            if(stopPhase) {
              attempted=true; // Even a write error cannot authorize a second attempt.
              s.write(Buffer.from([0x70,3,...localIp.split('.').map(Number),13,10]));
            } else s.write(createDeviceStatusPacket());
          } catch { fail(); }
        });
        s.on('data',async chunk=>{
          try {
            if(s!==socket || !live()) return;
            if(!sent || chunk.length>cap-length) return fail();
            chunk.copy(frame,length);length+=chunk.length;
            if(stopPhase) {
              if(!expectedReply.subarray(0,length).equals(frame.subarray(0,length))) return fail();
              if(length===cap) finish('confirmed');
              return;
            }
            if(length!==29 && !(length===27 && frame[25]===13 && frame[26]===10)) return;
            const full=frame.subarray(0,length);
            parseDeviceStatus(full); // Validate full status including UTF-8 and NUL before taking name bytes.
            expectedReply=Buffer.concat([Buffer.from([0x70,3]),full.subarray(6,full.indexOf(0,6)),
              Buffer.from([0]),Buffer.from(expectedMac.replaceAll(':',''),'hex'),Buffer.from([...ip.split('.').map(Number),13,10])]);
            socket=undefined;s.destroy();
            if(!await identified()) return fail();
            open(true);
          } catch { fail(); }
        });
      }
      try { open(false); } catch { fail(); }
    });
    active={key,signal,result};
    if(signal) sessions.set(signal,active); // A session's duplicate receipt is never a retry.
    try { return await result; } finally { active=undefined; }
  };
}
export const completeSmart=createSmartCompletion({neighbor:process.platform==='darwin'
  ? async ctx=>(await import('./setup-mac.js')).readMacNeighbor(ctx) : readWindowsNeighbor});
