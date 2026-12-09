// Experimental visible-SSID ESPTouch v1. Receipts are unauthenticated candidates.
// Only a candidate from this run may enter the one-shot identity/completion check.
import dgram from 'node:dgram';
import { isIPv4 } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listIPv4Interfaces } from './tittle-protocol.js';
import { encodeEsptouch } from './studio-esptouch.js';

const macRows=async ()=>(await import('./setup-mac.js')).listMacWifiRows();
const macHints=async ()=>(await import('./setup-mac.js')).readMacHints();
const rowsFor=platform=>platform==='darwin'?macRows:listIPv4Interfaces;
const REPLY_PORT=18266;
const bindAddress=(port,address)=>({port,address,exclusive:true});
const LIVE = {platform:process.platform, list:rowsFor(process.platform),allLocal:listIPv4Interfaces,
  privateProfile:readPrivateProfile,
  completeSmart:async args=>{const mod=await import('./setup-smart-completion.js');
    return args.signal.aborted?'unverified':mod.completeSmart(args);},
  socket:()=>dgram.createSocket({type:'udp4',reuseAddr:false}), now:()=>performance.now(), later:setTimeout, clear:clearTimeout};
const messages = {
  SMART_INPUT:'Invalid Smart Config settings.', SMART_ADAPTER:'The selected local sending interface is unavailable.',
  SMART_BUSY:'Smart Config is already running.', SMART_CANCELLED:'Smart Config cancelled.',
  SMART_TIMEOUT:'Smart Config timed out; no candidate was reported.', SMART_IO:'Smart Config transport failed.',
  SMART_PORT:'Smart Config result port is unavailable.'
};
function failure(code) { return Object.assign(new Error(messages[code]), {code}); }
const asUint = ip => ip.split('.').reduce((n,v)=>n*256+Number(v),0);
const exec = promisify(execFile);
async function windowsQuery(run,cmd,values,signal) {
  const exe = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const env={...values,PATH:path.join(process.env.SystemRoot,'System32'),
    PSModulePath:path.join(path.dirname(exe),'Modules')};
  for(const key of ['SystemRoot','SystemDrive','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA']) {
    if(process.env[key]) env[key]=process.env[key];
  }
  const {stdout}=await run(exe,['-NoProfile','-NonInteractive','-Command',cmd],{windowsHide:true,timeout:6500,
    maxBuffer:65536,env,signal});
  return JSON.parse(stdout);
}
export async function readWindowsWlan(run=exec) {
  // No credentials, SSID, or adapter names in the command; never parse localized netsh output.
  const source = fileURLToPath(new URL('./setup-wlan.cs',import.meta.url));
  const cmd = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -LiteralPath $env:LUMATESS_WLAN_SOURCE; ConvertTo-Json -Compress -InputObject @([LumatessWlan]::Read())";
  return windowsQuery(run,cmd,{LUMATESS_WLAN_SOURCE:source});
}

// An RFC1918 address alone does not tell us the Windows firewall profile.
// Only query metadata here; the Electron main process owns the real UDP socket.
export async function readPrivateProfile(sender,signal,run=exec) {
  if(!isIPv4(sender.localIp)) return false;
  const cmd="$ErrorActionPreference='Stop'; " +
    "$a=@(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $env:LUMATESS_PROFILE_IP); " +
    "$private=$false; if($a.Count -eq 1 -and $a[0].InterfaceAlias -ceq $env:LUMATESS_PROFILE_ALIAS){ " +
    "$p=@(Get-NetConnectionProfile -InterfaceIndex $a[0].InterfaceIndex); " +
    "$private=($p.Count -eq 1 -and $p[0].NetworkCategory -eq 'Private') }; ConvertTo-Json $private";
  return (await windowsQuery(run,cmd,{LUMATESS_PROFILE_IP:sender.localIp,LUMATESS_PROFILE_ALIAS:sender.interface},signal))===true;
}

// Sender identity comes only from the current local interface inventory. The
// WLAN association is an optional source of editable hints, never an authority.
function smartSenders(rows) {
  const senders=[];
  for(const {interface:name,address,netmask} of rows) {
    try { subnet(rows,name,address); } catch { continue; }
    const choice=createHash('sha256').update(JSON.stringify([name,address,netmask])).digest('hex');
    senders.push({choice,interface:name,localIp:address});
  }
  return senders;
}
function ssidHint(base64) {
  if(typeof base64!=='string' || base64.length>44) return '';
  const bytes=Buffer.from(base64,'base64');
  if(bytes.length>32 || bytes.toString('base64')!==base64) return '';
  try {
    const ssid=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    return /[\0\r\n]/.test(ssid)?'':ssid;
  } catch { return ''; }
}
const macReasons=new Set(['no-match','location-off','location-undecided','location-denied','location-restricted','authorized-no-bssid','no-bssid','redacted','invalid-bssid','association-changed','read-error']);
export const isMacBssidReason=reason=>macReasons.has(reason);
export async function smartNetworks({platform=process.platform,read=platform==='darwin'?macHints:readWindowsWlan,list=rowsFor(platform)}={}) {
  if(!['win32','darwin'].includes(platform)) return [];
  let records=[];
  try { const result=await read(); if(Array.isArray(result)) records=result; } catch { /* manual mode */ }
  const hintCount=n=>Number(Boolean(n.ssid))+Number(Boolean(n.bssid));
  return smartSenders(await list()).map(sender=>{
    const matches=records.filter(r=>r?.localIp===sender.localIp);
    const hint=matches.length===1 && matches[0].interface===sender.interface ? matches[0] : null;
    const bssid=usableMac(hint?.bssid)?hint.bssid.toLowerCase():'';
    return {...sender,ssid:ssidHint(hint?.ssid64),bssid,...(platform==='darwin' && !bssid?{
      bssidReason:!hint?'no-match':isMacBssidReason(hint.bssidReason)?hint.bssidReason:'no-bssid'
    }:{})};
  }).sort((a,b)=>hintCount(b)-hintCount(a));
}
export async function listSmartSenders() {
  return ['win32','darwin'].includes(process.platform)?smartSenders(await rowsFor(process.platform)()):[];
}
export function validSmartTarget({ssid,bssid,password}) {
  const validText=(text,min,max)=>typeof text==='string' && !/[\0\r\n\uD800-\uDFFF]/u.test(text) &&
    Buffer.byteLength(text)>=min && Buffer.byteLength(text)<=max;
  return usableMac(bssid) && validText(ssid,1,32) && (password==='' || validText(password,8,63));
}
function usableMac(mac) {
  return typeof mac === 'string' && mac.length === 17 && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac) &&
    mac !== '00:00:00:00:00:00' && !(parseInt(mac.slice(0,2),16)&1);
}
function subnet(rows,iface,ip) {
  const matches=rows.filter(r=>r.address===ip);
  const deny=()=>{ throw failure('SMART_ADAPTER'); };
  if(typeof iface!=='string' || !iface || !isIPv4(ip) || matches.length!==1 || matches[0].interface!==iface) deny();
  const mask=matches[0].netmask;
  if(!isIPv4(mask)) deny();
  const hostBits=(~asUint(mask))>>>0, address=asUint(ip);
  const prefix=ip.startsWith('10.')?8:/^172\.(1[6-9]|2\d|3[01])\./.test(ip)?12:ip.startsWith('192.168.')?16:0;
  if(!prefix || hostBits<3 || (hostBits & (hostBits+1))!==0 || hostBits>=2**(32-prefix)) deny();
  const network=(address & ~hostBits)>>>0, broadcast=network+hostBits;
  if(address===network || address===broadcast) deny();
  const own=new Set(rows.map(r=>r.address));
  return peer=>isIPv4(peer) && !own.has(peer) && asUint(peer)>network && asUint(peer)<broadcast;
}
function candidate(frame,source,marker,isPeer,ap) {
  if(!Buffer.isBuffer(frame) || frame.length!==11 || frame[0]!==marker) return;
  const ip=frame.subarray(7).join('.');
  if(source.address!==ip || !isPeer(ip)) return;
  const mac=frame.subarray(1,7).toString('hex').match(/../g).join(':');
  if(usableMac(mac) && mac!==ap) return {ip,mac};
}
function close(socket) {
  return new Promise(resolve=>{try { socket.close(resolve); } catch { resolve(); }});
}

// Advisory only: a successful local bind is not proof of firewall permission.
// Accept an opaque choice, never a request-specified bind address or port.
export async function prepareSmartReceiver(choice,signal,env=LIVE) {
  if(env.platform!=='win32' || typeof choice!=='string' || choice.length!==64 || !/^[a-f0-9]+$/.test(choice)) return {ready:false};
  const current=async()=>smartSenders(await env.list()).find(n=>n.choice===choice);
  try {
    const sender=await current();
    if(!sender || signal?.aborted || await env.privateProfile(sender,signal)!==true || !await current() || signal?.aborted) return {ready:false};
    const rx=env.socket();
    return await new Promise(resolve=>{
      let closing=false;
      const abort=()=>stop(false);
      const done=ready=>{ env.clear(timer);signal?.removeEventListener('abort',abort);resolve({ready:ready && !signal?.aborted}); };
      function stop(ready) {
        if(closing) return;
        closing=true;
        try { rx.close(()=>done(ready)); } catch { done(false); }
      }
      const timer=env.later(()=>{stop(false);done(false);},1000);
      signal?.addEventListener('abort',abort,{once:true});
      rx.on('error',()=>stop(false));
      try { rx.bind(bindAddress(REPLY_PORT,sender.localIp),()=>stop(true)); } catch { stop(false); }
    });
  } catch { return {ready:false}; }
}

// Trusted in-process test seam only. Nothing in a setup request sets transports,
// interface inventories, destinations, time limits, or clock implementations.
export function createSmartRunner(env=LIVE) {
  let busy=false;
  return async function runSmart(options) {
    if(busy) throw failure('SMART_BUSY');
    if(!['win32','darwin'].includes(env.platform)) throw failure('SMART_ADAPTER');
    let encoded,choice,iface,localIp,bssid,signal,onStage;
    try {
      ({choice,interface:iface,localIp,bssid,signal,onStage}=options);
      if(options.confirmed!==true || !validSmartTarget(options) || (signal!==undefined && !(signal instanceof AbortSignal)) ||
        (onStage!==undefined && typeof onStage!=='function')) throw failure('SMART_INPUT');
      bssid=bssid.toLowerCase();
    } catch { throw failure('SMART_INPUT'); }
    if(signal?.aborted) throw failure('SMART_CANCELLED');
    try { encoded=(env.encode??encodeEsptouch)(options); } catch { throw failure('SMART_INPUT'); }
    busy=true;
    const sockets=[];
    let settled=false,finish,deadline,next,armed=false;
    const outcome=new Promise(resolve=>{finish=(code,value)=>{
      if(settled) return;
      settled=true;
      resolve({code,value});
    };});
    const completionController=new AbortController();
    const cancel=()=>{completionController.abort();finish('SMART_CANCELLED');};
    const timeout=()=>{completionController.abort();finish('SMART_TIMEOUT');};
    const stopAt=env.now()+60000;
    const expired=()=>{ if(env.now()>=stopAt) finish('SMART_TIMEOUT'); return settled; };
    const io=()=>finish('SMART_IO');
    // Progress is advisory. Never await caller code or propagate/log its errors.
    function stage(label) {
      try { Promise.resolve(onStage?.(label)).catch(()=>{}); } catch { /* observer */ }
    }
    const bind=(port)=>new Promise(resolve=>{
      const s=env.socket(); sockets.push(s);
      s.on('error',err=>finish(err?.code==='EADDRINUSE'?'SMART_PORT':'SMART_IO'));
      s.bind(bindAddress(port,localIp),()=>resolve(s));
    });
    async function start() {
      let isPeer;
      try {
        const fresh=await env.list();
        if(expired()) return;
        // Recompute the token from current local addresses and masks before bind.
        // Target details never participate in interface selection.
        const matches=smartSenders(fresh).filter(n=>n.choice===choice);
        if(matches.length!==1 || matches[0].localIp!==localIp || matches[0].interface!==iface) throw failure('SMART_ADAPTER');
        isPeer=subnet(env.allLocal ? await env.allLocal() : fresh,iface,localIp);
      } catch { finish('SMART_ADAPTER'); return; }
      const rx=await bind(REPLY_PORT);
      if(expired()) return;
      const tx=await bind(0);
      if(expired()) return;
      tx.setMulticastInterface(localIp); tx.setMulticastTTL(1); tx.setMulticastLoopback(false);
      rx.on('message',(frame,from)=>{
        if(!armed || expired()) return;
        const value=candidate(frame,from,encoded.marker,isPeer,bssid);
        if(value) finish(null,value);
      });
      stage('sending');
      const start=env.now();
      let guide=true,until=start+2000,pos=0,index=0,group=0;
      // One outstanding UDP send, one timer. Never catch up in a burst after a stall.
      function step() {
        if(expired() || env.now()-start>=45000) return;
        const n=group%100+1, size=guide?encoded.guide[pos]:encoded.data[index+pos];
        try {
          tx.send(Buffer.alloc(size,0x31),7001,`234.${n}.${n}.${n}`,err=>{
            if(expired()) return;
            if(err) return io();
            if(++pos===(guide?4:3)) {
              pos=0; group++;
              if(!guide) { index=(index+3)%encoded.data.length; if(!index) armed=true; }
              if(env.now()+10>=until) { guide=!guide; until=env.now()+10+(guide?2000:4000); }
            }
            next=env.later(step,10);
          });
        } catch { io(); }
      }
      step();
    }
    try {
      deadline=env.later(timeout,60000);
      signal?.addEventListener('abort',cancel,{once:true});
      start().catch(io);
      let code,value;
      try { ({code,value}=await outcome); }
      finally {
        env.clear(next);
        encoded.data.fill(0);
        await Promise.all(sockets.map(close));
      }
      if(code) throw failure(code);
      stage('reported');
      let completion='unverified';
      const completionSignal=completionController.signal;
      if(!completionSignal.aborted && env.now()<stopAt) {
        try {
          const reply=await env.completeSmart({...value,localIp,interface:iface,signal:completionSignal});
          if(reply==='unconfirmed' || (reply==='confirmed' && !completionSignal.aborted && env.now()<stopAt)) completion=reply;
        } catch { /* No verified outcome. Preserve only the reported address. */ }
      }
      if(signal?.aborted) throw failure('SMART_CANCELLED');
      return {ip:value.ip,completion,...(completion==='confirmed'?{mac:value.mac}:{})};
    } finally {
      env.clear(deadline);
      signal?.removeEventListener('abort',cancel);
      busy=false;
    }
  };
}
export const runSmart=createSmartRunner();