import {tcpTraffic} from './network-log.js';
import {isIPv4, Socket} from 'node:net';
import {networkInterfaces} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {win32} from 'node:path';
import {createDeviceStatusPacket,parseDeviceStatus,TITTLE_TCP_PORT,waitForStatus,statusDelayMs} from './tittle-protocol.js';
import {readWindowsNeighbor} from './setup-smart-completion.js';
import {readMacNeighbor} from './setup-mac.js';

export function homeAddress(ip) {
  return isIPv4(ip) && ip !== '192.168.1.1' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}
export function usableMac(mac) {
  return typeof mac === 'string' && mac.length === 17 && /^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(mac) &&
    !(parseInt(mac.slice(0,2),16) & 1) && !['00:00:00:00:00:00','02:00:00:00:00:00'].includes(mac);
}

// Observe from socket creation: buffered or unsolicited bytes are not a FIN receipt.
const ACK = Buffer.from([0, 0, 13, 10]);
export function observeFinAck(socket,observeRead) {
  let armed = false, invalid = false, received = 0;
  const { promise, resolve } = Promise.withResolvers();
  const fail = () => { invalid = true; resolve(false); };
  socket.on('data', chunk => {
    observeRead?.('receive',chunk.length);
    if (!armed || !chunk.equals(ACK.subarray(received, received + chunk.length))) return fail();
    received += chunk.length;
    if (received === ACK.length) resolve(true);
  });
  for (const event of ['error', 'end', 'close']) socket.once(event, fail);
  return { arm() { if (invalid) throw new Error('Invalid FIN connection.'); armed = true; }, result: promise };
}

function allIPv4() {
  return Object.entries(networkInterfaces()).flatMap(([name,rows])=>(rows??[])
    .filter(r=>r.family==='IPv4').map(r=>({...r,interface:name})));
}
const uint = ip => ip.split('.').reduce((n,b)=>n*256+Number(b),0);
function selectLink(rows,ip) {
  if (!homeAddress(ip) || rows.some(r=>r.address===ip)) return null;
  const target=uint(ip), hits=rows.filter(r=>isIPv4(r.address) && isIPv4(r.netmask) &&
    (uint(r.address)&uint(r.netmask))===(target&uint(r.netmask)));
  if(hits.length!==1) return null;
  const [r]=hits;
  if(r.internal || !r.interface || !homeAddress(r.address) || rows.filter(i=>i.address===r.address).length!==1) return null;
  const hostBits=(~uint(r.netmask))>>>0, base=(target&uint(r.netmask))>>>0;
  const privatePrefix=ip.startsWith('10.')?8:ip.startsWith('172.')?12:16;
  if(hostBits<3 || hostBits>=2**(32-privatePrefix) || (hostBits&(hostBits+1))!==0) return null;
  return [uint(r.address),target].every(n=>n>base && n<base+hostBits) ? r : null;
}
// Check the effective route, not an alternate route forced by a source or interface.
const exec=promisify(execFile);
const winRouteScript=`$ErrorActionPreference = 'Stop'
$rows = @(Find-NetRoute -RemoteIPAddress $env:LUMATESS_PEER | Select-Object IPAddress,InterfaceAlias,InterfaceIndex,NextHop,DestinationPrefix)
ConvertTo-Json -Compress -InputObject $rows`;
export async function readDirectRoute({ip,localIp,netmask,interface:name,signal,mac},
  {platform=process.platform,root=process.env.SystemRoot,run=exec}={}) {
  try {
    if(!selectLink([{address:localIp,netmask,interface:name}],ip) || signal?.aborted) return false;
    const base=(uint(ip)&uint(netmask))>>>0;
    const subnet=[24,16,8,0].map(n=>(base>>>n)&255).join('.');
    const opts={signal,timeout:2500,maxBuffer:16384,windowsHide:true};
    if(platform==='win32' && win32.isAbsolute(root)) {
      const system=win32.join(root,'System32'), ps=win32.join(system,'WindowsPowerShell','v1.0');
      const env={SystemRoot:root,WINDIR:root,PATH:system,PSModulePath:win32.join(ps,'Modules'),LUMATESS_PEER:ip};
      const {stdout}=await run(win32.join(ps,'powershell.exe'),['-NoProfile','-NonInteractive','-Command',winRouteScript],{...opts,env});
      const rows=JSON.parse(stdout);
      if(signal?.aborted || !Array.isArray(rows) || rows.length!==2 || !rows.every(r=>r.InterfaceAlias===name)) return false;
      const src=rows.find(r=>r.IPAddress===localIp && !r.NextHop), hop=rows.find(r=>r.NextHop==='0.0.0.0' && !r.IPAddress);
      return Boolean(src && hop && Number.isInteger(src.InterfaceIndex) && src.InterfaceIndex>0 && src.InterfaceIndex===hop.InterfaceIndex &&
        [`${subnet}/${Math.clz32(~uint(netmask))}`,`${ip}/32`].includes(hop.DestinationPrefix));
    }
    if(platform!=='darwin') return false;
    const {stdout}=await run('/sbin/route',['-n','get',ip],{...opts,env:{LC_ALL:'C',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
    const fields=new Map();
    for(const line of stdout.split(/\r?\n/)) {
      const m=/^\s*(route to|destination|mask|interface|gateway|flags):\s*(.*?)\s*$/.exec(line);
      if(m){if(fields.has(m[1])) return false;fields.set(m[1],m[2]);}
    }
    if(signal?.aborted || fields.get('route to')!==ip || fields.get('interface')!==name) return false;
    const flags=/^<([A-Z,]+)>$/.exec(fields.get('flags'))?.[1].split(',');
    if(!flags?.includes('UP')) return false;
    const gateway=fields.get('gateway');
    const linkMac=gateway?.split(':').map(o=>o.padStart(2,'0')).join(':').toLowerCase();
    if(fields.get('destination')===ip) return flags.includes('HOST') && flags.includes('LLINFO') &&
      flags.every(f=>['UP','HOST','DONE','LLINFO','WASCLONED','IFSCOPE','IFREF'].includes(f)) &&
      (!fields.has('mask') || fields.get('mask')==='255.255.255.255') &&
      (!fields.has('gateway') || (/^(?:[a-f0-9]{1,2}:){5}[a-f0-9]{1,2}$/i.test(gateway) &&
        usableMac(linkMac) && (!mac || linkMac===mac.toLowerCase())));
    return fields.get('destination')===subnet && fields.get('mask')===netmask && !fields.has('gateway') &&
      flags.every(f=>['UP','DONE','STATIC','CLONING','PRCLONING','IFSCOPE','IFREF'].includes(f));
  } catch {return false;}
}
function observeStatus(socket,observeRead) {
  let sent=false, invalid=false, length=0;
  const frame=Buffer.alloc(29), {promise,resolve}=Promise.withResolvers();
  const fail=()=>{invalid=true;resolve(null);};
  socket.on('data',chunk=>{
    observeRead?.('receive',chunk.length);
    if(!sent || invalid || chunk.length>frame.length-length) return fail();
    chunk.copy(frame,length);length+=chunk.length;
    if(length!==29 && !(length===27 && frame[25]===13 && frame[26]===10)) return;
    try {resolve(parseDeviceStatus(frame.subarray(0,length)));} catch {fail();}
  });
  for(const event of ['error','end','close']) socket.once(event,fail);
  return {arm(){if(invalid) throw Error();sent=true;},result:promise};
}
export function createAPCompletion({list=allIPv4,direct=readDirectRoute,
  neighbor=process.platform==='darwin'?readMacNeighbor:readWindowsNeighbor,
  makeSocket=()=>new Socket(),budgetMs=5000,verifyBudgetMs=budgetMs,peerWaitMs=5000}={}) {
  async function transaction(opts, finish=false) {
    const {ip,mac,signal}=opts??{};
    let attempted=false, socket;
    const failure=()=>finish ? (attempted?'unconfirmed':'unverified') : null;
    if(!homeAddress(ip) || (finish && !usableMac(mac)) ||
       (signal!==undefined && !(signal instanceof AbortSignal)) || signal?.aborted) return failure();
    const scope=new AbortController(), abort=()=>scope.abort();
    const budget=finish?Math.min(5000,budgetMs):Math.min(15000,verifyBudgetMs), deadline=performance.now()+budget;
    const timer=setTimeout(abort,budget);
    const stopped=new Promise(resolve=>scope.signal.addEventListener('abort',()=>resolve(failure()),{once:true}));
    signal?.addEventListener('abort',abort,{once:true});
    function live(){if(scope.signal.aborted || performance.now()>=deadline) throw Error();}
    // Keep an unresponsive peer cheap even when native route/association checks
    // need more time. FIN and its original five-second transaction are unchanged.
    async function peerWait(work){
      if(finish)return work;
      const timeout=setTimeout(abort,Math.min(5000,peerWaitMs));
      try{return await Promise.race([work,stopped]);}finally{clearTimeout(timeout);}
    }
    async function work(){
      live();const link=selectLink(list(),ip);if(!link) return failure();
      const ctx={ip,localIp:link.address,interface:link.interface,netmask:link.netmask,signal:scope.signal};
      function recheck(){
        live(); const now=selectLink(list(),ip);
        if(!now || now.interface!==ctx.interface || now.address!==ctx.localIp || now.netmask!==ctx.netmask) throw Error();
      }
      function endpoints(){
        recheck();if(socket.destroyed || socket.localAddress!==ctx.localIp || socket.remoteAddress!==ip) throw Error();
      }
      let log;
      async function open(observe,step){
        recheck();socket=makeSocket();log=tcpTraffic(socket,step,ip,TITTLE_TCP_PORT);const reader=observe(socket,log);
        await peerWait(new Promise((resolve,reject)=>{
          socket.once('connect',resolve);socket.once('error',reject);socket.once('close',reject);
          socket.connect({host:ip,port:TITTLE_TCP_PORT,localAddress:ctx.localIp,family:4});
        }));
        endpoints();return reader;
      }
      if(!await direct(ctx)) return failure();
      const statusReader=await open(observeStatus,'setup verification');
      do {
        await waitForStatus(ip,deadline,scope.signal);
        if(!await direct(ctx)) return failure();
      } while(statusDelayMs(ip));
      endpoints();statusReader.arm();const packet=createDeviceStatusPacket();log('send',packet.length);socket.write(packet);
      const status=await peerWait(statusReader.result); if(!status) return failure();
      socket.destroy();recheck();const found=await neighbor(ctx);recheck();
      if(!usableMac(found)) return failure();
      const identified={...ctx,mac:found.toLowerCase()};
      if(!finish) {
        if(!await direct(identified)) return failure();
        recheck();return {ip,mac:found.toLowerCase(),name:status.name,firmware:status.firmwareVersionLabel};
      }
      if(found.toLowerCase()!==mac.toLowerCase()) return failure();
      const finReader=await open(observeFinAck,'setup finish');
      endpoints();const finalMac=await neighbor(ctx);endpoints();
      if(!usableMac(finalMac) || finalMac.toLowerCase()!==mac.toLowerCase()) return failure();
      if(!await direct(identified)) return failure();
      endpoints();finReader.arm();attempted=true;
      log('send',4);socket.write(Buffer.from([0x70,9,13,10]));
      const confirmed=await finReader.result; live();return confirmed?'confirmed':'unconfirmed';
    }
    try {return await Promise.race([work(),stopped]);} catch {return failure();}
    finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);abort();socket?.destroy();}
  }
  return {verifyAPOnLan:opts=>transaction(opts),finishAPOnLan:opts=>transaction(opts,true)};
}
export const {verifyAPOnLan,finishAPOnLan}=createAPCompletion();