import {playbackRequest,playbackLabel} from '../public/mode-log-fields.js';
import { constants, networkInterfaces, release } from 'node:os';
import { isIP } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { errorMonitor } from 'node:events';
import { createRequire } from 'node:module';

const {version, buildNumber} = createRequire(import.meta.url)('../../package.json');
const releaseReplyBytes = false;
const steps = new Set(['credentials','address-report','finish','setup']);
const directions = new Set(['send','receive','local']);
const outcomes = new Set(['attempt','socket-error','write-error','invalid','rejected','acknowledged','fragment','reported','received','timeout','unconfirmed']);

// Request consent is not a recorder. Arm a single callback only around the
// optional current-mode read after identification; never observe raw TCP data.
const probeScope=new AsyncLocalStorage(), consent=Symbol('scoped probe reply');
export const withProbeReplyConsent=action=>releaseReplyBytes ? probeScope.run(consent,action) : action();
export async function readProbeMode(peer,read){
  if(probeScope.getStore()!==consent)return {mode:await read()};
  let reply;
  const mode=await probeScope.run({peer,accept:(mode,frame)=>{reply={mode,hex:frame.toString('hex')};}},read);
  return {mode,...(reply && reply.mode===mode ? {probeReplyHex:reply.hex} : {})};
}
// The fixed-frame parser takes this sink when opening its socket. Completion
// can run in a different async context; it must never select a different sink.
export function validatedProbeReplySink(peer){
  const read=probeScope.getStore();
  return read?.peer===peer ? read.accept : undefined;
}

const scope = new AsyncLocalStorage();
// Each request owns its context, including late socket callbacks. Never bind by IP alone.
function identify(ctx,info) {
  if (!ctx || !info || !playbackLabel(info)) return;
  ctx.playback=info;
  if (ctx.requested && !info.probe) ctx.requested.playback=info;
}
export function notePlaybackRequest(body) {
  const ctx=scope.getStore();
  if (ctx) identify(ctx,playbackRequest(ctx.operation,body));
}
export function noteOriginalSlot(id,version) {
  const ctx=scope.getStore();
  if (ctx?.playback?.originalSlug) identify(ctx,{...ctx.playback,id,version});
}
// Resolve only a complete, matching current-mode report, never a recent request.
export async function resolveProbePlayback(device,lookup) {
  const ctx=scope.getStore(), info=ctx?.playback;
  if (!info?.probe || info.kind!=='Animation' || device?.currentMode!==info.kind ||
      ctx.reportPeer!==device.ipAddress || typeof device.macAddress!=='string' ||
      playbackLabel({...info,probe:false})) return;
  try {
    const slug=await lookup(device.ipAddress,device.macAddress.toUpperCase(),info.id,info.version);
    if (slug && playbackRequest('Animation',{originalSlug:slug})) info.originalSlug=slug;
  } catch { /* Unavailable or invalid ledger: keep the numeric readback only. */ }
}
export function notePlaybackResult(result) {
  const ctx=scope.getStore();
  if (!ctx?.playback) return;
  if (ctx.operation==='Animation' && ['selected-cached','uploaded'].includes(result?.outcome)) ctx.playbackOutcome=result.outcome;
  if (ctx.operation==='Clock / Music') {
    if (result?.modeAckVerified===true && result.uploadAckVerified!==true) ctx.playbackOutcome='mode-ack';
    if (result?.uploadAckVerified===true && result.modeAckVerified===false) ctx.playbackOutcome='uploaded';
  }
}
const routes = new Map(Object.entries({
  '/api/scan':'Discover','/api/probe':'Probe','/api/light':'Lamp','/api/off':'Off','/api/rename':'Rename',
  '/api/studio/modes/start':'Clock / Music','/api/studio/device/play':'Animation',
  '/api/studio/weather/start':'Weather','/api/setup/start':'Setup',
  '/api/setup/ap-find':'AP recovery','/api/setup/ap-choose':'AP recovery'
}));
const wireSteps = new Set(['status','current mode','device info','command','broadcast','callback','playback','mode exchange','Smart credentials','Smart reply','setup verification','setup finish']);
const noop = () => {};

// Separate from both the process-wide setup log and the validated probe frame.
// Take the sink when registering a Tittle receive callback, not when it fires.
// It is not a peer verifier: discovery must qualify its sender and payload
// before invoking it. Never feed outbound, provisioning or generic HTTP I/O.
const receiveScope = new AsyncLocalStorage();
export function captureReceivedBytes(protocol, inactive=noop, {desktop=true}={}) {
  // Bind when opening the socket. Hosted requests keep their response-local
  // collector; desktop diagnostics never travel in a control response.
  const collect=receiveScope.getStore() ?? (desktop && scope.getStore()?.collect);
  return collect && (protocol==='TCP' || protocol==='UDP') ? bytes=>collect(protocol,bytes) : inactive;
}
const maxReceivedBytes=64*1024, maxReceiveRecords=512;
export function createReceivedCollector() {
  let records=[],remaining=maxReceivedBytes,omittedBytes=0;
  function collect(protocol,bytes) {
    if(!records || !Buffer.isBuffer(bytes) || !bytes.length)return;
    const take=records.length<maxReceiveRecords ? Math.min(remaining,bytes.length) : 0;
    if(take){records.push({protocol,hex:bytes.toString('hex',0,take)});remaining-=take;}
    omittedBytes=Math.min(Number.MAX_SAFE_INTEGER,omittedBytes+bytes.length-take);
  }
  return {
    run:action=>releaseReplyBytes ? receiveScope.run(collect,action) : action(),
    finish(){const result={records,omittedBytes};records=null;return result;}
  };
}
// Only the caller's authorized device dispatch can supply TCP metadata. Keep
// the final ACK/error when a transfer would overflow the response header.
const summarySteps=new Set(['status','device info','current mode','command','playback','mode exchange']);
export async function withTransportSummary(route,res,action,trace=true) {
  // The primary hosted viewer already has a dedicated event recorder.
  if(scope.getStore())return action();
  const events=[];
  let omitted=0, active=true;
  function add(e) {
    if(!active || res.destroyed || e.protocol!=='TCP' || e.port!==9999 || !summarySteps.has(e.step) ||
       isIP(e.peer)!==4 || !['send','receive','error','timeout'].includes(e.direction))return;
    if(events.length===32){events.shift();omitted++;}
    events.push([Date.now(),e.direction,e.step,'TCP',e.peer,e.port,e.bytes??null]);
  }
  const ctx={operation:routes.get(route),add:trace?add:noop,diagnostics:()=>null};
  try {return await scope.run(ctx,action);}
  finally {
    active=false;
    if(ctx.playback && !res.destroyed && !res.headersSent)
      res.setHeader('X-Lumatess-Playback',JSON.stringify({...ctx.playback,outcome:ctx.playbackOutcome}));
    if(events.length && !res.destroyed && !res.headersSent)
      res.setHeader('X-Lumatess-Transport',JSON.stringify({events,omitted}));
  }
}

// Capture the request's recorder when registering a socket, not when its reply fires.
export function traffic(step,protocol) {
  const ctx=scope.getStore();
  if (!ctx || ctx.add===noop || !wireSteps.has(step) || !['TCP','UDP'].includes(protocol)) return noop;
  return (direction,peer,port,bytes,code) => {
    if (!['send','receive','error','timeout'].includes(direction)) return;
    const entry={operation:ctx.operation,step,protocol,direction,
      outcome:({send:'write attempt',receive:'received',error:'socket error',timeout:'timeout'})[direction]};
    if (typeof peer==='string' && isIP(peer)) entry.peer=peer;
    if (Number.isInteger(port) && port>0 && port<=65535) entry.port=port;
    // Smart Setup encodes credentials in UDP lengths. Never retain those lengths.
    if (!step.startsWith('Smart ') && Number.isSafeInteger(bytes) && bytes>=0) entry.bytes=bytes;
    if (direction==='error' && typeof code==='string' && Object.hasOwn(constants.errno,code)) entry.code=code;
    ctx.add(entry);
  };
}
// Only the fixed current-mode parser uses this sink. No general payload recorder.
export function modeReplyLog(peer) {
  const ctx=scope.getStore();
  if(ctx?.operation!=='Probe' || !isIP(peer))return noop;
  const capture=ctx.diagnostics();
  return (outcome,details,modeFields)=>{
    const fields=capture ? details?.() : undefined;
    if (modeFields && ['Current mode: Animation','Current mode: Clock','Current mode: Music'].includes(outcome)) {
      ctx.reportPeer=peer;
      identify(ctx,{kind:outcome.slice('Current mode: '.length),id:modeFields.presetId,version:modeFields.presetVersion,probe:true});
    }
    if(outcome || fields)ctx.add({operation:'Probe',step:'current mode',direction:'local',peer,
      outcome:outcome || 'Unrecognized or incomplete mode reply',...(modeFields ? {modeFields} : {}),...fields});
  };
}
// Called only after the selected peer's complete default mode reply matched.
export function logUnreportedMode(peer,major,minor) {
  const ctx=scope.getStore();
  if(ctx?.operation!=='Probe' || !isIP(peer))return;
  const known=[major,minor].every(n=>Number.isInteger(n) && n>=0 && n<=255);
  ctx.add({operation:'Probe',step:'current mode',direction:'local',peer,
    outcome:'Cube replied; current mode not reported',...(known?{firmware:`${major}.${minor}`}:{})});
}
export function tcpTraffic(socket,step,peer,port) {
  const record=traffic(step,'TCP');
  if (record===noop) return noop;
  socket.on(errorMonitor,err=>record('error',peer,port,undefined,err?.code));
  socket.on('timeout',()=>record('timeout',peer,port));
  return (direction,length)=>record(direction,peer,port,length);
}

const unavailable='Unavailable';
const architectures=new Set(['arm','arm64','ia32','loong64','mips','mipsel','ppc','ppc64','riscv64','s390','s390x','x64']);
const systems=new Map([['win32','Windows'],['darwin','macOS'],['linux','Linux'],['freebsd','FreeBSD'],['openbsd','OpenBSD']]);
function runtime(value) {
  return allowed(value,/^\d{1,4}\.\d{1,4}\.\d{1,6}(?:\.\d{1,6})?$/)?value:unavailable;
}
const appVersion=allowed(version,/^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-beta\.\d{1,3}\.[1-9]\d{0,2}|(?:-beta\.\d{1,3})?(?:[-.]rc\.\d{1,3})?)$/)?version:unavailable;
const appBuild=Number.isSafeInteger(buildNumber) && buildNumber>=0?buildNumber:unavailable;
function kernelVersion(value) {
  // A custom kernel suffix can contain a host or builder name.
  return typeof value==='string' ? /^(\d{1,5}\.\d{1,5}\.\d{1,6})(?:[-+]|$)/.exec(value)?.[1] : undefined;
}
const distros=new Map([['alpine','Alpine Linux'],['debian','Debian Linux'],['ubuntu','Ubuntu Linux'],
  ['fedora','Fedora Linux'],['rhel','Red Hat Enterprise Linux'],['arch','Arch Linux'],['rocky','Rocky Linux']]);
function linuxName(text) {
  // Neither PRETTY_NAME nor an unknown distribution ID is safe to publish.
  if(typeof text!=='string')return 'Linux';
  const id=/^ID=(["']?)([a-z]+)\1$/m.exec(text)?.[2];
  const name=distros.get(id);
  const number=/^VERSION_ID=(["']?)(\d{1,4}(?:\.\d{1,3}){0,2})\1$/m.exec(text)?.[2];
  return name && number ? `${name} ${number}` : name ?? 'Linux';
}
function optional(read) {
  try{return read();}catch{return undefined;}
}
let localServer;
function serverFacts() {
  if(!localServer){
    const linux=process.platform==='linux';
    const docker=linux && existsSync('/.dockerenv');
    localServer={platform:process.platform,arch:process.arch,release:optional(release),docker,
      osRelease:linux ? optional(()=>readFileSync('/etc/os-release','utf8')) : undefined,
      revision:docker ? process.env.LUMATESS_IMAGE_REVISION : undefined};
  }
  return localServer;
}
// Construct a separate public allowlist, never a filtered copy of a log row.
export function publicServerEnvironment(bundled, facts=serverFacts()) {
  const {platform,arch,osRelease,revision}=facts;
  const docker=platform==='linux' && facts.docker===true;
  const kernel=kernelVersion(facts.release);
  const buildLabel=platform==='linux'?'Linux kernel':platform==='darwin'?'Darwin':'OS build';
  return {
    Platform:docker?'Docker':'Node.js',
    OS:platform==='linux'?linuxName(osRelease):systems.get(platform) ?? unavailable,
    'OS build':kernel?`${buildLabel} ${kernel}`:unavailable,
    Architecture:architectures.has(arch)?arch:unavailable,
    Runtime:`Node.js ${runtime(process.versions.node)}; Lumatess ${appVersion} build ${appBuild}`,
    Capabilities:`LAN discovery; TCP/UDP; native setup off${bundled===true?'; bundled modes':''}`,
    Deployment:docker?'Docker container (Node.js)':'Node.js server',
    Revision:docker && typeof revision==='string' && /^[a-f0-9]{40}$/i.test(revision)?revision.slice(0,12):unavailable
  };
}
const editions=new Map([['Core','Home'],['CoreN','Home N'],['CoreSingleLanguage','Home Single Language'],
  ['Professional','Pro'],['ProfessionalN','Pro N'],['ProfessionalEducation','Pro Education'],
  ['ProfessionalWorkstation','Pro for Workstations'],['Enterprise','Enterprise'],['EnterpriseN','Enterprise N'],
  ['EnterpriseS','Enterprise LTSC'],['Education','Education'],['EducationN','Education N']]);
function allowed(value,pattern) {
  return typeof value==='string' && pattern.test(value);
}
function windowsDetails(facts,kernel) {
  const edition=editions.get(facts.edition);
  const generation=edition && kernel?.startsWith('10.0.') ? (Number(kernel.split('.')[2])>=22000?'11':'10') : '';
  const feature=allowed(facts.displayVersion,/^(?:\d{2}H[12]|\d{4})$/)?facts.displayVersion:'';
  const update=allowed(facts.ubr,/^0x[\da-f]{1,5}$/i)?`.${Number(facts.ubr)}`:'';
  return {OS:['Windows',generation,edition,feature].filter(Boolean).join(' '),
    'OS build':kernel?kernel+update:unavailable};
}
function macDetails(facts,kernel,arch) {
  const model=allowed(facts.model,/^(?:Mac(?:Book(?:Air|Pro)?|mini|Pro|Studio)?|iMac(?:Pro)?)\d{1,2},\d{1,2}$/);
  const system=allowed(facts.systemVersion,/^\d{1,2}\.\d{1,2}(?:\.\d{1,3})?$/);
  const build=allowed(facts.macBuild,/^\d{2}[A-Z]\d{1,5}[a-z]?$/)?facts.macBuild:'';
  let architecture=arch;
  if(arch==='arm64')architecture='Apple Silicon; arm64 native';
  if(arch==='x64' && typeof facts.translated==='boolean')
    architecture=facts.translated?'Apple Silicon; x64 via Rosetta':'Intel; x64 native';
  return {
    Device:model?facts.model:unavailable, OS:system?`macOS ${facts.systemVersion}`:'macOS',
    'OS build':[build,kernel && `Darwin ${kernel}`].filter(Boolean).join('; ') || unavailable,
    Architecture:architecture
  };
}
function desktopEnvironment(platform,{desktop:f,bundled,winAPPrepare,macWifiAutofill}) {
  const kernel=kernelVersion(f.release);
  const arch=architectures.has(f.arch)?f.arch:unavailable;
  const cpu=f.translated===true?'arm64':new Map([['x86_64','x64'],['amd64','x64'],['arm64','arm64'],['aarch64','arm64'],['i386','ia32']]).get(f.machine);
  const dimensions=[f.width,f.height].every(n=>Number.isInteger(n) && n>0 && n<=65535);
  const scale=Number.isFinite(f.scale) && f.scale>=0.1 && f.scale<=10 ? ` at ${Number(f.scale.toFixed(2))}x` : '';
  const capabilities=['LAN discovery','Smart setup','AP setup'];
  if(winAPPrepare)capabilities.push('Windows AP preflight');
  if(macWifiAutofill)capabilities.push('macOS Wi-Fi autofill');
  if(bundled)capabilities.push('bundled modes');
  return {
    ...(platform==='darwin' ? macDetails(f,kernel,arch) : {Device:unavailable, ...windowsDetails(f,kernel),
      Architecture:cpu && cpu!==arch?`${cpu} CPU; ${arch} process`:arch}),
    Security:'Renderer sandbox; context isolation; Node integration off',
    Runtime:`Electron ${runtime(f.electron)}; Chromium ${runtime(f.chrome)}; Node.js ${runtime(process.versions.node)}`,
    Display:dimensions?`Primary ${f.width} x ${f.height} DIP${scale}`:unavailable,
    Permissions:platform==='win32'?'Web permission prompts disabled by app policy; Windows Wi-Fi access not tested here':'Web permission requests denied',
    Network:typeof f.online==='boolean'?`Chromium reports ${f.online?'online':'offline'}`:unavailable,
    Power:typeof f.battery==='boolean'?(f.battery?'Battery':'AC'):unavailable,
    Session:unavailable, Capabilities:capabilities.join('; '),
    Deployment:`Electron desktop${f.packaged===true?' (packaged)':''}`, Revision:unavailable
  };
}
function startupEnvironment(platform,kernel,options) {
  if(options.desktop && ['win32','darwin'].includes(platform))return desktopEnvironment(platform,options);
  const {Platform,...deployment}=publicServerEnvironment(options.bundled,{...serverFacts(),platform,release:kernel});
  return {
    Device:unavailable, Security:unavailable, Display:unavailable, Permissions:unavailable,
    Network:unavailable, Power:unavailable, Session:unavailable, ...deployment
  };
}

function startupEvents(platform,inventory,options) {
  const time=new Date().toISOString(), kernel=kernelVersion(serverFacts().release);
  const rows=[{time,operation:'Startup',platform,os:kernel ?? unavailable,arch:process.arch,node:runtime(process.versions.node),
    environment:startupEnvironment(platform,kernel,options),
    ...(process.versions.electron?{electron:runtime(process.versions.electron)}:{}),version,build:buildNumber}];
  try {
    for (const [name,addresses] of Object.entries(inventory())) for (const a of addresses??[]) {
      if (!isIP(a.address)) continue;
      rows.push({time,operation:'Interface',interface:name.replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,128),address:a.address,family:a.family,internal:a.internal===true});
    }
    if (rows.length===1) rows.push({time,operation:'Interfaces',outcome:'none reported'});
  } catch { rows.push({time,operation:'Interfaces',outcome:'inventory unavailable'}); }
  return rows;
}
// Fixed stage/outcome pairs only. Callers never supply a formatted message,
// exception, credential body, native visit ID, or encoded packet length.
const setupEvents = new Map();
function labels(step, entries) {
  for (const [code, label] of Object.entries(entries)) setupEvents.set(code,{step,label});
}
labels('Network interface',{
  wired:'Eligible Ethernet sender; enter Wi-Fi name manually, then find or enter the 2.4 GHz access point',
  'home-ethernet':'Private Ethernet candidate; checking reported address',
  'home-mac-ethernet':'Mac Ethernet candidate; checking reported address',
  'home-ethernet-discovery':'Private Ethernet candidate; checking with Discover',
  'home-ethernet-unavailable':'No unique Private Ethernet connection; waiting for home Wi-Fi',
  'wired-profile':'Excluded: Ethernet profile not verified as Private',
  eligible:'Eligible Wi-Fi sender', 'no-match':'Excluded: no matching Wi-Fi association',
  'ap-ready':'Hotspot verified','home-radio':'Home Wi-Fi matched', blocked:'Excluded Wi-Fi sender',
  'invalid-ip':'Excluded: ineligible IPv4 address, subnet or duplicate address',
  'ambiguous-match':'Excluded: ambiguous Wi-Fi association',
  'wrong-name':'Excluded: Wi-Fi adapter name mismatch',
  'no-ip':'No eligible local IPv4 interfaces',
});
const scanOutcomes=new Set(['ok','recent','no-match','other-band','stale','no-adapter','denied',
  'service-off','radio-off','open-error','enumerate-error','notify-error','scan-error','scan-failed',
  'list-error','invalid','changed','timeout','cancelled','busy','cooldown','unavailable']);
labels('Wi-Fi check',{
  'scan-request':'Access point refresh requested','scan-cache':'Checking available access points',
  'scan-result':'Access point result',
  'wired-lookup':'Ethernet metadata unavailable',
  lookup:'Checking connected Wi-Fi', 'lookup-failed':'Wi-Fi lookup failed',
  'lookup-timeout':'Wi-Fi lookup timed out', 'no-active':'No active Wi-Fi connection',
  'no-records':'No usable IPv4 Wi-Fi association returned', 'service-off':'WLAN service not running',
  'access-denied':'WLAN access denied by Windows', 'query-error':'WLAN connection query failed',
  'handle-error':'Could not open Windows WLAN service', 'wrong-band':'Excluded: radio is not 2.4 GHz',
    'unknown-band':'Excluded: current Wi-Fi band could not be verified',
  hotspot:'Excluded: still connected to Tittle-AP', 'bad-identity':'Excluded: invalid Wi-Fi identity',
  'missing-radio':'Radio identifier unavailable', redacted:'Radio identifier redacted by OS',
  'association-changed':'Wi-Fi association changed', 'read-error':'Radio lookup failed',
  'home-mismatch':'Home Wi-Fi not matched or identity unavailable',
  'home-address':'Missing, unusable or overlapping home IPv4 subnet',
  'no-sender':'No usable Wi-Fi sender; credentials not sent',
});
labels('Location permission',{
  disabled:'Location Services off', denied:'Access denied', restricted:'Access restricted',
  allowed:'Access allowed', undecided:'Awaiting decision', unavailable:'Authorization state unavailable',
});
labels('Wi-Fi check',{
  'mac-ap-unknown':'Mac hotspot association unavailable',
  'mac-ap-other':'Mac reports a different Wi-Fi network',
  'mac-ap-disconnected':'Mac reports Wi-Fi disconnected or off',
  'mac-ap-ambiguous':'Multiple Mac hotspot interfaces',
  'mac-ap-ip':'No unique usable hotspot IPv4 address',
  'mac-ap-router':'Hotspot router not verified on Wi-Fi',
  'mac-ap-route':'Direct hotspot route not verified',
  'mac-ap-changed':'Hotspot binding changed during check',
  'mac-ap-radio':'Original hotspot radio identity unavailable',
  'mac-ap-retry':'Rechecking Mac hotspot locally',
  'mac-ap-expired':'Mac hotspot recheck window exhausted',
});
labels('Preflight',{
  'ap-check':'Checking hotspot', checked:'Reply port available on Private profile',
  'no-wifi':'No active physical Wi-Fi interface', ambiguous:'Multiple candidates; stopped',
  address:'No unique usable IPv4 address', profile:'Private network profile not verified',
  'port-busy':'Reply port in use','preflight-failed':'Network or port check failed',
  'ap-internal':'Internal error during hotspot verification',
  'ap-query-denied':'Access denied while checking Wi-Fi',
  'ap-bind-denied':'Access denied opening the reply port',
  'smart-ready':'Private profile and local UDP 18266 bind verified',
  'bind-failed':'Could not bind reply port', 'adapter-changed':'Sender unavailable or changed',
  'bad-gateway':'Hotspot gateway mismatch','wrong-ap':'Not connected to the setup hotspot',
  'ap-connect-failed':'Hotspot connection failed before sending Wi-Fi details',
  'ap-unavailable':'No verified hotspot binding', 'ap-conflict':'Multiple hotspot bindings',
});
labels('Credentials',{
  start:'Connect requested; checking prerequisites', 'not-active':'Visit inactive or expired',
  'waiting-delivery':'Awaiting native start acknowledgement', 'no-delivery':'Start not acknowledged while active',
  'checking-ap':'Rechecking hotspot binding', 'sending-credentials':'Opening credential exchange',
  sending:'Multicast sockets ready', attempted:'First write attempted',
});
labels('AP recovery',{
  'home-scan':'Home discovery', 'home-scan-limit':'Discovery capacity reached',
  'home-scan-error':'Discovery stopped or timed out', 'home-changed':'Home network changed',
  'home-no-responses':'No discovery replies', 'home-invalid-replies':'No valid discovery replies',
  'home-conflict':'Conflicting discovery identities', 'home-no-pair':'No unique hotspot match',
  'home-identity-failed':'Direct home identity not verified',
  'ap-link-lost':'Tittle-AP connection interrupted', 'ap-rejoin':'Waiting for the same hotspot',
  'ap-link-checking':'Rechecking inconclusive hotspot observation','ap-link-uncertain':'Hotspot could not be verified',
  'rejoin-check':'Checking original hotspot', 'rejoin-verified':'Original hotspot verified again',
  'report-rearmed':'Report listener restored on original address',
  'report-address-changed':'Local address changed; skipping repeat report wait',
  'report-cycle-expired':'Repeat report window ended', 'report-received':'Device report received',
  'finish-reply-started':'First Finish reply byte received',
  'finish-written':'Finish write completed locally', 'finish-reply-eof':'Finish reply ended before the first byte',
  'finish-reply-timeout':'No Finish reply before timeout', 'finish-reply-lost':'Finish reply connection lost',
  'finish-reply-mismatch':'Invalid or incomplete Finish reply',
  'ap-recovery-offered':'Finish unconfirmed; home verification offered',
  'home-recovery-requested':'Automatic home verification started', 'home-recovery-verified':'Home identity verified; Finish unconfirmed',
  'recovery-green':'Automatic green Lamp requested after recovery',
});
labels('Report',{
  'waiting-for-cube':'Waiting for address report', reported:'Address report received; not proof of a new join',
  'ap-await-purple':'Waiting for report or purple confirmation','purple':'Purple confirmed by user',
  'early-reply':'Report arrived before stream was armed', 'bad-reply':'Ignored invalid or unrelated reply',
  sent:'Credentials sent; no verified report', 'report-conflict':'Conflicting reports',
});
labels('Verification',{
  'smart-connect':'Opening status connection', 'smart-connected':'Status connection open',
  'smart-connect-retry':'Initial connection unavailable; one reconnect pending',
  'smart-retry-link':'Rechecking original link before reconnect',
  'smart-retry-denied':'Link recheck failed; no reconnect',
  'smart-status-write':'Status request sent to socket', 'smart-status-received':'Status frame parsed',
  'smart-neighbor':'Checking local neighbor identity', 'smart-link':'Checking original network and route',
  'smart-inventory':'Checking sender and local addresses',
  'smart-path':'Checking Windows Wi-Fi and route in parallel',
  'smart-wifi-ok':'Original Wi-Fi association verified', 'smart-route-ok':'Effective route verified',
  'smart-inventory-ok':'Sender and local addresses reverified',
  'smart-finish-connect':'Opening Finish connection', 'smart-finish-wait':'Waiting for Finish reply',
  'smart-reply-header':'Finish reply mismatch: header', 'smart-reply-name':'Finish reply mismatch: device name',
  'smart-reply-separator':'Finish reply mismatch: name boundary', 'smart-reply-mac':'Finish reply mismatch: MAC',
  'smart-reply-ip':'Finish reply mismatch: IPv4', 'smart-reply-terminator':'Finish reply mismatch: terminator',
  'smart-reply-extra':'Finish reply exceeds expected length', 'smart-reply-partial':'Incomplete Finish reply',
  'smart-reply-missing':'Connection ended without a Finish reply', 'smart-reply-timeout':'Finish reply deadline reached',
  'smart-checking':'First identity check passed; rechecking', 'bad-route':'Direct route not verified',
  'bad-neighbor':'Neighbor identity not verified', 'identity-changed':'Device identity mismatch',
  'verification-timeout':'Verification deadline reached', finishing:'Finish authorized',
  'smart-not-sent':'Identity found; finish not sent', 'ap-not-sent':'Finish not sent',
  'ap-finish-unconfirmed':'AP finish unconfirmed','completion-unconfirmed':'Smart finish unconfirmed',
  'ap-completed':'AP finish acknowledged; awaiting home network', completed:'Smart finish acknowledged',
  'ap-incomplete-ack':'AP finish acknowledged; incomplete address report; not saved',
  'unverified':'Outcome unverified', 'timed-out':'Timed out', cancelled:'Cancelled', failed:'Setup failed',
  'io-error':'Transport error', 'invalid-input':'Invalid setup input', busy:'Conflicting operation',
});
labels('Device handoff',{
  claim:'Checking receipt and network', 'missing-proof':'No complete address and identity report',
      'home-continue':'Home network return window started', 'home-expired':'Home network return deadline reached',
    'handoff-incomplete-radio':'Wi-Fi identity incomplete; use Discover', 'confirmed-conflict':'Finish acknowledged; competing reports prevented handoff',
    'home-wifi-wait':'Waiting for Windows Wi-Fi; rechecking locally',
    'network-wait':'Home network not verified; waiting for return', 'link-lost':'Network or receipt no longer current',
  'no-peer':'No unique verified device on home network', 'claim-ready':'Identity and current link verified',
  save:'Saving verified device',saved:'Device store write completed','save-failed':'Device save failed or refused',
  probe:'Rechecking saved identity for selection',selected:'Fresh selection verified',
  'handoff-route-check':'Checking direct route', 'handoff-connect':'Opening connection to verified address',
  'handoff-link-check':'Checking route and adapter', 'handoff-route-ok':'Direct route verified',
  'handoff-adapter-ok':'Network adapter verified', 'handoff-adapter-failed':'Network adapter or association not verified',
  'handoff-neighbor-check':'Checking neighbor identity', 'handoff-status':'Requesting device status',
  'handoff-status-ok':'Status identity matched; rechecking network',
  'probe-failed':'Selection not verified','inventory-mismatch':'Saved inventory does not match receipt',
  'lamp-check':'Checking link for green Lamp', 'lamp-write':'Green Lamp write attempted',
  'lamp-ack':'Green Lamp acknowledged', 'lamp-not-sent':'Green Lamp not sent',
  'lamp-unconfirmed':'Green Lamp unconfirmed; no retry',
});
const logName = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}|]/gu,' ');
function setupRecorder(add,operation,operationId) {
  const started=performance.now();
  return (code,observation)=>{
    try {
      const event=setupEvents.get(code);
      if(!event)return;
      const entry={operation,operationId,step:event.step,direction:'local'};
      const parts=[event.label];
      if(code==='scan-result'){
        const {status,error,count}=observation??{};
        if(!scanOutcomes.has(status) || !Number.isInteger(error) || error<0 || error>0xffffffff ||
          !Number.isInteger(count) || count<0 || count>128)return;
        parts.push(status,`Matches: ${count}`);
        if(error)parts.push(`Code: ${error}`);
      }
      if(code==='home-scan'){
        const {sends,replies,rejected}=observation??{};
        if(![sends,replies,rejected].every(Number.isInteger) || sends<0 || sends>3 ||
           replies<0 || replies>64 || rejected<0 || rejected>replies)return;
        parts.push(`Sends: ${sends}`,`Replies: ${replies}`,`Rejected: ${rejected}`);
      }
      if(event.step==='Network interface' && observation){
        const {interface:name,localIp}=observation;
        if(typeof name==='string')entry.interface=logName(name.slice(0,128));
        if(typeof localIp==='string' && isIP(localIp)===4)entry.address=localIp;
        // Observed WLAN identity only, never the editable form or setup request.
        if(code==='eligible' || code==='ap-ready' || code==='home-radio' || code==='blocked'){
          const {ssid,bssid}=observation;
          if(typeof ssid==='string' && ssid && Buffer.byteLength(ssid)<=32)parts.push('SSID: '+logName(ssid));
          if(typeof bssid==='string' && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(bssid) &&
             !/^(00|02):00:00:00:00:00$/i.test(bssid) && !(parseInt(bssid,16)&1))parts.push('BSSID: '+bssid);
        }
      }
      entry.outcome=parts.join('; ')+` (+${Math.round(performance.now()-started)} ms)`;
      add(entry);
    } catch { /* Diagnostics cannot interrupt setup. */ }
  };
}

const capacity = 10_000;

// Process-local and bounded. Accept no packets, error messages or arbitrary string fields.
export function createSetupNetworkLog(platform = process.platform, inventory = networkInterfaces, options = {}) {
  const events = [];
  const diagnostics=releaseReplyBytes && options.replyDiagnostics!==false;
  // Bound retained hex independently of the ordinary event ring. Evicting
  // bytes must not discard the corresponding outcome or operation number.
  const retained=new Set();
  let retainedBytes=0, omittedReplyBytes=0;
  let discarded = 0, next = 0, actionNumber=0;
  const startup=startupEvents(platform,inventory,options);
  // Keep only the fields printed on a picker row, never Smart choice tokens or form data.
  const pickers=new Map();let serial=0;
  function offerPicker(operation,rows) {
    const options=rows.map(r=>({interface:r.interface.replace(/[\p{Cc}\p{Cf}|]/gu,' ').slice(0,128),
      address:operation==='Discover'?r.address:r.localIp}));
    const prior=[...pickers].filter(([,p])=>p.operation===operation);
    if(prior.length>=16)pickers.delete(prior[0][0]);
    pickers.set(++serial,{operation,options});return serial;
  }
  function recordPicker(body) {
    const {picker,event,index}=body, p=pickers.get(picker);
    if(Object.keys(body).length!==3 || !p || !Number.isInteger(index) || index< -1 || index>=p.options.length)return false;
    const row=(outcome,option)=>add({operation:p.operation,step:'Network interface',direction:'local',outcome,...option});
    if(event==='displayed' || event==='restored'){
      for(const opt of p.options)row('Displayed interface',opt);
      if(!p.options.length)row('No interfaces displayed');
      else if(index<0)row('No interface selected');
      else row(event==='restored'?'Previous selection':'Preselected',p.options[index]);
    } else if(event==='selected')row(index<0?'Selection cleared':'User selected',p.options[index]);
    else if(event==='confirmed' && index>=0)row(p.operation==='Discover'?'Selected for discovery':'Confirmed for setup',p.options[index]);
    else return false;
    return true;
  }
  function add(fields) {
    if (events.length===capacity) {
      discarded++;
      if(retained.delete(events[next]))retainedBytes-=events[next].replyHex.length/2;
    }
    const event={time:new Date().toISOString(),...fields};
    if(event.replyHex){
      retained.add(event);retainedBytes+=event.replyHex.length/2;
      while(retainedBytes>4*maxReceivedBytes || retained.size>4*maxReceiveRecords){
        const first=retained.values().next().value, size=first.replyHex.length/2;
        retained.delete(first);retainedBytes-=size;omittedReplyBytes+=size;
        delete first.replyHex;
      }
    }
    events[next]=event;
    next=(next+1)%capacity;
    return event;
  }
  return {
    offerPicker,recordPicker,
    recordWeather({id,city,ms,status,reason}) {
      const ctx=scope.getStore();
      add({operation:'Weather',direction:'local',operationId:ctx?.operationId,
        weather:{id,city,ms,status,reason}});
    },
    beginSetup(method){
      const operation=method==='smart'?'Smart setup':method==='ap'?'AP setup':'Setup';
      return setupRecorder(add,operation,++actionNumber);
    },
    run(route,fn) {
      const operation=routes.get(route);
      if (!operation) return fn();
      const ctx={operation,diagnostics:()=>diagnostics,add(fields) {
        return add({...fields,...(ctx.operationId && {operationId:ctx.operationId}),
          ...(ctx.playback && {playback:ctx.playback}),
          ...(ctx.playbackOutcome && fields.outcome==='HTTP result' && {playbackOutcome:ctx.playbackOutcome})});
      }};
      return scope.run(ctx,()=>fn(()=>({
        ...(ctx.playback && {playback:ctx.playback}),
        ...(ctx.playbackOutcome && {playbackOutcome:ctx.playbackOutcome})
      })));
    },
    beginAction(route,res) {
      const operation=routes.get(route);
      if (!operation || route.startsWith('/api/setup/')) return;
      const ctx=scope.getStore();
      if (!ctx || ctx.operation!==operation) return;
      ctx.operationId=++actionNumber;
      ctx.requested=ctx.add({operation,direction:'local',outcome:'requested'});
      // Only the authorized local desktop POST reaches beginAction. The
      // provisioning routes above and ordinary log reads never get a sink.
      if(diagnostics && !res.destroyed){
        let active=true, remaining=maxReceivedBytes, records=0, omitted;
        const stop=()=>{active=false;ctx.collect=null;};
        res.once('finish',stop);res.once('close',stop);
        ctx.collect=(protocol,bytes)=>{
          if(!active || !Buffer.isBuffer(bytes) || !bytes.length)return;
          const take=records<maxReceiveRecords ? Math.min(remaining,bytes.length) : 0;
          if(take){
            ctx.add({operation,direction:'local',step:protocol==='TCP'?'TCP read':'UDP datagram',
              outcome:'Diagnostic reply',bytes:take,replyHex:bytes.toString('hex',0,take)});
            records++;remaining-=take;
          }
          if(take<bytes.length){
            omitted??=ctx.add({operation,direction:'local',step:'Capture truncated',bytes:0,outcome:'omitted'});
            omitted.bytes=Math.min(Number.MAX_SAFE_INTEGER,omitted.bytes+bytes.length-take);
          }
        };
      }
      res.once('finish',()=>ctx.add({operation,direction:'local',outcome:'HTTP result',code:res.statusCode}));
    },
    recordAP(step,direction,outcome,code) {
      if (!steps.has(step) || !directions.has(direction) || !outcomes.has(outcome)) return;
      const entry = {operation:'AP setup',step,direction,outcome,peer:'192.168.1.1',ssid:'Tittle-AP'};
      if (outcome==='rejected' && Number.isInteger(code) && code>=0 && code<=255) entry.code=code;
      if (['socket-error','write-error'].includes(outcome) && typeof code==='string' && Object.hasOwn(constants.errno,code)) entry.code=code;
      add(entry);
    },
    snapshot(desktopFacts) {
      // Keep launch time and adapter inventory; project only the bounded OS details.
      const initial=desktopFacts && options.desktop
        ? [{...startup[0],environment:desktopEnvironment(platform,{...options,desktop:desktopFacts})},...startup.slice(1)]
        : startup;
      const ordered=discarded ? events.slice(next).concat(events.slice(0,next)) : events.slice();
      return {app:'Lumatess',version,build:buildNumber,platform,firmware:null,startup:initial,capacity,discarded,omittedReplyBytes,replyDiagnostics:Boolean(diagnostics),events:ordered.map(e=>({...e,...(e.playback && {playback:{...e.playback}})}))};
    }
  };
}