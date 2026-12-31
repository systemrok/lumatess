// Darwin-only callers. No shells, Apple Events, location fixes or saved networks.
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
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

// A cancelled UI may discard the answer, but never queue more CoreWLAN work
// while the original OS scan is still completing.
let readingRadios=false;
export function macLinkState(binding=appWifi()){
  try {
    const state=binding?.linkState();
    if(['radio-off','connected','disconnected'].includes(state))return state;
  }catch{ /* No proof of power or association. */ }
  return 'unknown';
}
// Wireless is only a source of optional suggestions for the wired sender.
// An empty filter requests names; a typed name returns exact matches only.
export async function macEthernetHints(target,binding=appWifi()){
  const key=target===null?'names':'matches';
  const empty=()=>({status:'unavailable',error:0,[key]:[]});
  if(readingRadios || !macSuggestionsAllowed(binding) || (target!==null &&
     (typeof target!=='string' || !target.trim() || Buffer.byteLength(target)>32)))return empty();
  readingRadios=true;
  try{
    const raw=await binding.ethernetHints(target===null?'':Buffer.from(target).toString('base64'));
    if(!macSuggestionsAllowed(binding) || typeof raw!=='string' || raw.length>16384)return empty();
    const values=JSON.parse(raw)[key];
    if(!Array.isArray(values) || values.length>128)return empty();
    return {status:values.length?'ok':'no-match',error:0,[key]:values};
  }catch{return empty();}finally{readingRadios=false;}
}

export function macNetworkNames(sender,binding=appWifi()) {
  return readRadioList(sender,false,binding,true);
}
export function macRadioReport(sender,refresh,binding=appWifi()) {
  return readRadioList(sender,refresh,binding,false);
}
async function readRadioList(sender,refresh,binding,namesOnly) {
  const key=namesOnly?'names':'matches';
  const empty=status=>({status,error:0,[key]:[]});
  if(readingRadios || !iface(sender?.interface) || !sender.ssid || !sender.bssid ||
     !(namesOnly?['2.4','5','6']:['5','6']).includes(sender.band) || typeof refresh!=='boolean')return empty('unavailable');
  readingRadios=true;
  const unavailable=state=>empty(['denied','disabled','restricted'].includes(state)?'denied':'unavailable');
  try {
    let state=binding?.authorization();if(state!=='allowed')return unavailable(state);
    const raw=await (namesOnly?binding.radioHints(sender.interface,false,true):binding.radioHints(sender.interface,refresh));
    state=binding.authorization();if(state!=='allowed')return unavailable(state);
    const link=macLinkState(binding);
    if(link==='radio-off' || link==='disconnected')return empty(link==='radio-off'?link:'changed');
    if(typeof raw!=='string' || raw.length>16384)return empty('unavailable');
    const data=JSON.parse(raw);
    const values=data[key];
    if(!Array.isArray(values) || values.length>128)return empty('unavailable');
    if(data.ssid64!==Buffer.from(sender.ssid).toString('base64') || mac(data.radio)!==sender.bssid ||
       data.band!==sender.band)return empty('changed');
    return {status:values.length?'ok':'no-match',error:0,[key]:values};
  }catch{return empty('unavailable');}finally{readingRadios=false;}
}
export async function macRadioHints(...args){return (await macRadioReport(...args)).matches;}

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
      if(hints===true){
        const known=['2.4','5','6'].includes(r.band);
        const contradictory=r.otherBand!=null && r.otherBand!==(r.band!=='2.4');
        row.band=known && !r.changed && !contradictory?r.band:'unknown';
        if(r.otherBand===true)row.otherBand=true; // Legacy evidence against 2.4, never proof of 5/6.
      }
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

// An enN name alone is not proof of Ethernet. Only the packaged main-process
// binding can attest to the physical port. Never project the hardware pin.
export function listMacEthernetRows({binding=appWifi(),list=listIPv4Interfaces,signal}={}){
  if(signal?.aborted || !binding?.ethernet)return [];
  try{
    const raw=binding.ethernet();
    if(typeof raw!=='string' || raw.length>16384)return [];
    const ports=JSON.parse(raw),all=list();
    if(signal?.aborted || !Array.isArray(ports) || ports.length>64 || !Array.isArray(all))return [];
    return ports.flatMap(port=>{
      const {interface:name,index,registry,mac:address,bus}=port;
      if(!iface(name) || !/^en\d+$/.test(name) || !Number.isSafeInteger(index) || index<1 ||
         typeof registry!=='string' || !/^[1-9]\d{0,19}$/.test(registry) || !mac(address) ||
         !['pci','usb','builtin'].includes(bus) || ports.filter(p=>p.interface===name || p.index===index ||
           p.registry===registry || mac(p.mac)===mac(address)).length!==1)return [];
      const mine=all.filter(r=>r.interface===name);
      if(mine.length!==1 || mine[0].internal || !isIPv4(mine[0].address) || !isIPv4(mine[0].netmask) ||
         all.filter(r=>r.address===mine[0].address).length!==1)return [];
      // Mirror the handoff's no-overlap rule at offer and every recheck.
      const mask=uint(mine[0].netmask),base=(uint(mine[0].address)&mask)>>>0,end=base+((~mask)>>>0);
      for(const row of all){
        if(row===mine[0])continue;
        if(!isIPv4(row.address) || !isIPv4(row.netmask))return [];
        const bits=uint(row.netmask),start=(uint(row.address)&bits)>>>0,size=(~bits)>>>0;
        if((size&(size+1))!==0 || (start<=end && start+size>=base))return [];
      }
      const macPort=createHash('sha256').update(JSON.stringify([name,index,registry,mac(address),bus])).digest('hex');
      return [{...mine[0],macPort}];
    });
  }catch{return [];}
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
export async function listMacSmartRows({binding=appWifi(),list=listIPv4Interfaces,signal}={}){
  const all=list(),opts={binding,list:()=>all,signal};
  const wifi=await listMacWifiRows(opts);
  const ethernet=listMacEthernetRows(opts).filter(port=>!wifi.some(row=>row.interface===port.interface));
  return signal?.aborted?[]:[...wifi,...ethernet];
}
// No prompt here. Only the foreground permission action may request access.
export function macSuggestionsAllowed(binding=appWifi()){
  try{return ['connected','disconnected'].includes(macLinkState(binding)) && binding.authorization()==='allowed';}
  catch{return false;}
}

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

export async function readMacNeighbor({ip,localIp,interface:name,signal,macPort}={}, {list=listIPv4Interfaces,run=exec,binding}={}) {
  try {
    if(!iface(name) || !isIPv4(ip) || !isIPv4(localIp) || signal?.aborted) return null;
    const owned=()=>!signal?.aborted && ownsOnLink(list(),name,localIp,ip);
    const wired=()=>listMacEthernetRows({binding,list,signal}).some(r=>
      r.interface===name && r.address===localIp && r.macPort===macPort);
    if(!owned())return null;
    const verified=macPort!==undefined?wired():(await readMacWifi({binding,signal})).some(r=>r.interface===name);
    if(!verified || !owned())return null;
    // Inspect the normal route, not a hypothetical alternate route forced to an interface.
    const route=await run('/sbin/route',['-n','get',ip],options(signal));
    const link=directRoute(route.stdout,ip,name);
    if(link===null || !owned()) return null;
    const arp=await run('/usr/sbin/arp',['-n','-i',name,ip],options(signal));
    const found=arpMac(arp.stdout,ip,name);
    return owned() && (macPort===undefined || wired()) && (!link || link===found) ? found : null;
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

export async function readMacAPRows({signal,run=exec,list=allIPv4,binding,monitor}={}) {
  // Keep the native snapshot, routes and errors private. A missing row alone
  // does not prove departure from the original hotspot.
  let issue='mac-ap-unknown';
  const failed=()=>{
    if(!signal?.aborted)monitor?.issue?.(issue);
    return [];
  };
  try {
    const station=async()=>{
      issue='mac-ap-unknown';
      const rows=await readMacWifi({hints:true,requireComplete:true,binding,signal});
      if(signal?.aborted)return null;
      const matches=rows.filter(r=>r.ssid64===AP64);
      const original=monitor?.id && rows.find(r=>r.interface===monitor.id);
      if(original?.ssid64 && original.ssid64!==AP64){
        issue='mac-ap-other';monitor.away();return null;
      }
      if(monitor && !original?.ssid64 && (monitor.id || !matches.length) &&
          ['disconnected','radio-off'].includes(macLinkState(binding))){
        issue='mac-ap-disconnected';monitor.away();return null;
      }
      if(matches.length>1){issue='mac-ap-ambiguous';return null;}
      if(!rows.length || !rows.every(r=>r.ssid64))return null;
      if(!matches.length){issue='mac-ap-other';return null;}
      return matches[0];
    };
    const wifi=await station(); if(!wifi || signal?.aborted)return failed();
    issue='mac-ap-ip';
    const name=wifi.interface, src=apSource(list(),name); if(!src)return failed();
    // The scoped default identifies the WLAN's router; only the *unscoped*
    // lookup shows whether a competing route actually wins for this destination.
    const route=async args=>(await run('/sbin/route',['-n','get',...args],options(signal))).stdout;
    issue='mac-ap-router';
    if(!scopedAPRouter(await route(['-ifscope',name,'default']),name) || signal?.aborted)return failed();
    issue='mac-ap-route';
    if(!directAPRoute(await route([AP]),name,src.netmask) || signal?.aborted)return failed();
    const end=await station();if(!end || signal?.aborted)return failed();
    issue='mac-ap-ip';
    const final=apSource(list(),name);if(!final)return failed();
    issue='mac-ap-changed';
    if(end.interface!==name || final.address!==src.address || final.netmask!==src.netmask)return failed();
    if(end.bssid!==wifi.bssid){
      if(!end.bssid || !wifi.bssid)issue='mac-ap-radio';
      return failed();
    }
    return [{id:name,address:src.address,prefix:Math.clz32((~uint(src.netmask))>>>0),gateway:AP,ssid:AP_NAME,bssid:wifi.bssid}];
  } catch { return failed(); }
}