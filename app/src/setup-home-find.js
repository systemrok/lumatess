// Read-only home handoff. An announcement is a hint, never an identity proof.
import {traffic, tcpTraffic} from './network-log.js';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as pause} from 'node:timers/promises';
import {win32} from 'node:path';
import {networkInterfaces} from 'node:os';
import {isIPv4,createServer} from 'node:net';
import {createSocket} from 'node:dgram';
import {readWindowsWlan,ssidHint,readWindowsEthernet,windowsWiredSenders,macWiredSender,macPortOf,checkWiredLink} from './setup-smart.js';
import {windowsAdapterKinds} from './lan-adapters.js';
import {readMacWifi,readMacNeighbor,listMacEthernetRows} from './setup-mac.js';
import {readWindowsNeighbor} from './setup-smart-completion.js';
import {homeAddress,usableMac,createAPCompletion,readDirectRoute} from './setup-ap-completion.js';
import {broadcastAddress,createScanBroadcastPacket,parseDeviceInfo,TITTLE_TCP_PORT,noteIdentityReply,
  TITTLE_BROADCAST_PORT,TITTLE_DISCOVERY_REPLY_PORT} from './tittle-protocol.js';

const exec=promisify(execFile);
const guidRe=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const guid=s=>typeof s==='string' && guidRe.test(s) && s.length===36 ? s.toLowerCase() : null;
const uint=ip=>ip.split('.').reduce((v,b)=>v*256+Number(b),0);
const answer=(networkReady=false,devices=[])=>({networkReady,devices});
const limited=(rows,max)=>Array.isArray(rows) && rows.length<=max;
function allIPv4(){return Object.entries(networkInterfaces()).flatMap(([name,rows])=>(rows??[])
  .filter(r=>r.family==='IPv4').map(r=>({...r,interface:name})));}

// A display suggestion, not a sender, target or verified home association.
export function homeSuggestion(rows){
  if(!Array.isArray(rows) || rows.length!==1 || !usableMac(rows[0]?.bssid))return '';
  const name=ssidHint(rows[0].ssid64);
  return name.trim() && !/^(?:Tittle-AP|<unknown ssid>)$/i.test(name) && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)?name:'';
}
// A read-only Windows AP readiness snapshot. Do not return sender choices, raw
// adapter identities or BSSIDs. A disconnected, powered radio is valid for AP.
export async function readWindowsAPEntry(signal,run=exec){
  let link='unavailable',denied=false;
  try{
    const rows=await readWindowsWlan((exe,args,opts)=>run(exe,args,{...opts,signal}),undefined,()=>{denied=true;},
      {powerOnly:true,onLink:value=>{if(['radio-off','disconnected','no-adapter','service-off','adapter-up'].includes(value))link=value;}});
    if(signal.aborted)throw Error();
    if(denied)return {link:'denied',readable:false,ssid:''};
    if(rows.some(row=>usableMac(row?.bssid)))return {link:'associated',readable:true,ssid:homeSuggestion(rows)};
  }catch{link='unavailable';}
  return {link,readable:false,ssid:''};
}
export async function readHomeSuggestion(signal){
  const rows=process.platform==='darwin'?await readMacWifi({hints:true,requireComplete:true,signal}):
    process.platform==='win32'?await readWindowsWlan((exe,args,opts)=>exec(exe,args,{...opts,signal}),
      undefined,undefined,{requireComplete:true}):[];
  return signal.aborted?'':homeSuggestion(rows);
}

// Native Wi-Fi supplies exact SSID bytes, but its records do not expose the AP
// sender GUID. Join to physical adapter metadata; a friendly name alone isn't proof.
async function stations(env,signal,trace,onSettling){
  if(env.platform==='darwin')return (await readMacWifi({binding:env.binding,hints:true,requireComplete:true,signal}))
    .map(r=>({...r,id:r.interface}));
  const system=win32.join(env.root,'System32'), ps=win32.join(system,'WindowsPowerShell','v1.0');
  const cmd="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); ConvertTo-Json -Compress -InputObject @(Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object Name,HardwareInterface,InterfaceType,InterfaceGuid)";
  const [wlan,{stdout}]=await Promise.all([readWindowsWlan(env.run,trace,undefined,{signal,onSettling}),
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
// Return only a native capability; never serialize the adapter or the radio.
// No namespace lookup, AP rebind or new subnet may replace the claimed link.
export function pinHandoffLink(station,ip,associated,list=allIPv4){
  const link=linkFor(list(),station);
  if(!link || !peer(link,ip))return null;
  return Object.freeze({interface:link.interface,localIp:link.localIp,netmask:link.netmask,
    current:()=>Boolean(same(link,linkFor(list(),station))),associated});
}
const same=(a,b)=>a && b && a.id===b.id && a.interface===b.interface && a.localIp===b.localIp && a.netmask===b.netmask;
const peer=(l,ip)=>homeAddress(ip) && ip!==l.localIp && uint(ip)>l.base && uint(ip)<l.base+l.bits;

// Compare the observed SoftAP and station addresses (ESP8266 esp_derive_mac).
// The local bit is the only permitted difference. Never select by name, order,
// a partial suffix or a sole responder. Only a live direct check can prove a peer.
export function matchHotspot(hotspot,rows,neighborsOnly=false){
  if(!usableMac(hotspot) || !limited(rows,neighborsOnly?258:8))return null;
  const ips=new Set(),macs=new Set();let found=null;
  for(const [ip,mac,name] of rows){
    if(!homeAddress(ip) || !usableMac(mac) || ips.has(ip) || macs.has(mac.toLowerCase()))return null;
    ips.add(ip);macs.add(mac.toLowerCase());
    const first=parseInt(mac.slice(0,2),16);
    if((first&2) || (first|2)!==parseInt(hotspot.slice(0,2),16) ||
       mac.slice(2).toLowerCase()!==hotspot.slice(2).toLowerCase())continue;
    if(found || (!neighborsOnly && (typeof name!=='string' || !name.trim() || Buffer.byteLength(name)>20 ||
       /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\ufffd]/u.test(name))))return null;
    found={ip,mac:mac.toLowerCase(),name};
  }
  return found;
}
const sameStation=(a,b)=>same(a,b) && a.bssid===b.bssid;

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

// One collection across AP retries: keep both listeners, evidence and caps.
// Ordinary searches still send once. Never enrich replies on another socket.
function discover(env,link,guard,signal,snapshot,recovery){
  return new Promise(resolve=>{
    const datagram=traffic('broadcast','UDP');
    let udp,server,sent=false,done=false,events=0,timer,round;
    let sends=0,replies=0,accepted=0;
    const rows=()=>[...byIp].map(([ip,mac])=>[ip,mac,names.get(ip)]);
    const clients=new Set(), byIp=new Map(), byMac=new Set(), names=new Map();
    const finish=(ok=false)=>{
      if(done)return;
      done=true;clearTimeout(timer);clearTimeout(round);signal.removeEventListener('abort',abort);
      if(recovery){
        recovery.trace('home-scan',{sends,replies,rejected:replies-accepted});
        if(ok!==true)recovery.trace(ok==='conflict'?'home-conflict':ok==='changed'?'home-changed':
          ok==='limit'?'home-scan-limit':'home-scan-error');
        else if(!accepted)recovery.trace(replies?'home-invalid-replies':'home-no-responses');
      }
      for(const s of clients)s.destroy();
      try{udp?.close();}catch{} try{server?.close();}catch{}
      resolve(ok===true?rows():recovery || ok==='conflict' || ok==='limit'?null:[]);
    };
    const abort=()=>finish(false);
    const count=()=>{if(done)return false;if(++events<=64)return true;finish('limit');return false;};
    function record(frame,source){
      if(done || !sent || !peer(link,source) || !Buffer.isBuffer(frame) || frame.length<16 || frame.length>96)return;
      const z=frame.indexOf(0,2);
      if(z<=2 || frame.length!==z+13 || frame.at(-2)!==13 || frame.at(-1)!==10)return;
      let info;try{info=parseDeviceInfo(frame);}catch{return;}
      const {ipAddress:ip,macAddress:mac}=info;
      if(ip!==source || !usableMac(mac))return;
      // Never truncate an overfull or conflicting batch to a plausible first hit.
      if(byIp.get(ip)===mac && names.get(ip)===info.name){accepted++;return;}
      if(byIp.has(ip) || byMac.has(mac))return finish('conflict');
      if(byIp.size>=8)return finish('limit');
      accepted++;
      noteIdentityReply(ip);
      byIp.set(ip,mac);byMac.add(mac);names.set(ip,info.name);
    }
    function accept(s){
      s.on('error',()=>s.destroy());
      if(!count()){s.destroy();return;}
      replies++;
      if(!sent || s.localAddress!==link.localIp || !peer(link,s.remoteAddress)){s.destroy();return;}
      const source=s.remoteAddress,log=tcpTraffic(s,'callback',source,s.remotePort);clients.add(s);
      const buf=Buffer.alloc(96);let n=0,invalid=false;
      s.on('data',b=>{log('receive',b.length);if(invalid || !count() || b.length>buf.length-n){invalid=true;s.destroy();return;}b.copy(buf,n);n+=b.length;});
      s.once('close',()=>clients.delete(s));
      s.once('end',()=>{if(!invalid)record(buf.subarray(0,n),source);s.destroy();});
    }
    function guarded(fn){return (...args)=>{if(done)return;try{if(signal.aborted || !guard().length)return finish('changed');fn(...args);}catch{abort();}};}
    timer=setTimeout(abort,6500);signal.addEventListener('abort',abort,{once:true});
    try{
      if(signal.aborted || !guard().length)return abort();
      udp=env.makeUdp();udp.on('error',abort);
      udp.on('message',(b,r)=>{datagram('receive',r?.address,r?.port,b.length);if(!count())return;replies++;if(r?.family==='IPv4')record(b,r.address);});
      server=env.makeServer(accept);server.on('error',abort);
      udp.bind({address:link.localIp,port:TITTLE_DISCOVERY_REPLY_PORT,exclusive:true},guarded(()=>{
        if(udp.address().address!==link.localIp || udp.address().port!==TITTLE_DISCOVERY_REPLY_PORT)return abort();
        server.listen({host:link.localIp,port:TITTLE_TCP_PORT,exclusive:true,backlog:8,signal},guarded(()=>{
          if(server.address()?.address!==link.localIp || server.address()?.port!==TITTLE_TCP_PORT)return abort();
          const broadcast=broadcastAddress(link.localIp,link.netmask);
          const packet=createScanBroadcastPacket(link.localIp);
          const send=guarded(()=>snapshot().then(guarded(current=>{
            if(!sameStation(link,current))return finish('changed');
            if(!sent)udp.setBroadcast(true);
            sent=true;sends++;
            datagram('send',broadcast,TITTLE_BROADCAST_PORT,packet.length);
            udp.send(packet,TITTLE_BROADCAST_PORT,broadcast,e=>{if(e)abort();});
            if(!recovery)clearTimeout(timer);
            round=setTimeout(guarded(()=>{
              if(recovery && !recovery.single && sends<3 && !matchHotspot(recovery.hotspot,rows()))send();
              else finish(true);
            }),Math.min(env.scanMs??1200,1200));
          }),abort));
          send();
        }));
      }));
    }catch{abort();}
  });
}

// The native port inventory and full IPv4 snapshot must describe the same
// link. A different adapter on an unrelated subnet is not a second route.
export function selectMacAPLink(rows,ports,interfaceId,ip,mac){
  if(!limited(rows,256) || !limited(ports,64) || !homeAddress(ip) || !usableMac(mac) ||
     typeof interfaceId!=='string' || !/^en\d+$/.test(interfaceId) ||
     rows.some(r=>r.mac?.toLowerCase()===mac.toLowerCase()))return null;
  const matches=[];
  for(const port of ports){
    const sender=macWiredSender(port);
    if(!sender || sender.interface===interfaceId)continue;
    const link=linkFor(rows,sender);
    if(link && link.netmask===port.netmask && peer(link,ip))matches.push({link,sender});
  }
  return matches.length===1?matches[0]:null;
}

export function sameMacAPLink(original,fresh){
  const key=macPortOf(original?.sender);
  return Boolean(typeof key==='string' && /^[a-f0-9]{64}$/.test(key) && key===macPortOf(fresh?.sender) &&
    same(original.link,fresh.link) && original.sender.choice===fresh.sender.choice);
}
function macWiredHome(env,ip,mac,interfaceId,signal,trace){
  const select=(rows,scope)=>{
    const ports=listMacEthernetRows({binding:env.binding,list:()=>rows,signal:scope});
    return selectMacAPLink(rows,ports,interfaceId,ip,mac);
  };
  const original=select(env.list(),signal);
  if(!original)return null;
  const {link,sender}=original;
  // The finder signal expires before save. Re-read the physical pin synchronously
  // inside the store guard as well as at each subsequent handoff check.
  const currentRows=()=>{
    const rows=env.list();
    return sameMacAPLink(original,select(rows))?rows:[];
  };
  trace('home-mac-ethernet',{interface:link.interface,localIp:link.localIp});
  return {link,macPort:macPortOf(sender),currentRows,associated:scope=>checkWiredLink(sender,scope,env)};
}

// With a report, select by the reported subnet. Without one, require exactly
// one eligible Private link; never fan out to multiple Ethernet adapters.
async function wiredHome(env,ip,interfaceId,signal,trace,discovery=false){
  try{
    const inventory=await readWindowsEthernet(env.run,signal);
    signal.throwIfAborted();
    const rows=env.list();
    if(!limited(rows,256))return null;
    const matches=[];
    for(const sender of windowsWiredSenders(rows,inventory,trace)){
      const adapter=inventory.find(a=>a?.Name===sender.interface);
      if(guid(adapter.Guid)===guid(interfaceId) || adapter.Gateway===ip)continue;
      const link=linkFor(rows,sender);
      if(link && (discovery || peer(link,ip)))matches.push({link,sender,adapter});
    }
    if(matches.length!==1)return null;
    const {link,sender,adapter}=matches[0];
    trace(discovery?'home-ethernet-discovery':'home-ethernet',{interface:link.interface,localIp:link.localIp});
    return {link,gateway:adapter.Gateway,localMac:adapter.Mac.replaceAll('-',':').toLowerCase(),
      associated:scope=>checkWiredLink(sender,scope,env)};
  }catch{trace('wired-lookup');return null;}
}

export function createHomeFinder(overrides={}){
  const env={platform:process.platform,root:process.env.SystemRoot,run:exec,list:allIPv4,
    now:()=>performance.now(),wait:(ms,signal)=>pause(ms,undefined,{signal}),
    makeUdp:()=>createSocket({type:'udp4',reuseAddr:false}),makeServer:createServer,...overrides};
  let busy=false;
  return async function findHomeDevices({ssid,ip,mac,hotspot,signal,interfaceId,allowHomeRebind=false,allowWired=false,allowWideDiscover=false,wiredDiscovery=false,reportOnly=false,saved=[],onVerifiedLink,wifiVisit,trace=()=>{}}={}){
    if(busy || !['win32','darwin'].includes(env.platform) || typeof ssid!=='string' || !ssid.trim() || ssid==='Tittle-AP' ||
      ssid.length>32 || Buffer.byteLength(ssid)>32 || /[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(ssid) ||
      (mac!=null && !usableMac(mac)) || (interfaceId!=null && !(env.platform==='win32'?guid(interfaceId):typeof interfaceId==='string' && /^[A-Za-z][A-Za-z0-9]{0,14}$/.test(interfaceId))) ||
      (signal!==undefined && !(signal instanceof AbortSignal)) || signal?.aborted)return answer();
    busy=true;
    const scope=new AbortController(), abort=()=>scope.abort(), live=()=>scope.signal.throwIfAborted();
    const budget=setTimeout(abort,Math.min(env.budgetMs??24000,24000));
    // A pinned Ethernet discovery or wide-network scan is terminal even on timeout.
    let linkCommitted=false;
    const stopped=new Promise(resolve=>scope.signal.addEventListener('abort',()=>resolve(answer(linkCommitted)),{once:true}));
    signal?.addEventListener('abort',abort,{once:true});
    const ssid64=Buffer.from(ssid).toString('base64'),expected=mac?.toLowerCase();
    let observedRadio=false;
    // Only the initial, protected return may wait. Never repeat discovery,
    // restore a lost pin or restart the 24 s search / 120 s visit deadlines.
    async function initialWifi(){
      const until=env.now()+10000;
      for(let attempt=0;attempt<=3;attempt++){
        live();
        if(!wifiVisit() || env.now()>=until)return [];
        let settling=false;
        const rows=await stations(env,scope.signal,trace,()=>{settling=true;});
        live();
        if(!wifiVisit())return [];
        if(!settling || rows.length || attempt===3 || env.now()+1000>=until)return rows;
        trace('home-wifi-wait');
        await env.wait(1000,scope.signal);
      }
    }
    async function snapshot(signal=scope.signal,initial=false){
      live();signal.throwIfAborted();
      const rows=initial ? await initialWifi() : await stations(env,signal,trace);
      live();signal.throwIfAborted();
      const id=env.platform==='win32'?guid(interfaceId):interfaceId;
      const original=rows.filter(r=>!id || r.id===id);
      // Only the native handoff may move from an AP sender to a different,
      // positively identified home WLAN. The chosen link is pinned for this search.
      const eligible=allowHomeRebind && !original.some(r=>r.ssid64===ssid64)?rows:original;
      const hits=eligible.filter(r=>r.ssid64===ssid64);
      if(hits.length!==1 || eligible.some(r=>!r.ssid64)){
        trace(!rows.length?'no-records':hits.length>1?'ambiguous-match':'home-mismatch');return null;
      }
      const [r]=hits;
      if(rows.filter(o=>o.id===r.id || o.interface===r.interface).length!==1 || (env.platform==='win32' && !isIPv4(r.localIp)))return null;
      const link=linkFor(env.list(),r);
      if(!link)trace('home-address');
      else if(!observedRadio){
        observedRadio=true;
        trace('home-radio',{interface:r.interface,localIp:link.localIp,ssid:Buffer.from(r.ssid64,'base64').toString('utf8'),bssid:r.bssid});
      }
      return link && {...link,bssid:r.bssid};
    }
    async function work(){
      const nativeWindows=env.platform==='win32' && allowHomeRebind===true && reportOnly===true &&
        guid(interfaceId) && typeof onVerifiedLink==='function';
      const nativeMac=env.platform==='darwin' && allowHomeRebind===true && reportOnly===true &&
        typeof onVerifiedLink==='function';
      let wired=null;
      if(wiredDiscovery!==false){
        // Continue grants one wired-only check. No link returns to the existing
        // Wi-Fi prompt, never an automatic search on a different interface.
        if(wiredDiscovery!==true || !nativeWindows || allowWired!==false || allowWideDiscover!==true ||
           ip!=null || mac!=null || !usableMac(hotspot) || !(parseInt(hotspot,16)&2) ||
           typeof wifiVisit!=='function' || !wifiVisit())return answer(true);
        wired=await wiredHome(env,undefined,interfaceId,scope.signal,trace,true);
        live();
        if(!wifiVisit())return answer(true);
        if(!wired){trace('home-ethernet-unavailable');return answer();}
        linkCommitted=true;
      }else if(nativeWindows && allowWired===true && expected && homeAddress(ip) && hotspot===undefined){
        wired=await wiredHome(env,ip,interfaceId,scope.signal,trace);
      }else if(nativeMac && allowWired===true && expected && homeAddress(ip) && hotspot===undefined){
        wired=macWiredHome(env,ip,expected,interfaceId,scope.signal,trace);
        // Once selected, a timeout or drift cannot reopen the Wi-Fi fallback.
        linkCommitted=Boolean(wired);
      }
      live();
      const waitForHome=env.platform==='win32' && reportOnly===true && allowHomeRebind===true && !allowWired &&
        guid(interfaceId) && usableMac(hotspot) && ip==null && mac==null && typeof wifiVisit==='function';
      const link=wired?.link ?? await snapshot(scope.signal,waitForHome);if(!link)return answer();
      const guardedList=()=>{
        live();if(wiredDiscovery && !wifiVisit())return [];
        const rows=wired?.currentRows?wired.currentRows():env.list();
        return same(link,linkFor(rows,link))?rows:[];
      };
      const {verifyAPOnLan}=createAPCompletion({list:guardedList,makeSocket:env.makeSocket,verifyBudgetMs:15000,peerWaitMs:1500,
        // Check the effective route and the same wired or Wi-Fi link before
        // connect, before the status write and after identity verification.
        direct:async ctx=>{
          if(wired?.macPort && ctx.mac && ctx.mac!==expected)return false;
          const route=wired?.macPort?{...ctx,mac:expected}:ctx;
          const [direct,current]=await Promise.all([(env.direct??readDirectRoute)(route),
            wired?wired.associated(ctx.signal):snapshot(ctx.signal)]);
          return direct===true && (wired?current===true:sameStation(link,current));
        },neighbor:ctx=>{
          const neighbor=env.neighbor??(env.platform==='win32'?readWindowsNeighbor:
            peer=>readMacNeighbor(peer,{list:env.list,run:env.run,binding:env.binding}));
          return neighbor(wired?.macPort?{...ctx,macPort:wired.macPort}:ctx);
        }});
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
      async function pin(address){
        const associated=wired?.associated ?? (async signal=>{
          const rows=await stations(env,signal);
          const hits=rows.filter(row=>row.id===link.id || row.interface===link.interface);
          return hits.length===1 && hits[0].ssid64===ssid64 && hits[0].bssid===link.bssid &&
            same(link,linkFor(env.list(),hits[0]));
        });
        const pinned=pinHandoffLink(link,address,associated,wired?.currentRows ?? env.list);
        if(!pinned || pinned.netmask!==link.netmask || !await associated(scope.signal))return false;
        live();
        if(wiredDiscovery && (!wifiVisit() || !pinned.current()))return false;
        if(wired?.macPort){
          if(!pinned.current())return false;
          onVerifiedLink(Object.freeze({...pinned,macPort:wired.macPort}));
        }else onVerifiedLink(pinned);
        return true;
      }
      if(hotspot!==undefined){
        if(ip!=null || mac!=null || !reportOnly || typeof onVerifiedLink!=='function' || !usableMac(hotspot) || (!wiredDiscovery && !usableMac(link.bssid)))return answer(true);
        // Only Wi-Fi can take the scoped-neighbor shortcut. Without an SSID
        // match, Ethernet always needs a fresh named announcement as well.
        const wide=link.bits>1023;
        const currentLink=async()=>{
          if(!wiredDiscovery)return snapshot();
          if(!guardedList().length || !await wired.associated(scope.signal))return null;
          return guardedList().length?link:null;
        };
        await pause(600,undefined,{signal:scope.signal});
        if(!sameStation(link,await currentLink())){trace('home-changed');return answer(true);}
        const neighbors=wide?await cachedPeers(env,link,scope.signal):[];
        const cached=wide?matchHotspot(hotspot,neighbors,true):null;
        let match=wiredDiscovery?null:cached;
        const useDiscovery=!wide || (!match && env.platform==='win32' && allowWideDiscover===true &&
          allowHomeRebind===true && guid(interfaceId) && !allowWired && (parseInt(hotspot,16)&2)!==0);
        if(useDiscovery){
          // Do not turn conflicting addresses for the expected station into a cache miss.
          if(wide && !cached && neighbors.some(row=>matchHotspot(hotspot,[row],true))){trace('home-conflict');return answer(true);}
          linkCommitted=wide || wiredDiscovery;
          const replies=await discover(env,link,guardedList,scope.signal,currentLink,{hotspot,trace,single:wide || wiredDiscovery});
          if(!replies || !replies.length)return answer(true);
          match=matchHotspot(hotspot,replies);
        }
        if(!sameStation(link,await currentLink())){trace('home-changed');return answer(true);}
        if(!match || (!wiredDiscovery && match.mac===link.bssid.toLowerCase())){
          trace('home-no-pair');return answer(true);
        }
        if(wiredDiscovery && (match.ip===wired.gateway || match.mac===wired.localMac ||
          neighbors.some(([address,identity])=>(address===match.ip)!==(identity===match.mac)))){
          trace('home-conflict');return answer(true);
        }
        const d=await verify(match.ip);
        if(!sameStation(link,await currentLink())){trace('home-changed');return answer(true);}
        if(!d || d.ip!==match.ip || d.mac!==match.mac || (useDiscovery && d.name!==match.name)){
          trace('home-identity-failed');return answer(true);
        }
        if(!await pin(match.ip)){trace('home-changed');return answer(true);}
        return {...answer(true,[d]),recovered:{ip:match.ip,mac:match.mac,name:d.name}};
      }
      // Report-only handoff never probes an incomplete hint or substitutes a
      // discovery candidate. The session also compares the exact reported name.
      if(reportOnly && (!expected || !peer(link,ip) || typeof onVerifiedLink!=='function'))return answer(true);
      if(peer(link,ip)){
        await inspect([[ip,expected]]);
        // Once verification starts, never switch adapters or fall back to a scan.
        if(!wired && !sameStation(link,await snapshot()))return answer();
        if(expected && devices.length){
          if(reportOnly && !await pin(ip))return answer(true);
          return answer(true,devices);
        }
      }
      if(reportOnly)return answer(true);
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
    try{return await Promise.race([work(),stopped]);}catch{return answer(linkCommitted);}
    finally{clearTimeout(budget);signal?.removeEventListener('abort',abort);abort();busy=false;}
  };
}
export const findHomeDevices=createHomeFinder();
