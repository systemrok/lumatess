// Experimental visible-SSID ESPTouch v1. Receipts are unauthenticated candidates.
// Only a candidate from this run may enter the one-shot identity/completion check.
import {traffic} from './network-log.js';
import {windowsAdapterKinds} from './lan-adapters.js';
import dgram from 'node:dgram';
import { isIPv4 } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { listIPv4Interfaces } from './tittle-protocol.js';
import { encodeEsptouch } from './studio-esptouch.js';

const macRows=async ()=>(await import('./setup-mac.js')).listMacSmartRows();
const macHints=async ()=>{
  const adapter=await import('./setup-mac.js');
  return adapter.macSuggestionsAllowed()?adapter.readMacHints():[];
};
const rowsFor=platform=>platform==='darwin'?macRows:listIPv4Interfaces;
const REPLY_PORT=18266;
const bindAddress=(port,address)=>({port,address,exclusive:true});
const LIVE = {platform:process.platform, list:rowsFor(process.platform),allLocal:listIPv4Interfaces,
  privateProfile:readPrivateProfile,
  directRoute:async ctx=>(await import('./setup-ap-completion.js')).readDirectRoute(ctx),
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
export async function readWindowsWlan(run=exec,trace,onDenied,{requireComplete=false,includeBand=false,powerOnly=false,onLink,signal,onSettling}={}) {
  // No credentials, SSID, or adapter names in the command; never parse localized netsh output.
  const source = fileURLToPath(new URL('./setup-wlan.cs',import.meta.url));
  const inspect=powerOnly?'[LumatessWlan]::Inspect($false,$true)':includeBand?'[LumatessWlan]::Inspect($true)':'[LumatessWlan]::Inspect()';
  const cmd = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -LiteralPath $env:LUMATESS_WLAN_SOURCE; ConvertTo-Json -Compress -Depth 4 -InputObject (${inspect})`;
  const snapshot=await windowsQuery(run,cmd,{LUMATESS_WLAN_SOURCE:source},signal);
  if(Array.isArray(snapshot))return requireComplete?[]:snapshot; // Existing reader adapters supply rows directly.
  if(!Array.isArray(snapshot?.rows))throw failure('SMART_ADAPTER');
  if(includeBand || powerOnly)onLink?.(snapshot.openError===1062?'service-off':snapshot.active===0 &&
    ['radio-off','disconnected','no-adapter'].includes(snapshot.power)?snapshot.power:
    powerOnly && snapshot.openError===0 && snapshot.active>0?'adapter-up':'unknown');
  if(snapshot.openError===5 || snapshot.denied===true){trace?.('access-denied');onDenied?.();}
  else if(snapshot.openError)trace?.(snapshot.openError===1062?'service-off':'handle-error');
  else if(snapshot.active===0)trace?.('no-active');
  else if(snapshot.failed===true)trace?.('query-error');
  else if(!snapshot.rows.length)trace?.('no-records');
  // A clean empty snapshot can mean Windows is still associating or waiting
  // for IPv4. Never treat an error, a denied query or ambiguous data as that.
  if(snapshot.rows.length===0 && snapshot.openError===0 && snapshot.failed===false && snapshot.denied===false &&
     (snapshot.active===0 || snapshot.active===1))onSettling?.();
  if(requireComplete && (snapshot.active!==1 || snapshot.openError || snapshot.failed || snapshot.denied))return [];
  return snapshot.rows;
}

// Read-only hints, not sender identity. The Windows helper filters by exact
// SSID bytes and radio band before any result crosses the process boundary.
export async function windowsRadioHints(sender,ssid,refresh,signal,run=exec){
  const source=fileURLToPath(new URL('./setup-wlan.cs',import.meta.url));
  const cmd=`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -LiteralPath $env:LUMATESS_WLAN_SOURCE; ConvertTo-Json -Compress -Depth 3 -InputObject ([LumatessWlan]::Hints($env:LUMA_NAME64,$env:LUMA_ADAPTER,$env:LUMA_RADIO,($env:LUMA_REFRESH -eq '1')))`;
  return windowsQuery(run,cmd,{LUMATESS_WLAN_SOURCE:source,LUMA_NAME64:Buffer.from(ssid).toString('base64'),
    LUMA_ADAPTER:sender.wired?'':sender.interface,LUMA_RADIO:sender.wired?'':sender.bssid,LUMA_REFRESH:refresh?'1':'0'},signal);
}
async function nativeRadioHints(sender,ssid,refresh,signal){
  if(process.platform==='win32')return windowsRadioHints(sender,ssid,refresh,signal);
  const {macRadioReport,macEthernetHints}=await import('./setup-mac.js');
  if(sender.wired)return signal.aborted?[]:macEthernetHints(ssid);
  return signal.aborted?[]:macRadioReport(sender,refresh);
}
const hintFailures=new Set(['denied','service-off','radio-off','open-error','enumerate-error',
  'notify-error','scan-error','scan-failed','list-error','no-adapter','changed','timeout',
  'invalid','no-match','other-band','stale']);
// The name picker never takes a password, a typed filter or a client-supplied interface.
// Wired suggestions use a separate radio; associated stations use the OS cache.
async function nativeNames(sender,signal){
  if(process.platform==='darwin'){
    const {macNetworkNames,macEthernetHints}=await import('./setup-mac.js');
    if(sender.wired)return signal.aborted?null:macEthernetHints(null);
    return signal.aborted?null:macNetworkNames(sender);
  }
  return windowsNetworkNames(sender,signal);
}
export async function windowsNetworkNames(sender,signal,run=exec){
  return readWindowsNames(sender.wired===true,signal,run);
}
async function readWindowsNames(refresh,signal,run){
  const source=fileURLToPath(new URL('./setup-wlan.cs',import.meta.url));
  const cmd=`$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -LiteralPath $env:LUMATESS_WLAN_SOURCE; ConvertTo-Json -Compress -Depth 3 -InputObject ([LumatessWlan]::Names(($env:LUMA_REFRESH -eq '1')))`;
  return windowsQuery(run,cmd,{LUMATESS_WLAN_SOURCE:source,LUMA_REFRESH:refresh?'1':'0'},signal);
}
function wiredSuggestions(sender,platform){
  if(sender.ssid || sender.bssid)return false;
  if(platform==='win32')return !macPortOf(sender);
  return sender.manualOnly===false && /^[a-f0-9]{64}$/.test(macPortOf(sender));
}
export async function networkNames(offered,request,signal,{platform=process.platform,native=nativeNames}={}){
  const empty=(status,error=0)=>({status,error,names:[]});
  if(signal.aborted)return empty('cancelled');
  if(!['win32','darwin'].includes(platform) || request?.mode!=='names' ||
     Object.keys(request).sort().join(',')!=='choice,mode' || typeof request.choice!=='string' ||
     !/^[a-f0-9]{64}$/.test(request.choice))return empty('invalid');
  const rows=offered.filter(n=>n.choice===request.choice);
  if(rows.length!==1 || rows[0].blocked)return empty('changed');
  const [sender]=rows;
  if(sender.wired && !wiredSuggestions(sender,platform))return empty('invalid');
  return readNameList(signal,()=>native(sender,signal));
}

// AP has no Smart sender. Query names before switching to the hotspot; never
// expose station details or use a chosen name as evidence of a connection.
export async function apNetworkNames(signal,refresh=false,{platform=process.platform,run=exec,binding}={}){
  if(signal.aborted || !['win32','darwin'].includes(platform))return [];
  const result=await readNameList(signal,async()=>{
    if(platform==='win32')return readWindowsNames(refresh===true,signal,run);
    const {readMacWifi,macNetworkNames}=await import('./setup-mac.js');
    const rows=await readMacWifi({binding,hints:true,requireComplete:true,signal});
    if(signal.aborted || rows.length!==1)return null;
    const [row]=rows;
    return macNetworkNames({...row,ssid:ssidHint(row.ssid64)},binding);
  });
  return result.names;
}
async function readNameList(signal,read){
  const empty=(status,error=0)=>({status,error,names:[]});
  let abort;
  try{
    const stop=new Promise(resolve=>{abort=()=>resolve(null);signal.addEventListener('abort',abort,{once:true});});
    const result=await Promise.race([stop,read()]);
    if(signal.aborted)return empty(signal.reason?.name==='TimeoutError'?'timeout':'cancelled');
    const {status,error,names}=result;
    if(!Number.isInteger(error) || error<0 || error>0xffffffff)return empty('invalid');
    if(hintFailures.has(status))return empty(status,error);
    if(error || !['ok','recent'].includes(status) || !Array.isArray(names) || names.length>128)return empty('invalid');
    const unique=new Set();
    for(const value of names){
      const name=ssidHint(value);
      if(!validSmartName(name) || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name) ||
         /^(?:<(?:redacted|private|hidden|unknown(?: ssid)?|null)>|\[redacted\]|\(null\)|redacted|unknown ssid)$/i.test(name.trim()))continue;
      unique.add(name);
    }
    return {status:unique.size?status:'no-match',error:0,names:[...unique].sort((a,b)=>a.localeCompare(b))};
  }catch(err){return empty(err?.killed || err?.code==='ETIMEDOUT'?'timeout':'unavailable');}
  finally{signal.removeEventListener('abort',abort);}
}
export async function radioReport(offered,request,signal,{platform=process.platform,native=nativeRadioHints}={}){
  const empty=(status,error=0)=>({status,error,radios:[]});
  if(!['win32','darwin'].includes(platform) || !request || signal.aborted ||
      Object.keys(request).sort().join(',')!=='choice,refresh,ssid')return empty('invalid');
  const {choice,ssid,refresh}=request;
  if(typeof choice!=='string' || !/^[a-f0-9]{64}$/.test(choice) || !validSmartName(ssid) || typeof refresh!=='boolean')return empty('invalid');
  const rows=offered.filter(n=>n.choice===choice);
  const sender=rows[0];
  if(rows.length!==1 || sender.blocked)return empty('changed');
  if(sender.wired===true){
    if(!refresh || !wiredSuggestions(sender,platform))return empty('invalid');
  }else if(!sender.crossBand || !['5','6'].includes(sender.band) || !usableMac(sender.bssid) || sender.ssid!==ssid)return empty('changed');
  let abort;
  try{
    const stopped=new Promise(resolve=>{abort=()=>resolve(null);signal.addEventListener('abort',abort,{once:true});});
    const reply=await Promise.race([stopped,native(sender,ssid,refresh,signal)]);
    if(signal.aborted)return empty(signal.reason?.name==='TimeoutError'?'timeout':'cancelled');
    // CoreWLAN returns a filtered array. Windows additionally reports the native outcome.
    const legacy=Array.isArray(reply),list=legacy?reply:reply?.matches;
    if(!Array.isArray(list) || list.length>128)return empty('invalid');
    const status=legacy?(list.length?'ok':'unavailable'):reply.status,error=legacy?0:reply.error;
    if(!Number.isInteger(error) || error<0 || error>0xffffffff)return empty('invalid');
    if(!list.length)return hintFailures.has(status)?empty(status,error):empty('unavailable');
    if(error!==0 || !['ok','recent'].includes(status))return empty('invalid');
    const radios=new Map();
    for(const row of list){
      if(!usableMac(row?.bssid) || !Number.isInteger(row.dbm) || row.dbm < -127 || row.dbm>0)continue;
      const id=row.bssid.toLowerCase();
      if(id===sender.bssid.toLowerCase())continue;
      if(!radios.has(id) || radios.get(id).dbm<row.dbm)radios.set(id,{bssid:id,dbm:row.dbm});
    }
    if(!radios.size)return empty('invalid');
    return {status,error,radios:[...radios.values()].sort((a,b)=>b.dbm-a.dbm || a.bssid.localeCompare(b.bssid))};
  }catch(err){
    return empty(err?.killed || err?.code==='ETIMEDOUT' || signal.reason?.name==='TimeoutError'?'timeout':'unavailable');
  }finally{signal.removeEventListener('abort',abort);}
}
export async function radioHints(...args){return (await radioReport(...args)).radios;}

// Read only active adapter metadata. Do not infer a wired path from an empty
// WLAN inventory: it can also mean a denial, a timeout or a disconnected NIC.
const wiredInventory=`$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$routes=@(Get-NetRoute -AddressFamily IPv4 -PolicyStore ActiveStore | Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' -and $_.NextHop -ne '0.0.0.0' })
$profiles=@(Get-NetConnectionProfile)`;
const ethernetScript=`${wiredInventory}
$ips=@(Get-NetIPAddress -AddressFamily IPv4)
$rows=@(foreach ($nic in @(Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and $_.InterfaceType -eq 6 })) {
  $index=$nic.ifIndex
  $src=@($ips | Where-Object { $_.InterfaceIndex -eq $index })
  if ($src.Count -ne 1 -or $src[0].AddressState -ne 'Preferred' -or $src[0].SkipAsSource) { continue }
  $profile=@($profiles | Where-Object { $_.InterfaceIndex -eq $index })
  $route=@($routes | Where-Object { $_.InterfaceIndex -eq $index })
  if ($route.Count -gt 1) { continue }
  [pscustomobject]@{ Name=$nic.Name; InterfaceDescription=$nic.InterfaceDescription; HardwareInterface=$nic.HardwareInterface;
    InterfaceType=$nic.InterfaceType; Index=$index; Guid=([guid]$nic.InterfaceGuid).ToString(); Mac=$nic.MacAddress;
    Address=$src[0].IPAddress; Prefix=$src[0].PrefixLength; DefaultRoute=($route.Count -eq 1);
    Gateway=$(if ($route.Count -eq 1) { $route[0].NextHop } else { '' });
    Private=($profile.Count -eq 1 -and $profile[0].InterfaceAlias -ceq $nic.Name -and $profile[0].NetworkCategory -eq 'Private') }
})
ConvertTo-Json -Compress -InputObject $rows`;
export async function readWindowsEthernet(run=exec,signal){
  return windowsQuery(run,ethernetScript,{},signal);
}

// The key stays native. A manual target is not an observed radio. Pin the
// actual egress and its private profile instead, including the Hyper-V uplink.
function wiredSender(sender,rows,inventory,trace){
  const {interface:name,localIp}=sender;
  const matches=inventory.filter(a=>a?.Name===name);
  if(matches.length!==1 || rows.filter(r=>r.interface===name).length!==1)return;
  const [nic]=matches;
  const kind=windowsAdapterKinds(matches).get(name);
  if(!['Ethernet','Ethernet (Hyper-V)'].includes(kind) || nic.InterfaceType!==6)return;
  if(nic.Private!==true){trace?.('wired-profile',sender);return;}
  const {Guid:id,Index:index,Mac:mac,Gateway:gateway,DefaultRoute:routed}=nic;
  if(typeof id!=='string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id) || !/[1-9a-f]/i.test(id) ||
    !Number.isSafeInteger(index) || index<1 || typeof mac!=='string' || !usableMac(mac.replaceAll('-',':')) ||
    inventory.filter(a=>a?.Index===index || (typeof a?.Guid==='string' && a.Guid.toLowerCase()===id.toLowerCase())).length!==1 ||
    nic.Address!==localIp || nic.Prefix!==Math.clz32(~asUint(rows.find(r=>r.address===localIp).netmask)) ||
    typeof routed!=='boolean' || (routed?!subnet(rows,name,localIp)(gateway):gateway!==''))return;
  trace?.('wired',sender);
  return {...sender,wired:true,wiredKind:kind,wiredKey:wiredKey(kind,sender.choice,nic),ssid:'',bssid:''};
}

// AP home verification uses the same positive Windows evidence as wired Smart,
// but never needs to query the radio or expose a sender choice to the renderer.
export function windowsWiredSenders(rows,inventory,trace){
  if(!Array.isArray(inventory) || inventory.length>128 || !inventory.length)return [];
  // The Smart 'wired' label asks for manual radio details; it is not an AP event.
  const rejected=(code,sender)=>{if(code==='wired-profile')trace?.(code,sender);};
  return smartSenders(rows).map(sender=>wiredSender(sender,rows,inventory,rejected)).filter(Boolean);
}

// Keep the OS evidence out of the request and response. The full adapter
// inventory runs at offer and again at Connect. Recheck the pin without a
// WLAN call during multicast, verification and the one-shot handoff.
function wiredKey(kind,choice,{Guid,Index,Mac,Gateway}){
  return createHash('sha256').update(JSON.stringify([kind,choice,Guid.toLowerCase(),Index,Mac.toLowerCase(),Gateway])).digest('hex');
}
const wiredCheckScript=`${wiredInventory}
$rows=@(foreach ($nic in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
  if ($nic.OperationalStatus -ne 'Up' -or [int]$nic.NetworkInterfaceType -ne 6) { continue }
  $props=$nic.GetIPProperties()
  $src=@($props.UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' })
  if ($src.Count -ne 1 -or $src[0].DuplicateAddressDetectionState -ne 'Preferred') { continue }
  $index=$props.GetIPv4Properties().Index
  $profile=@($profiles | Where-Object { $_.InterfaceIndex -eq $index })
  $gw=@($routes | Where-Object { $_.InterfaceIndex -eq $index })
  if ($gw.Count -gt 1) { continue }
  [pscustomobject]@{ Name=$nic.Name; Index=$index; Guid=([guid]$nic.Id).ToString();
    Mac=[BitConverter]::ToString($nic.GetPhysicalAddress().GetAddressBytes());
    Address=$src[0].Address.ToString(); Netmask=$src[0].IPv4Mask.ToString();
    Gateway=$(if ($gw.Count) { $gw[0].NextHop } else { '' });
    Private=($profile.Count -eq 1 -and $profile[0].InterfaceAlias -ceq $nic.Name -and $profile[0].NetworkCategory -eq 'Private') }
})
ConvertTo-Json -Compress -InputObject $rows`;
// Both AP and Smart consume only physical ports attested by listMacEthernetRows.
export function macWiredSender(port){
  if(typeof port?.interface!=='string' || !/^en\d+$/.test(port.interface) ||
     typeof port.macPort!=='string' || !/^[a-f0-9]{64}$/.test(port.macPort))return;
  const [sender]=smartSenders([port]);
  if(sender)return {...sender,wired:true,wiredKind:'mac-ethernet',wiredKey:port.macPort,ssid:'',bssid:''};
}
export function macPortOf(pinned){
  return pinned?.wired===true && pinned.wiredKind==='mac-ethernet'?pinned.wiredKey:undefined;
}
export async function checkWiredLink(pinned,signal,{list=listIPv4Interfaces,run=exec,binding}={}){
  if(pinned?.wired!==true || signal?.aborted)return false;
  try{
    if(pinned.wiredKind==='mac-ethernet'){
      const {listMacEthernetRows}=await import('./setup-mac.js');
      const rows=listMacEthernetRows({list,binding,signal});
      const row=rows.find(r=>r.interface===pinned.interface && r.address===pinned.localIp);
      return Boolean(!signal?.aborted && row && row.macPort===pinned.wiredKey && smartSenders([row])[0]?.choice===pinned.choice);
    }
    const records=await windowsQuery(run,wiredCheckScript,{},signal);
    if(!Array.isArray(records) || records.length>128 || signal?.aborted)return false;
    const matches=records.filter(r=>r.Name===pinned.interface || r.Address===pinned.localIp);
    if(matches.length!==1)return false;
    const [nic]=matches, rows=await list();
    const ips=rows.filter(r=>r.interface===pinned.interface || r.address===pinned.localIp);
    return !signal?.aborted && nic.Private===true && nic.Name===pinned.interface && nic.Address===pinned.localIp &&
      ips.length===1 && ips[0].netmask===nic.Netmask && smartSenders(ips)[0]?.choice===pinned.choice &&
      wiredKey(pinned.wiredKind,pinned.choice,nic)===pinned.wiredKey;
  }catch{return false;}
}
export function sameSmartSender(pinned,fresh,target){
  if(!pinned?.wired && !fresh?.wired)return sameRadio(pinned,fresh,target);
  return Boolean(pinned?.wired===true && fresh?.wired===true && !pinned.blocked && !fresh.blocked &&
    !pinned.ssid && !fresh.ssid && !pinned.bssid && !fresh.bssid &&
    pinned.choice===fresh.choice && pinned.interface===fresh.interface && pinned.localIp===fresh.localIp &&
    pinned.wiredKind===fresh.wiredKind && typeof pinned.wiredKey==='string' &&
    /^[a-f0-9]{64}$/.test(pinned.wiredKey) && pinned.wiredKey===fresh.wiredKey &&
    target.ssid && target.ssid!=='Tittle-AP' && usableMac(target.bssid));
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
// WLAN association must independently match the selected adapter and target.
function smartSenders(rows,trace) {
  const senders=[];
  for(const {interface:name,address,netmask} of rows) {
    try { subnet(rows,name,address); } catch { trace?.('invalid-ip',{interface:name,localIp:address});continue; }
    const choice=createHash('sha256').update(JSON.stringify([name,address,netmask])).digest('hex');
    senders.push({choice,interface:name,localIp:address});
  }
  return senders;
}
export function ssidHint(base64) {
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
// A channel number alone is ambiguous (e.g. channel 1 also exists on 6 GHz).
// Windows supplies the matched BSS primary frequency; CoreWLAN supplies a band.
function frequencyBand(mhz){
  if(!Number.isInteger(mhz))return 'unknown';
  if(mhz===2484 || (mhz>=2412 && mhz<=2472 && (mhz-2412)%5===0))return '2.4';
  if(mhz>=5160 && mhz<=5885 && mhz%5===0)return '5';
  if(mhz===5935 || (mhz>=5955 && mhz<=7115 && (mhz-5955)%20===0))return '6';
  return 'unknown';
}
function observedBand({band,frequencyMHz,otherBand,channel}){
  const observed=frequencyBand(frequencyMHz);
  if(band===undefined)band=observed;
  if(!['2.4','5','6'].includes(band) || (frequencyMHz!=null && observed!==band) ||
    (otherBand!=null && otherBand!==(band!=='2.4')))return 'unknown';
  if(channel!=null){
    if(!Number.isInteger(channel) || channel<1 || channel>233)return 'unknown';
    const center=band==='2.4'?(channel===14?2484:2407+channel*5):
      band==='5'?5000+channel*5:channel===2?5935:5950+channel*5;
    if(frequencyBand(center)!==band || (frequencyMHz!=null && frequencyMHz!==center))return 'unknown';
  }
  return band;
}
export async function smartNetworks({platform=process.platform,read=platform==='darwin'?macHints:readWindowsWlan,
  list=rowsFor(platform),readWired=read===readWindowsWlan?readWindowsEthernet:undefined,trace,onDenied,onLink,signal}={}) {
  if(!['win32','darwin'].includes(platform)) return [];
  const wired=platform==='win32' && readWired ? Promise.resolve().then(()=>readWired()).catch(()=>null) : [];
  let records=[];
  trace?.('lookup');
  try {
    const result=read===readWindowsWlan ? await read(undefined,trace,onDenied,{includeBand:true,onLink,signal}) : await read();
    if(onLink && platform==='darwin' && read===macHints)onLink((await import('./setup-mac.js')).macLinkState());
    if(Array.isArray(result))records=result;
    else trace?.('lookup-failed');
    if(read!==readWindowsWlan && !records.length)trace?.('no-records');
  } catch (error) { trace?.(error?.killed===true?'lookup-timeout':'lookup-failed'); }
  const hintCount=n=>Number(Boolean(n.ssid))+Number(Boolean(n.bssid));
  const inventory=await wired;
  const valid=Array.isArray(inventory) && inventory.length<=128;
  if(!valid)trace?.('wired-lookup');
  const rows=await list();
  const senders=smartSenders(rows,trace);
  if(!senders.length)trace?.('no-ip');
  const macWired=platform==='darwin' && readWired!==null;
  const canSuggest=macWired && (await import('./setup-mac.js')).macSuggestionsAllowed();
  const networks=senders.flatMap(sender=>{
    const matches=records.filter(r=>r?.localIp===sender.localIp);
    const hint=matches.length===1 && matches[0].interface===sender.interface ? matches[0] : null;
    if(!hint){
      if(macWired && !matches.length && !records.some(r=>r?.interface===sender.interface)){
        const port=rows.find(r=>r.interface===sender.interface && r.address===sender.localIp);
        const option=macWiredSender(port);
        if(option){
          trace?.('wired',sender);
          return {...option,manualOnly:!canSuggest};
        }
      }
      if(platform==='win32' && valid && inventory.length && !matches.length && !records.some(r=>r?.interface===sender.interface)){
        const option=wiredSender(sender,rows,inventory,trace);
        if(option)return option;
      }
      trace?.(!matches.length?'no-match':matches.length>1?'ambiguous-match':'wrong-name',sender);
      return [];
    }
    const bssid=usableMac(hint.bssid)?hint.bssid.toLowerCase():'';
    const ssid=ssidHint(hint.ssid64);
    const band=observedBand(hint), high=band==='5' || band==='6';
    const blocked=Boolean(band==='unknown' || (high && (!ssid || !bssid)) ||
      (hint.ssid64 && !ssid.trim()) || (hint.bssid && !bssid) || ssid==='Tittle-AP' ||
      ['invalid-bssid','association-changed','read-error','no-match'].includes(hint.bssidReason));
    if(trace){
      trace(blocked?'blocked':'eligible',{interface:sender.interface,localIp:sender.localIp,ssid,bssid});
      if(blocked){
        if(ssid==='Tittle-AP')trace('hotspot');
        else if(['association-changed','read-error','redacted'].includes(hint.bssidReason))trace(hint.bssidReason);
        else if(hint.otherBand===true && band==='unknown')trace('wrong-band');
        else if(band==='unknown')trace('unknown-band');
        else trace('bad-identity');
      }else if(!bssid)trace(hint.bssidReason==='redacted'?'redacted':'missing-radio');
    }
    return {...sender,ssid,bssid,band,...(blocked?{blocked:true}:high?{crossBand:true}:{}),...(platform==='darwin' && !bssid?{
      bssidReason:!hint?'no-match':isMacBssidReason(hint.bssidReason)?hint.bssidReason:'no-bssid'
    }:{})};
  }).sort((a,b)=>hintCount(b)-hintCount(a));
  if(!networks.some(n=>!n.blocked))trace?.('no-sender');
  return networks;
}
// Recheck the observed association, never the BSSID typed for the Tittle.
// On 2.4 GHz only, manual fields can fill genuinely withheld observations.
export function sameRadio(pinned,fresh,target){
  if(!pinned || !fresh || pinned.wired || fresh.wired || pinned.blocked || fresh.blocked ||
    typeof pinned.choice!=='string' || !pinned.choice || typeof pinned.interface!=='string' || !pinned.interface ||
    !isIPv4(pinned.localIp) || pinned.choice!==fresh.choice || pinned.interface!==fresh.interface || pinned.localIp!==fresh.localIp ||
    ![pinned.ssid,pinned.bssid,fresh.ssid,fresh.bssid].every(field=>typeof field==='string') ||
    pinned.band!==fresh.band || !validSmartName(target?.ssid) || !usableMac(target.bssid) ||
    (pinned.ssid && pinned.ssid!==fresh.ssid) || (fresh.ssid && fresh.ssid!==target.ssid) ||
    (pinned.bssid && pinned.bssid!==fresh.bssid))return false;
  const bssid=target.bssid.toLowerCase();
  if(pinned.band==='2.4')return !pinned.crossBand && !fresh.crossBand && (!fresh.bssid || fresh.bssid===bssid);
  return (pinned.band==='5' || pinned.band==='6') && pinned.crossBand===true && fresh.crossBand===true &&
    pinned.ssid===target.ssid && usableMac(pinned.bssid) && pinned.bssid.toLowerCase()!==bssid;
}
export async function listSmartSenders() {
  return ['win32','darwin'].includes(process.platform)?smartSenders(await rowsFor(process.platform)()):[];
}
const validText=(text,min,max)=>typeof text==='string' && !/[\0\r\n\uD800-\uDFFF]/u.test(text) &&
  Buffer.byteLength(text)>=min && Buffer.byteLength(text)<=max;
function validSmartName(ssid){
  return validText(ssid,1,32) && ssid.trim()!=='' && ssid!=='Tittle-AP';
}
export function validSmartTarget({ssid,bssid,password}) {
  return usableMac(bssid) && validSmartName(ssid) && (password==='' || validText(password,8,63));
}
function usableMac(mac) {
  return typeof mac === 'string' && mac.length === 17 && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac) &&
    mac !== '00:00:00:00:00:00' && mac !== '02:00:00:00:00:00' && !(parseInt(mac.slice(0,2),16)&1);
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
export async function prepareSmartReceiver(choice,signal,env=LIVE,trace=()=>{},pin) {
  const darwin=env.platform==='darwin' && pin?.choice===choice && Boolean(macPortOf(pin));
  if((env.platform!=='win32' && !darwin) || typeof choice!=='string' || choice.length!==64 || !/^[a-f0-9]+$/.test(choice)) return {ready:false};
  const current=async()=>{
    const rows=await env.list();
    const matches=smartSenders(rows).filter(n=>n.choice===choice);
    if(matches.length!==1)return;
    if(darwin && !rows.some(r=>r.interface===pin.interface && r.address===pin.localIp &&
       r.macPort===macPortOf(pin) && matches[0].interface===pin.interface && matches[0].localIp===pin.localIp))return;
    return matches[0];
  };
  try {
    const sender=await current();
    if(!sender || signal?.aborted){trace(signal?.aborted?'cancelled':'adapter-changed');return {ready:false};}
    if(!darwin && await env.privateProfile(sender,signal)!==true){trace('profile');return {ready:false};}
    if(!await current() || signal?.aborted){trace(signal?.aborted?'cancelled':'adapter-changed');return {ready:false};}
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
      rx.on('error',e=>{trace(e?.code==='EADDRINUSE'?'port-busy':'bind-failed');stop(false);});
      try { rx.bind(bindAddress(REPLY_PORT,sender.localIp),()=>stop(true)); } catch { stop(false); }
    });
  } catch { return {ready:false}; }
}

// These are independent, read-only OS checks. Never cache either result or
// allow a completed route lookup alone to authorize a status or Finish write.
export async function checkWindowsWifiPath(ctx,directRoute,recheckRadio,trace){
  if(ctx.signal.aborted)return false;
  trace('smart-path');
  async function check(read,arg,label){
    const ok=await read(arg);
    if(ok===true && !ctx.signal.aborted)trace(label);
    return ok;
  }
  const [direct,stable]=await Promise.all([
    check(directRoute,ctx,'smart-route-ok'),check(recheckRadio,ctx.signal,'smart-wifi-ok')
  ]);
  if(ctx.signal.aborted)return false;
  if(direct!==true){trace('bad-route');return false;}
  if(stable!==true){trace('adapter-changed');return false;}
  return true;
}

// Trusted in-process test seam only. Nothing in a setup request sets transports,
// interface inventories, destinations, time limits, or clock implementations.
export function createSmartRunner(env=LIVE) {
  let busy=false;
  return async function runSmart(options) {
    if(busy) throw failure('SMART_BUSY');
    if(!['win32','darwin'].includes(env.platform)) throw failure('SMART_ADAPTER');
    let encoded,choice,iface,localIp,bssid,signal,onStage,confirmSmart;
    try {
      ({choice,interface:iface,localIp,bssid,signal,onStage,confirmSmart}=options);
      if(options.confirmed!==true || !validSmartTarget(options) || (signal!==undefined && !(signal instanceof AbortSignal)) ||
        (onStage!==undefined && typeof onStage!=='function')) throw failure('SMART_INPUT');
      bssid=bssid.toLowerCase();
    } catch { throw failure('SMART_INPUT'); }
    if(signal?.aborted) throw failure('SMART_CANCELLED');
    try { encoded=(env.encode??encodeEsptouch)(options); } catch { throw failure('SMART_INPUT'); }
    busy=true;
    const credentials=traffic('Smart credentials','UDP'),reply=traffic('Smart reply','UDP');
    let rx,tx,vetoed=false,finishAttempted=false;
    let settled=false,finish,deadline,next,armed=false,first,collect,watch,attempted=false,ignored=false;
    const outcome=new Promise(resolve=>{finish=(code,value)=>{
      if(settled) return;
      settled=true;
      resolve({code,value});
    };});
    const completionController=new AbortController();
    const cancel=()=>{completionController.abort();finish('SMART_CANCELLED');};
    const timeout=()=>{credentials('timeout');completionController.abort();finish('SMART_TIMEOUT');};
    const stopAt=Math.min(options.stopAt ?? Infinity,env.now()+60000);
    const expired=()=>{ if(env.now()>=stopAt) finish('SMART_TIMEOUT'); return settled; };
    const io=()=>finish('SMART_IO');
    // Progress is advisory. Never await caller code or propagate/log its errors.
    function stage(label) {
      try { Promise.resolve(onStage?.(label)).catch(()=>{}); } catch { /* observer */ }
    }
    // Settling the initial collection only stops TX. Keep observing through the
    // last synchronous Finish gate. Once attempted, don't abort an in-flight ACK:
    // its evidence survives, but ambiguity still denies automatic handoff.
    function veto(reason){
      if(vetoed)return;
      vetoed=true;
      if(!finishAttempted)completionController.abort();
      stage(reason);
      finish(null,{ambiguous:true});
    }
    const bind=(s,port)=>new Promise(resolve=>{
      s.on('error',err=>{
        if(s===rx && settled && first)return veto('io-error');
        finish(err?.code==='EADDRINUSE'?'SMART_PORT':'SMART_IO');
      });
      s.bind(bindAddress(port,localIp),resolve);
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
        if(expired())return;
      } catch { finish('SMART_ADAPTER'); return; }
      rx=env.socket();await bind(rx,REPLY_PORT);
      if(expired()) return;
      tx=env.socket();await bind(tx,0);
      if(expired()) return;
      tx.setMulticastInterface(localIp); tx.setMulticastTTL(1); tx.setMulticastLoopback(false);
      rx.on('message',(frame,from)=>{
        reply('receive',from?.address,from?.port);
        if(vetoed || completionController.signal.aborted || env.now()>=stopAt)return;
        const value=candidate(frame,from,encoded.marker,isPeer,bssid);
        if(!value){if(!ignored)stage('bad-reply');ignored=true;return;}
        // A matching marker received before one complete sequence is stale.
        // Stop the stream at the first timely answer; leave the receiver open
        // for competing reports rather than silently accepting the first one.
        if(!armed){stage('early-reply');return finish('SMART_IO');}
        if(first){
          if(first.ip!==value.ip || first.mac!==value.mac)veto('ambiguous');
          return;
        }
        first=value;env.clear(next);
        collect=env.later(()=>finish(null,first),2000);
      });
      async function watchRadio(){
        if(expired() || first)return;
        try{if(!await options.recheckRadio())return finish('SMART_ADAPTER');}
        catch{return finish('SMART_ADAPTER');}
        if(!expired() && !first)watch=env.later(watchRadio,1000);
      }
      if(options.recheckRadio && !await options.recheckRadio())return finish('SMART_ADAPTER');
      if(expired())return;
      if(options.recheckRadio)watch=env.later(watchRadio,1000);
      stage('sending');
      const start=env.now();
      let guide=true,until=start+2000,pos=0,index=0,group=0;
      // One outstanding UDP send, one timer. Never catch up in a burst after a stall.
      function step() {
        if(expired() || first || env.now()-start>=45000) return;
        if(options.authorized && !options.authorized())return finish('SMART_CANCELLED');
        const n=group%100+1, size=guide?encoded.guide[pos]:encoded.data[index+pos];
        try {
          if(!attempted){attempted=true;stage('attempted');}
          credentials('send',undefined,7001); // Never pass encoded sizes or multicast sequence into the log.
          tx.send(Buffer.alloc(size,0x31),7001,`234.${n}.${n}.${n}`,err=>{
            if(expired() || first) return;
            if(err) {credentials('error',undefined,7001,undefined,err.code);return io();}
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
      if(!Number.isFinite(stopAt) || env.now()>=stopAt){encoded.data.fill(0);throw failure('SMART_TIMEOUT');}
      deadline=env.later(timeout,Math.ceil(stopAt-env.now()));
      signal?.addEventListener('abort',cancel,{once:true});
      start().catch(io);
      let code,value;
      try { ({code,value}=await outcome); }
      finally {
        env.clear(next);env.clear(collect);env.clear(watch);
        encoded.data.fill(0);
        if(tx)await close(tx);
      }
      if(code) throw failure(code);
      if(vetoed || value.ambiguous)return {ambiguous:true};
      stage('reported');
      let completion='unverified';
      const completionSignal=completionController.signal;
      if(!completionSignal.aborted && env.now()<stopAt && typeof options.beforeFinish==='function') {
        try {
          // Recheck the original sender token and current subnet, including local aliases.
          const windowsWifi=env.platform==='win32' && options.wired===false;
          const onLink=async(scope=completionSignal)=>{
            const live=()=>!scope.aborted && !completionSignal.aborted && env.now()<stopAt;
            const senderNow=async()=>{
              const current=await env.list();
              if(!live())return;
              const rows=env.allLocal ? await env.allLocal() : current;
              if(!live() || !smartSenders(current).some(n=>n.choice===choice && n.interface===iface && n.localIp===localIp) ||
                  !subnet(rows,iface,localIp)(value.ip))return;
              return current.find(row=>row.address===localIp && row.interface===iface);
            };
            if(!windowsWifi && !options.wired && options.recheckRadio && (!await options.recheckRadio() || !live()))return false;
            if(windowsWifi)stage('smart-inventory');
            const sender=await senderNow();
            if(!sender || !live())return false;
            // macOS already inspects the effective route in readMacNeighbor.
            // A Windows ARP cache hit is not evidence of the current next hop.
            if(env.platform==='darwin' && options.wired){
              if(!options.macPort || !await options.recheckRadio(scope) || !live())return false;
              const direct=await env.directRoute({ip:value.ip,localIp,interface:iface,netmask:sender.netmask,signal:scope,mac:value.mac});
              return direct===true && live() && Boolean(await senderNow()) && live();
            }
            if(env.platform==='win32'){
              const ctx={ip:value.ip,localIp,interface:iface,netmask:sender.netmask,signal:scope};
              if(windowsWifi){
                if(!await checkWindowsWifiPath(ctx,env.directRoute,options.recheckRadio,stage) || !live())return false;
              }else{
                const [direct,stable]=await Promise.all([env.directRoute(ctx),options.wired?options.recheckRadio(scope):true]);
                if(!live())return false;
                if(direct!==true){stage('bad-route');return false;}
                if(stable!==true){stage('adapter-changed');return false;}
              }
              const valid=Boolean(await senderNow()) && live();
              if(windowsWifi && valid)stage('smart-inventory-ok');
              return valid;
            }
            return true;
          };
          const beforeFinish=device=>{
            if(vetoed || finishAttempted || completionSignal.aborted || env.now()>=stopAt ||
              options.beforeFinish(device)!==true)return false;
            finishAttempted=true;
            return true;
          };
          const reply=await env.completeSmart({...value,localIp,interface:iface,signal:completionSignal,
            macPort:options.macPort,windowsWifi,windowsWired:env.platform==='win32' && options.wired===true,
            stopAt,confirmSmart,beforeFinish,onLink,trace:stage});
          if(reply==='not-sent' || reply==='unconfirmed' || (reply==='confirmed' && finishAttempted && !completionSignal.aborted && env.now()<stopAt)) completion=reply;
        } catch { /* No verified outcome. Preserve only the reported address. */ }
      }
      if(signal?.aborted) throw failure('SMART_CANCELLED');
      if(vetoed && !finishAttempted)return {ambiguous:true};
      return {ip:value.ip,completion,...(completion==='confirmed'?{mac:value.mac}:{}),...(vetoed?{ambiguous:true}:{})};
    } finally {
      env.clear(deadline);
      signal?.removeEventListener('abort',cancel);
      if(rx)await close(rx);
      busy=false;
    }
  };
}

export const runSmart=createSmartRunner();