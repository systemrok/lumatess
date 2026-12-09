// Darwin-only callers. No shells, Apple Events, location fixes, scans, or saved networks.
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as sleep} from 'node:timers/promises';
import {promisify} from 'node:util';
import {isIPv4} from 'node:net';
import {networkInterfaces} from 'node:os';
import {listIPv4Interfaces} from './tittle-protocol.js';

const exec=promisify(execFile);
const options=(signal)=>({env:{LC_ALL:'C',PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},timeout:1500,maxBuffer:16384,signal});
const iface=n=>typeof n==='string' && /^[A-Za-z][A-Za-z0-9]{0,14}$/.test(n);
const mac=s=>typeof s==='string' && /^(?:[a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(s) &&
  !(parseInt(s.slice(0,2),16)&1) && !['00:00:00:00:00:00','02:00:00:00:00:00'].includes(s) ? s.toLowerCase() : '';
function ssid(s) {
  if(typeof s!=='string' || !s || s.length>44) return '';
  const bytes=Buffer.from(s,'base64');
  if(bytes.length>32 || bytes.toString('base64')!==s) return '';
  try {
    const name=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    return /[\x00-\x1f\x7f]/.test(name) || /^(?:<(?:redacted|private|hidden|unknown(?: ssid)?|null)>|\[redacted\]|\(null\)|redacted|unknown ssid)$/i.test(name.trim())?'':s;
  } catch { return ''; }
}

// Resolve only a packaged, fixed-path addon in the Electron browser process. Never
// ask a shell/interpreter for identifiers: macOS authorizes the calling process.
const require=createRequire(import.meta.url);
let nativeWifi;
function appWifi(){
  if(process.platform!=='darwin' || process.type!=='browser')return null;
  if(nativeWifi===undefined){
    try {nativeWifi=require('../../platforms/desktop/mac-wifi.node');}
    catch {nativeWifi=null;}
  }
  return nativeWifi;
}
const states=new Set(['disabled','undecided','restricted','denied','allowed']);
// One closure per packaged app run. Share only work in progress, not the OS state:
// the user may subsequently change their decision in System Settings or the menu.
export function createMacWifiAutofill(options) {
  let attempted=false, pending;
  const claimPrompt=()=>{
    if(attempted)return false;
    attempted=true;
    return true;
  };
  return ()=>pending??=requestMacWifiAccess({...options,claimPrompt,waitForDecision:false}).finally(()=>{pending=undefined;});
}
export async function requestMacWifiAccess({binding=appWifi(),wait=sleep,claimPrompt=()=>true,waitForDecision=true}={}) {
  // Leave the event loop available to AppKit and CoreLocation while the user decides.
  try {
    const status=()=>{const state=binding?.authorization();return states.has(state)?state:'unavailable';};
    let state=status();
    if(state!=='undecided' || !claimPrompt())return state;
    const requested=binding.requestAuthorization();
    if(requested==='unavailable' || (states.has(requested) && requested!=='undecided'))return requested;
    // A wizard request only starts consent. The live form follows up with passive reads.
    if(!waitForDecision)return status();
    for(let n=0;n<180 && (state=status())==='undecided';n++)await wait(250);
    return status();
  }catch{return 'unavailable';}
}

export async function readMacWifi({hints=false,diagnostics=false,requireComplete=false,signal,binding=appWifi()}={}) {
  if(signal?.aborted || !binding)return [];
  try {
    const raw=binding.snapshot(hints===true,hints===true && diagnostics===true);
    if(typeof raw!=='string' || raw.length>16384 || signal?.aborted)return [];
    const records=JSON.parse(raw);if(!Array.isArray(records) || records.length>64)return [];
    const valid=records.filter(r=>iface(r?.interface) && records.filter(o=>o?.interface===r.interface).length===1);
    if(requireComplete && valid.length!==records.length) return [];
    return valid.map(r=>{
      const row={interface:r.interface,ssid64:hints===true?ssid(r.ssid64):'',bssid:hints===true?mac(r.bssid):''};
      if(hints===true && diagnostics && !row.bssid) {
        if(r.changed) row.bssidReason='association-changed';
        else if(r.bssid && /^(?:00:00:00:00:00:00|02:00:00:00:00:00|<redacted>|<private>|\[redacted\])$/i.test(r.bssid)) row.bssidReason='redacted';
        else if(r.bssid) row.bssidReason='invalid-bssid';
        else if(r.bssidReadFailed) row.bssidReason='read-error';
        else row.bssidReason=r.access || 'no-bssid';
      }
      return row;
    });
  } catch { return []; }
}

async function inventory(hints,{binding,list=listIPv4Interfaces,signal}={}) {
  try {
    const stations=await readMacWifi({hints,diagnostics:hints,binding,signal});
    if(!stations.length || signal?.aborted) return [];
    const all=list();
    return all.flatMap(row=>{
      const match=stations.find(s=>s.interface===row.interface);
      if(!match || !isIPv4(row.address) || !isIPv4(row.netmask) || all.filter(r=>r.address===row.address).length!==1) return [];
      return [hints?{...match,localIp:row.address}:row];
    });
  } catch { return []; }
}
export const listMacWifiRows=opts=>inventory(false,opts);
export const readMacHints=opts=>inventory(true,opts);

// Check the complete local inventory (including VPN/Ethernet addresses) before
// and after looking up a single peer. Local aliases aren't remote neighbors.
const uint=ip=>ip.split('.').reduce((n,b)=>n*256+Number(b),0);
function ownsOnLink(rows,name,localIp,ip) {
  const owners=rows.filter(r=>r.address===localIp);
  if(owners.length!==1 || owners[0].interface!==name || rows.some(r=>r.address===ip)) return false;
  const mask=owners[0].netmask;
  if(!isIPv4(mask)) return false;
  const bits=(~uint(mask))>>>0, base=(uint(localIp)&uint(mask))>>>0;
  const prefix=localIp.startsWith('10.')?8:/^172\.(1[6-9]|2\d|3[01])\./.test(localIp)?12:localIp.startsWith('192.168.')?16:0;
  return prefix && bits>=3 && bits<2**(32-prefix) && (bits&(bits+1))===0 &&
    [uint(localIp),uint(ip)].every(n=>n>base && n<base+bits);
}
function ether(s) {
  if(typeof s!=='string' || !/^(?:[a-f\d]{1,2}:){5}[a-f\d]{1,2}$/i.test(s)) return '';
  return mac(s.split(':').map(x=>x.padStart(2,'0')).join(':'));
}
function routeFields(text) {
  const fields=new Map();
  for(const line of text.split(/\r?\n/)) {
    const m=/^\s*(route to|destination|mask|interface|flags|gateway):\s*(.*?)\s*$/.exec(line);
    if(m) {if(fields.has(m[1])) return null;fields.set(m[1],m[2]);}
  }
  return fields;
}
function directRoute(text,ip,name) {
  const fields=routeFields(text); if(!fields) return null;
  if(fields.get('route to')!==ip || fields.get('destination')!==ip || fields.get('interface')!==name) return null;
  const flags=/^<([A-Z,]+)>$/.exec(fields.get('flags'))?.[1].split(',');
  const allowed=['UP','HOST','DONE','LLINFO','WASCLONED','IFSCOPE','IFREF'];
  if(!flags || !['UP','HOST','LLINFO'].every(f=>flags.includes(f)) || !flags.every(f=>allowed.includes(f))) return null;
  // A resolved link-layer host route may display its MAC in the gateway field;
  // a routed IPv4 next hop (or unknown format) is never direct evidence.
  return fields.has('gateway')?(ether(fields.get('gateway')) || null):'';
}
function arpMac(text,ip,name) {
  const m=/^\? \(([\d.]+)\) at (\S+) on (\S+)(?: ifscope)? \[ethernet\]$/.exec(text.trim());
  return m && m[1]===ip && m[3]===name ? ether(m[2]) || null : null;
}

export async function readMacNeighbor({ip,localIp,interface:name,signal}={}, {list=listIPv4Interfaces,run=exec,binding}={}) {
  try {
    if(!iface(name) || !isIPv4(ip) || !isIPv4(localIp) || signal?.aborted) return null;
    const owned=()=>!signal?.aborted && ownsOnLink(list(),name,localIp,ip);
    if(!owned() || !(await readMacWifi({binding,signal})).some(r=>r.interface===name) || !owned()) return null;
    // Inspect the normal route, not a hypothetical alternate route forced to an interface.
    const route=await run('/sbin/route',['-n','get',ip],options(signal));
    const link=directRoute(route.stdout,ip,name);
    if(link===null || !owned()) return null;
    const arp=await run('/usr/sbin/arp',['-n','-i',name,ip],options(signal));
    const found=arpMac(arp.stdout,ip,name);
    return owned() && (!link || link===found) ? found : null;
  } catch { return null; }
}

const AP='192.168.1.1', AP_NAME='Tittle-AP', AP64=Buffer.from(AP_NAME).toString('base64');
// Include loopback aliases: an address owned anywhere on this Mac is not a peer.
function allIPv4() {
  return Object.entries(networkInterfaces()).flatMap(([name,rows])=>(rows??[])
    .filter(r=>r.family==='IPv4').map(r=>({interface:name,address:r.address,netmask:r.netmask})));
}
function apSource(rows,name) {
  const mine=rows.filter(r=>r.interface===name);
  if(mine.length!==1 || !isIPv4(mine[0].address) || !ownsOnLink(rows,name,mine[0].address,AP)) return null;
  return mine[0];
}
function hasFlags(fields,required,allowed) {
  const flags=/^<([A-Z,]+)>$/.exec(fields.get('flags'))?.[1].split(',');
  return flags && required.every(f=>flags.includes(f)) && flags.every(f=>allowed.includes(f));
}
function scopedAPRouter(text,name) {
  const r=routeFields(text);
  return r && r.get('route to')==='default' && r.get('destination')==='default' && r.get('gateway')===AP &&
    (!r.has('mask') || ['default','0.0.0.0'].includes(r.get('mask'))) &&
    r.get('interface')===name && hasFlags(r,['UP','GATEWAY'],['UP','GATEWAY','DONE','STATIC','PRCLONING','IFSCOPE','GLOBAL','IFREF']);
}
function directAPRoute(text,name,netmask) {
  const r=routeFields(text);
  if(!r || r.get('route to')!==AP || r.get('interface')!==name) return false;
  const dest=r.get('destination');
  if(dest===AP) return (!r.has('mask') || r.get('mask')==='255.255.255.255') &&
    hasFlags(r,['UP','HOST','LLINFO'],['UP','HOST','LLINFO','DONE','WASCLONED','IFSCOPE','IFREF','ROUTER']) &&
    (!r.has('gateway') || Boolean(ether(r.get('gateway'))));
  // Before an ARP entry exists, the kernel may return the connected subnet.
  return isIPv4(dest) && r.get('mask')===netmask && uint(dest)===((uint(AP)&uint(netmask))>>>0) &&
    !r.has('gateway') && hasFlags(r,['UP'],['UP','DONE','STATIC','CLONING','PRCLONING','IFSCOPE','IFREF']);
}

export async function readMacAPRows({signal,run=exec,list=allIPv4,binding}={}) {
  try {
    const station=async()=>{
      const rows=await readMacWifi({hints:true,requireComplete:true,binding,signal});
      const matches=rows.filter(r=>r.ssid64===AP64);
      return matches.length===1 && rows.every(r=>r.ssid64) ? matches[0] : null;
    };
    const wifi=await station(); if(!wifi || signal?.aborted) return [];
    const name=wifi.interface, src=apSource(list(),name); if(!src) return [];
    // The scoped default identifies the WLAN's router; only the *unscoped*
    // lookup shows whether a competing route actually wins for this destination.
    const route=async args=>(await run('/sbin/route',['-n','get',...args],options(signal))).stdout;
    if(!scopedAPRouter(await route(['-ifscope',name,'default']),name) || signal?.aborted) return [];
    if(!directAPRoute(await route([AP]),name,src.netmask) || signal?.aborted) return [];
    const end=await station(), final=apSource(list(),name);
    if(signal?.aborted || end?.interface!==name || end.bssid!==wifi.bssid || final?.address!==src.address || final.netmask!==src.netmask) return [];
    return [{id:name,address:src.address,prefix:Math.clz32((~uint(src.netmask))>>>0),gateway:AP,ssid:AP_NAME,bssid:wifi.bssid}];
  } catch { return []; }
}
