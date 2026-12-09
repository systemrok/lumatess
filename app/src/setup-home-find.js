// Read-only home handoff. An announcement is a hint, never an identity proof.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {win32} from 'node:path';
import {networkInterfaces} from 'node:os';
import {isIPv4,createServer} from 'node:net';
import {createSocket} from 'node:dgram';
import {readWindowsWlan} from './setup-smart.js';
import {windowsAdapterKinds} from './lan-adapters.js';
import {readMacWifi,readMacNeighbor} from './setup-mac.js';
import {readWindowsNeighbor} from './setup-smart-completion.js';
import {homeAddress,usableMac,createAPCompletion,readDirectRoute} from './setup-ap-completion.js';
import {broadcastAddress,createScanBroadcastPacket,parseDeviceInfo,TITTLE_TCP_PORT,
  TITTLE_BROADCAST_PORT,TITTLE_DISCOVERY_REPLY_PORT} from './tittle-protocol.js';

const exec=promisify(execFile);
const guidRe=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const guid=s=>typeof s==='string' && guidRe.test(s) && s.length===36 ? s.toLowerCase() : null;
const uint=ip=>ip.split('.').reduce((v,b)=>v*256+Number(b),0);
const answer=(networkReady=false,devices=[])=>({networkReady,devices});
const limited=(rows,max)=>Array.isArray(rows) && rows.length<=max;
function allIPv4(){return Object.entries(networkInterfaces()).flatMap(([name,rows])=>(rows??[])
  .filter(r=>r.family==='IPv4').map(r=>({...r,interface:name})));}

// Native Wi-Fi supplies exact SSID bytes, but its records do not expose the AP
// sender GUID. Join to physical adapter metadata; a friendly name alone isn't proof.
async function stations(env,signal){
  if(env.platform==='darwin')return (await readMacWifi({binding:env.binding,hints:true,requireComplete:true,signal}))
    .map(r=>({...r,id:r.interface}));
  const system=win32.join(env.root,'System32'), ps=win32.join(system,'WindowsPowerShell','v1.0');
  const cmd="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ConvertTo-Json -Compress -InputObject @(Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object Name,HardwareInterface,InterfaceType,InterfaceGuid)";
  const [wlan,{stdout}]=await Promise.all([readWindowsWlan((exe,args,opts)=>env.run(exe,args,{...opts,signal})),
    env.run(win32.join(ps,'powershell.exe'),['-NoProfile','-NonInteractive','-Command',cmd],
      {signal,timeout:4000,maxBuffer:65536,windowsHide:true,env:{SystemRoot:env.root,WINDIR:env.root,PATH:system,PSModulePath:win32.join(ps,'Modules')}})]);
  const hw=JSON.parse(stdout);
  if(!limited(wlan,64)||!limited(hw,128))return [];
  return wlan.flatMap(r=>{
    const matches=hw.filter(a=>a.Name===r.interface);
    if(matches.length!==1 || windowsAdapterKinds(matches).get(r.interface)!=='Wi-Fi')return [];
    const adapterId=({InterfaceGuid:s})=>guid(typeof s==='string' && s.startsWith('{') && s.endsWith('}')?s.slice(1,-1):s);
    const id=adapterId(matches[0]);
    return id && hw.filter(a=>adapterId(a)===id).length===1?[{...r,id}]:[];
  });
}

// Reject aliases, locally owned peers, and any competing connected subnet (VPN,
// Ethernet or otherwise). Include internal IPv4 in this check, not just senders.
function linkFor(rows,station){
  if(!limited(rows,256))return null;
  const mine=rows.filter(r=>r.interface===station.interface);
  if(mine.length!==1)return null;
  const [{address,netmask,internal}]=mine;
  if(internal || !homeAddress(address) || !isIPv4(netmask) || (station.localIp!==undefined && station.localIp!==address))return null;
  const bits=(~uint(netmask))>>>0, base=(uint(address)&uint(netmask))>>>0;
  const prefix=address.startsWith('10.')?8:address.startsWith('172.')?12:16;
  if(bits<3 || bits>=2**(32-prefix) || (bits&(bits+1))!==0 || uint(address)===base || uint(address)===base+bits)return null;
  for(const other of rows){
    if(other===mine[0])continue;
    if(!isIPv4(other.address)||!isIPv4(other.netmask))return null;
    const mask=uint(other.netmask), size=(~mask)>>>0, start=(uint(other.address)&mask)>>>0;
    if((size&(size+1))!==0 || (start<=base+bits && start+size>=base))return null;
  }
  return {id:station.id,interface:station.interface,localIp:address,netmask,base,bits};
}
const same=(a,b)=>a && b && a.id===b.id && a.interface===b.interface && a.localIp===b.localIp && a.netmask===b.netmask;
const peer=(l,ip)=>homeAddress(ip) && ip!==l.localIp && uint(ip)>l.base && uint(ip)<l.base+l.bits;

// Read the existing neighbor cache of this interface only (never populate it by pinging).
// Cached IP/MAC pairs supply addresses to check, not device type, name, or proof.
async function cachedPeers(env,link,signal){
  const win=env.platform==='win32', opts={signal,windowsHide:true,timeout:1500,maxBuffer:32768};
  try{
    const {stdout}=win ? await env.run(win32.join(env.root,'System32','arp.exe'),['-a','-N',link.localIp],{...opts,env:{SystemRoot:env.root}})
      : await env.run('/usr/sbin/arp',['-an','-i',link.interface],{...opts,env:{LC_ALL:'C',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
    const lines=stdout.trim().split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    if(lines.length>258 || signal.aborted)return [];
    if(win && (/^Interface:\s*([\d.]+)\s+---\s+0x[\da-f]+$/i.exec(lines.shift())?.[1]!==link.localIp ||
      !/^Internet Address\s+Physical Address\s+Type$/i.test(lines.shift()) || lines.some(l=>/^Interface:/i.test(l))))return [];
    return lines.flatMap(l=>{
      const m=win?/^([\d.]+)\s+((?:[0-9a-f]{2}-){5}[0-9a-f]{2})\s+dynamic$/i.exec(l)
        :/^\? \(([\d.]+)\) at ((?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2}) on (\S+)(?: ifscope)? \[ethernet\]$/i.exec(l);
      if(!m || (!win && m[3]!==link.interface) || !peer(link,m[1]))return [];
      const identity=m[2].split(/[:-]/).map(s=>s.padStart(2,'0')).join(':').toLowerCase();
      return usableMac(identity)?[[m[1],identity]]:[];
    });
  }catch{return [];}
}

function candidateHints(link,expected,saved,neighbors,announcements){
  const entries=(limited(saved,2048)?saved:[]).filter(d=>homeAddress(d?.ipAddress) &&
    (d.macAddress==null || d.macAddress==='' || usableMac(d.macAddress)))
    .map(d=>[d.ipAddress,d.macAddress?.toLowerCase() || null]).filter(([,m])=>!expected || m===expected);
  const known=new Set(entries.map(([,m])=>m)), byIp=new Map(),byMac=new Map();
  const add=([a,m])=>{
    if(byIp.has(a) && byIp.get(a)!==m || m && byMac.has(m) && byMac.get(m)!==a)return false;
    byIp.set(a,m);if(m)byMac.set(m,a);return true;
  };
  // Only consider otherwise unknown cached peers when discovery was silent and
  // the whole batch is small. Never manufacture IPs or select by cache order.
  const relevant=neighbors.filter(([,m])=>expected?m===expected:known.has(m) || !announcements.length && neighbors.length<=8);
  if(!announcements.every(add) || !relevant.every(add))return null;
  const currentMac=new Set(byMac.keys()),currentIp=new Set(byIp.keys());
  const remaining=entries.filter(([a,m])=>peer(link,a) && !currentIp.has(a) && !currentMac.has(m));
  if(!remaining.every(add) || byIp.size>8)return null;
  return [...byIp];
}

// One directed discovery packet, no host sweeps. Both reply transports bind the
// verified source exclusively. Never enrich a discovery reply on another socket.
function discover(env,link,guard,signal,snapshot){
  return new Promise(resolve=>{
    let udp,server,sent=false,done=false,events=0,timer;
    const clients=new Set(), byIp=new Map(), byMac=new Set();
    const finish=(ok=false)=>{
      if(done)return;
      done=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
      for(const s of clients)s.destroy();
      try{udp?.close();}catch{} try{server?.close();}catch{}
      resolve(ok==='conflict'?null:ok?[...byIp.entries()]:[]);
    };
    const abort=()=>finish(false);
    const count=()=>{if(done)return false;if(++events<=64)return true;finish('conflict');return false;};
    function record(frame,source){
      if(done || !sent || !peer(link,source) || !Buffer.isBuffer(frame) || frame.length<16 || frame.length>96)return;
      const z=frame.indexOf(0,2);
      if(z<=2 || frame.length!==z+13 || frame.at(-2)!==13 || frame.at(-1)!==10)return;
      let info;try{info=parseDeviceInfo(frame);}catch{return;}
      const {ipAddress:ip,macAddress:mac}=info;
      if(ip!==source || !usableMac(mac))return;
      // Never truncate an overfull or conflicting batch to a plausible first hit.
      if(byIp.get(ip)===mac)return; // UDP and TCP may report the same cube.
      if(byIp.has(ip) || byMac.has(mac) || byIp.size>=8)return finish('conflict');
      byIp.set(ip,mac);byMac.add(mac);
    }
    function accept(s){
      s.on('error',()=>s.destroy());
      if(!count() || !sent || s.localAddress!==link.localIp || !peer(link,s.remoteAddress)){s.destroy();return;}
      const source=s.remoteAddress;clients.add(s);
      const buf=Buffer.alloc(96);let n=0,invalid=false;
      s.on('data',b=>{if(invalid || !count() || b.length>buf.length-n){invalid=true;s.destroy();return;}b.copy(buf,n);n+=b.length;});
      s.once('close',()=>clients.delete(s));
      s.once('end',()=>{if(!invalid)record(buf.subarray(0,n),source);s.destroy();});
    }
    function guarded(fn){return (...args)=>{if(done)return;try{if(signal.aborted || !guard().length)return abort();fn(...args);}catch{abort();}};}
    timer=setTimeout(abort,6500);signal.addEventListener('abort',abort,{once:true});
    try{
      if(signal.aborted || !guard().length)return abort();
      udp=env.makeUdp();udp.on('error',abort);
      udp.on('message',(b,r)=>{if(count() && r?.family==='IPv4')record(b,r.address);});
      server=env.makeServer(accept);server.on('error',abort);
      udp.bind({address:link.localIp,port:TITTLE_DISCOVERY_REPLY_PORT,exclusive:true},guarded(()=>{
        if(udp.address().address!==link.localIp || udp.address().port!==TITTLE_DISCOVERY_REPLY_PORT)return abort();
        server.listen({host:link.localIp,port:TITTLE_TCP_PORT,exclusive:true,backlog:8,signal},guarded(()=>{
          if(server.address()?.address!==link.localIp || server.address()?.port!==TITTLE_TCP_PORT)return abort();
          snapshot().then(guarded(current=>{
            if(!same(link,current))return abort();
            udp.setBroadcast(true);sent=true;
            const broadcast=broadcastAddress(link.localIp,link.netmask);
            udp.send(createScanBroadcastPacket(link.localIp),TITTLE_BROADCAST_PORT,broadcast,e=>{if(e)abort();});
            clearTimeout(timer);timer=setTimeout(()=>finish(true),Math.min(env.scanMs??1200,1200));
          }),abort);
        }));
      }));
    }catch{abort();}
  });
}

export function createHomeFinder(overrides={}){
  const env={platform:process.platform,root:process.env.SystemRoot,run:exec,list:allIPv4,
    makeUdp:()=>createSocket({type:'udp4',reuseAddr:false}),makeServer:createServer,...overrides};
  let busy=false;
  return async function findHomeDevices({ssid,ip,mac,signal,interfaceId,allowHomeRebind=false,saved=[]}={}){
    if(busy || !['win32','darwin'].includes(env.platform) || typeof ssid!=='string' || !ssid || ssid==='Tittle-AP' ||
      ssid.length>32 || Buffer.byteLength(ssid)>32 || /[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(ssid) ||
      (mac!=null && !usableMac(mac)) || (interfaceId!=null && !(env.platform==='win32'?guid(interfaceId):typeof interfaceId==='string' && /^[A-Za-z][A-Za-z0-9]{0,14}$/.test(interfaceId))) ||
      (signal!==undefined && !(signal instanceof AbortSignal)) || signal?.aborted)return answer();
    busy=true;
    const scope=new AbortController(), abort=()=>scope.abort(), live=()=>scope.signal.throwIfAborted();
    const budget=setTimeout(abort,Math.min(env.budgetMs??24000,24000));
    const stopped=new Promise(resolve=>scope.signal.addEventListener('abort',()=>resolve(answer()),{once:true}));
    signal?.addEventListener('abort',abort,{once:true});
    const ssid64=Buffer.from(ssid).toString('base64'),expected=mac?.toLowerCase();
    async function snapshot(signal=scope.signal){
      live();signal.throwIfAborted();const rows=await stations(env,signal);live();signal.throwIfAborted();
      const id=env.platform==='win32'?guid(interfaceId):interfaceId;
      const original=rows.filter(r=>!id || r.id===id);
      // Only the native handoff may move from an AP sender to a different,
      // positively identified home WLAN. The chosen link is pinned for this search.
      const eligible=allowHomeRebind && !original.some(r=>r.ssid64===ssid64)?rows:original;
      const hits=eligible.filter(r=>r.ssid64===ssid64);
      if(hits.length!==1 || eligible.some(r=>!r.ssid64))return null;
      const [r]=hits;
      if(rows.filter(o=>o.id===r.id || o.interface===r.interface).length!==1 || (env.platform==='win32' && !isIPv4(r.localIp)))return null;
      return linkFor(env.list(),r);
    }
    async function work(){
      const link=await snapshot();if(!link)return answer();
      const guardedList=()=>{live();const rows=env.list();return same(link,linkFor(rows,link))?rows:[];};
      const {verifyAPOnLan}=createAPCompletion({list:guardedList,makeSocket:env.makeSocket,verifyBudgetMs:15000,peerWaitMs:1500,
        // AP verification checks the route before connect, before the status write,
        // and after identity. Require the original association at those same gates.
        direct:async ctx=>{
          const [direct,current]=await Promise.all([(env.direct??readDirectRoute)(ctx),snapshot(ctx.signal)]);
          return direct===true && same(link,current);
        },neighbor:env.neighbor??(env.platform==='win32'?readWindowsNeighbor:ctx=>readMacNeighbor(ctx,{list:env.list,run:env.run,binding:env.binding}))});
      const verify=async address=>{
        if(!peer(link,address) || !guardedList().length)return null;
        const d=await verifyAPOnLan({ip:address,signal:scope.signal});live();
        return d;
      };
      const checked=new Map(), observed=new Map(),devices=[];
      // Check all or none of a bounded batch. Reuse only this search's live
      // observations, never a prior setup/choice or a name from the cache.
      async function inspect(hints){
        if(new Set([...checked.keys(),...hints.map(([a])=>a)]).size>8)return false;
        for(const [address,identity] of hints){
          if(!checked.has(address))checked.set(address,await verify(address));
          const d=checked.get(address);if(!d)continue;
          if(observed.has(d.mac) && observed.get(d.mac)!==address)return false;
          observed.set(d.mac,address);
          if(identity && d.mac!==identity){
            // A weaker hint must not readmit this contradictory IP in a later phase.
            if(devices.includes(d))return false;
            checked.set(address,null);continue;
          }
          if((!expected || d.mac===expected) && !devices.includes(d))devices.push(d);
        }
        return true;
      }
      if(peer(link,ip)){
        await inspect([[ip,expected]]);
        if(!same(link,await snapshot()))return answer();
        if(expected && devices.length)return answer(true,devices);
      }
      // Never broadcast across a large routed installation. A verified report
      // MAC may still be found directly on a large, unambiguous private link.
      const replies=link.bits<=1023?await discover(env,link,guardedList,scope.signal,snapshot):[];
      if(!replies)return answer(true); // Conflicting/overfull announcements, not a silent LAN.
      if(!same(link,await snapshot()))return answer();
      if(!await inspect(replies.filter(([,m])=>!expected || m===expected)))return answer(true);
      if(!devices.length || (!expected && saved.length)){
        const peers=await cachedPeers(env,link,scope.signal);
        const hints=candidateHints(link,expected,saved,peers,devices.map(d=>[d.ip,d.mac]));
        if(!same(link,await snapshot()))return answer();
        if(!hints || !await inspect(hints))return answer(true);
      }
      if(checked.size && !same(link,await snapshot()))return answer();
      return answer(true,devices);
    }
    try{return await Promise.race([work(),stopped]);}catch{return answer();}
    finally{clearTimeout(budget);signal?.removeEventListener('abort',abort);abort();busy=false;}
  };
}
export const findHomeDevices=createHomeFinder();
