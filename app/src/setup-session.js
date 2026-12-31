import {randomUUID} from 'node:crypto';
import {isIPv4} from 'node:net';
import {matchHotspot} from './setup-home-find.js';
import {isDeepStrictEqual} from 'node:util';
import {inventoryState,inventoryRecord,setupProbeMs,setupTiming} from '../public/studio-completion.js';
import {homeAddress,usableMac} from './setup-ap-completion.js';
import {smartNetworks as detectNetworks,radioReport,networkNames,apNetworkNames,isMacBssidReason,sameRadio,sameSmartSender,checkWiredLink,macPortOf,validSmartTarget,prepareSmartReceiver} from './setup-smart.js';

// Display metadata only. The backend retains the binding and rechecks it on
// Connect. Never expose the internal adapter identity or forward arbitrary keys.
function hotspotDisplay(details){
 if(details?.ssid!=='Tittle-AP')return {};
 const {localIp,bssid}=details;
 return {...(typeof localIp==='string' && isIPv4(localIp)?{localIp}:{}),
   ...(usableMac(bssid)?{bssid}:{})};
}
function hotspotReview(trace){
 let display={};
 return {
  observe(code,details){
   if(code==='ap-ready')display=hotspotDisplay(details);
   trace(code,details);
  },
  result:ready=>ready?{ready:true,...display}:{ready:false},
 };
}

class SetupError extends Error { constructor(status,message){super(message);this.status=status;} }
const reject=(code,message)=>{throw new SetupError(code,message);};
const privateIP=ip=>typeof ip==='string'&&isIPv4(ip)&&/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip);

// Both desktop hosts: verification + listener/connect/write + report + FIN.
// The optional purple prompt gets its own bounded wait plus the FIN budget.
const apSendMs = 175000;
const apPurpleMs = 150000;
const apFailures=new Set(['lookup-timeout','lookup-failed','wrong-ap','ap-conflict','bad-gateway',
 'address','adapter-changed','port-busy','bind-failed','ap-connect-failed']);
const messages={
 ambiguous:'More than one Tittle responded.',
 'confirmed-conflict':'Finish acknowledged but conflicting reports prevented verification.',
 'ap-rejoin':'Reconnect to the same Tittle-AP and check the connection.',
 'ap-recovery-offered':'Finish reply missing. Verify the Tittle on home Wi-Fi.',
 'ap-await-purple':'Waiting for the device report or purple waterfall confirmation.',
 'ap-not-sent':'The AP finish command was not sent.',
 'ap-completed':'The device acknowledged AP setup completion.',
 'ap-incomplete-ack':'AP finish acknowledged. Incomplete address report; no device saved.',
 'ap-unconfirmed':'The Tittle reported an address; AP setup completion was not acknowledged.',
 'ap-finish-unconfirmed':'No matching completion reply. The finish command will not be repeated.',
 sending:'Sending Wi-Fi details.', sent:'Credentials sent. No address was reported.',
 reported:'The device reported a network address. Joining home Wi-Fi is not confirmed.',
 'smart-checking':'Checking the Tittle again.',
 'smart-not-sent':'Tittle identified. No finish command was sent.',
 completed:'The device confirmed Smart Config completion.',
 'completion-unconfirmed':'Device identity verified. No matching completion reply was received.',
 'timed-out':'Setup timed out.', unverified:'The send outcome is unknown.',
 cancelled:'Stopped. Details already sent cannot be recalled.', failed:'Setup could not finish.'
};
// Finish evidence is independent of address proof. None of these states
// authorizes a device claim, a fallback scan or another finish attempt.
export function incompleteFinishState(completion){
 if(completion==='confirmed')return 'ap-incomplete-ack';
 if(completion==='unconfirmed')return 'ap-finish-unconfirmed';
 if(completion==='not-sent')return 'ap-not-sent';
 return 'unverified';
}

// A missing reply permits a separate, user-approved identity check, not success.
// Partial callbacks cannot be treated as absent. A known radio must agree with
// any complete report; without a report only a paired station is eligible.
export function canRecoverAP(job,result){
 if(job?.method!=='ap' || job.attempted!==true || job.ambiguous || !job.interfaceId ||
    result?.completion!=='unconfirmed' || result.finishAttempted!==true || result.recoveryEligible!==true ||
    result.incompleteReport || result.ambiguous)return false;
 const {ip,mac,name}=result;
 if(ip===null && mac==null && name==null)
  return job.purpleConfirmed===true && usableMac(job.hotspot) && (parseInt(job.hotspot,16)&2)!==0;
 if(!homeAddress(ip) || !usableMac(mac) || typeof name!=='string' || !name.trim() || Buffer.byteLength(name)>20)return false;
 return !job.hotspot || matchHotspot(job.hotspot,[[ip,mac,name]])!==null;
}

// Native evidence only. An incomplete callback, missing Finish ACK or ordinary
// Discover must not enable the Windows large-network exception.
export function canDiscoverWideAP(job,result){
 return job?.method==='ap' && job.attempted===true && !job.ambiguous && Boolean(job.interfaceId) &&
   job.purpleConfirmed===true && usableMac(job.hotspot) && (parseInt(job.hotspot,16)&2)!==0 &&
   result?.completion==='confirmed' && result.finishAttempted===true && !result.ambiguous &&
   !result.incompleteReport && result.ip===null && result.mac==null && result.name==null;
}

// Consume the Continue-only check before any await. A Wi-Fi return or Retry
// cannot obtain it again, even if the first inventory found no wired link.
export function takeWiredDiscovery(job){
 const pending=job.wiredPending===true;
 job.wiredPending=false;
 return pending && job.method==='ap' && job.state==='ap-completed' && !job.recovery &&
   job.allowWideDiscover===true && !job.allowWired && !job.ambiguous && job.noReport === true &&
   job.purpleConfirmed===true && !job.ip && !job.reportMac && !job.reportName;
}

// Direct wired verification requires the full native report. It never scans.
// Missing-ACK recovery remains on Wi-Fi only.
export function canUseAPEthernet(job,result){
 if(job?.method!=='ap' || job.attempted!==true || job.ambiguous || !job.interfaceId ||
    result?.completion!=='confirmed' || result.finishAttempted!==true || result.incompleteReport || result.ambiguous)return false;
 const {ip,mac,name}=result;
 return homeAddress(ip) && usableMac(mac) && typeof name==='string' && Boolean(name.trim()) &&
   Buffer.byteLength(name)<=20 && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(name);
}

// macWiredReceiver is set by the authorized Darwin desktop server, not the renderer.
export function canCheckAPEthernet(options,job,result){
 const mac=options.host==='mac' && options.macWiredReceiver===true && options.smartOnly!==true &&
   typeof job?.interfaceId==='string' && /^en\d+$/.test(job.interfaceId) && !job.recovery;
 return (options.winAPPrepare===true || mac) && canUseAPEthernet(job,result);
}

// Repeated Settings visits must not reuse a previous click or restart any clock.
export function rejoinPrompt(){
 const id=randomUUID(), gate=Promise.withResolvers();
 let pending=true;
 return Object.freeze({id,decision:gate.promise,
  accept(value){
   if(!pending || value!==id)return false;
   pending=false;gate.resolve(true);return true;
  },
  cancel(){pending=false;gate.resolve(false);}
 });
}

// An in-memory, single-use handoff from the initiating desktop document.
// A lost start response must not leave a sender running.
export function smartOperation(stopAt,method='smart',current=()=>true){
 const id=randomUUID(),controller=new AbortController(),receipt=Promise.withResolvers();
 const live=now=>!controller.signal.aborted && Number.isFinite(now) && now<stopAt && current()===true;
 let state='offered',protectedVisit=false;
 return Object.freeze({id,method,stopAt,signal:controller.signal,delivery:receipt.promise,
  claim(value,now){
   if(value!==id || state!=='offered' || !live(now))return false;
   state='claimed';return true;
  },
  deliver(now){
   if(state!=='claimed' || !live(now))return false;
   state='delivered';receipt.resolve(true);return true;
  },
  ready:now=>state==='delivered' && live(now),
  protect(now){
   if(state!=='delivered' || !live(now))return false;
   protectedVisit=true;return true;
  },
  completing:()=>protectedVisit,
  waitForHome(now){
   if(method!=='ap' || !protectedVisit || !live(now))return false;
   protectedVisit=false;return true;
  },
  revoke(){controller.abort();receipt.resolve(false);}
 });
}
// Only the native transcript and a fresh peer can supply these fields. Never
// copy extension fields, entered network details, or an arbitrary discovery row.
export function receiptDevice(expected,verified){
 if(!expected || !verified)return null;
 const {ip,mac,name,firmware}=verified;
 if(!homeAddress(ip) || !usableMac(mac) || typeof name!=='string' || !name.trim() ||
    Buffer.byteLength(name)>20 || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(name) || !['2.5','2.10'].includes(firmware) ||
    expected.ip!==ip || expected.mac!==mac || expected.name!==name ||
    (expected.firmware!==undefined && expected.firmware!==firmware))return null;
 return {name,macAddress:mac,ipAddress:ip,firmwareVersionLabel:firmware,port:9999,source:'device-info'};
}
// The native clock sets the limit; neither a request nor a slow OS
// check can extend the original operation/receipt deadline.
export function homeDeadline(stopAt,now){
 if(!Number.isFinite(stopAt) || !Number.isFinite(now) || now>=stopAt)return null;
 return Math.min(stopAt,now+setupTiming.home);
}
export function followupDeadline(until,now,probe){
 return Math.min(until,now+(probe?setupProbeMs:setupTiming.lamp));
}
// HTTP bodies can veto a native receipt, never supply its target or selection.
export function handoffPermit(device,deadline){
 const setupDevice=Object.freeze({...device}),ip=setupDevice.ipAddress;
 let state='probe',token;
 const cancel=()=>{state='spent';token=null;};
 const take=(phase,now,valid)=>{
  const ok=state===phase && Number.isFinite(now) && now<deadline && valid;
  if(!ok)cancel();
  return ok;
 };
 return Object.freeze({cancel,
  probe(body,now){
   if(!take('probe',now,isDeepStrictEqual(body,{ip,timeoutMs:setupProbeMs,setupDevice})))return false;
   state='checking';return true;
  },
  selected(value,now){
   if(!take('checking',now,typeof value==='string' && value.trim().length>0))return false;
   token=value;state='light';return true;
  },
  light(body,now){
   if(!take('light',now,isDeepStrictEqual(body,{ip,red:0,green:255,blue:0,intensity:32,setupDevice})))return null;
   const value=token;cancel();return value;
  }
 });
}
export function acceptsSetupSave(device,body,items,limit){
 const state=inventoryState(device,items,'desktop');
 return isDeepStrictEqual(body,inventoryRecord(device)) && state!=='conflict' &&
   (state!=='absent' || items.length<limit);
}
export function stoppedSmart({identified,finishAttempted},now,stopAt){
 if(finishAttempted)return 'completion-unconfirmed';
 if(identified)return 'smart-not-sent';
 return now>=stopAt?'timed-out':'cancelled';
}
// Retain only the sender and its confirmed non-secret radio identity. Never
// retain the start body or let a manual field stand in for a live observation.
async function smartLink({pinned,target},ip,networks,signal){
 const {pinHandoffLink}=await import('./setup-home-find.js');
 if(pinned.wired){
  if(!await checkWiredLink(pinned,signal))return null;
  const link=pinHandoffLink(pinned,ip,scope=>checkWiredLink(pinned,scope));
  return link && macPortOf(pinned)?Object.freeze({...link,macPort:macPortOf(pinned)}):link;
 }
 if(!pinned.ssid || !pinned.bssid)return null;
 const associated=async signal=>{
  const rows=(await networks()).filter(r=>r.choice===pinned.choice);
  return !signal.aborted && rows.length===1 && sameRadio(pinned,rows[0],target) &&
    rows[0].ssid===pinned.ssid && rows[0].bssid===pinned.bssid && rows[0].band===pinned.band;
 };
 if(!await associated(signal))return null;
 return pinHandoffLink(pinned,ip,associated);
}
export function createSetupSession(options){
 const beginSetup=options.beginSetup??(()=>()=>{});
 const {runAP=async o=>(await import('./setup-ap.js')).runAP(o),runSmart=async o=>(await import('./setup-smart.js')).runSmart(o),checkAP=async (trace,signal)=>(await import('./setup-ap.js')).checkAP(signal,false,trace)}=options;
 const {smartNetworks=detectNetworks,
  findHomeDevices=async ctx=>(await import('./setup-home-find.js')).findHomeDevices(ctx)}=options;
 // A Wi-Fi recheck never needs Ethernet inventory or a new selection.
 const radioNetworks=smartNetworks===detectNetworks?signal=>detectNetworks({readWired:null,signal}):smartNetworks;
 let offered=[],readingRadios=false,lastScan=-Infinity;
 const shutdown=new AbortController();
 const lookup=async(provider,trace,diagnostics)=>{
  try{
   const rows=provider===detectNetworks && trace ? await detectNetworks({trace,...diagnostics}) : await provider();
   if(Array.isArray(rows))return rows;
  }catch{ /* Never propagate OS errors or serialized request data to Logs. */ }
  trace?.('lookup-failed');return [];
 };
 let current,transportActive=false,closed=false,handoff;
 function interrupt(){
  if(!handoff)return;
  handoff.permit.cancel();handoff.controller.abort();handoff=null;
 }
 function owns(claim,visit){
  if(!claim || claim!==handoff || closed || claim.controller.signal.aborted)return false;
  const {j,deadline}=claim,now=performance.now();
  return current===j && !j.controller.signal.aborted && !j.ambiguous && visit===j.operation.id &&
   options.smartOperation?.()===j.operation && now<deadline && j.operation.ready(now);
 }
 const refused=()=>reject(409,'The setup selection is no longer current.');
 const status=j=>({id:j.id,state:j.state,message:messages[j.state],...(j.ip?{ip:j.ip}:{}),
  ...(j.linkChecking && ['sending','ap-await-purple'].includes(j.state)?{linkChecking:true}:{}),
  ...(j.state==='ap-rejoin'?{prompt:j.rejoin.id,rejoinReason:j.rejoinReason}:{}),
   ...(j.state==='ap-await-purple' && j.recheckId?{prompt:j.recheckId}:{}),
   ...(j.ambiguous?{ambiguous:true}:{}),...(j.attempted?{attempted:true}:{}),
  ...(j.state==='failed' && !j.attempted && j.apFailure ? {attempted:false,apFailure:j.apFailure}:{})});
 const find=id=>{if(!current||current.id!==id)reject(404,'Setup session not found.');return current;};
 return {
  busy:()=>transportActive,
  interrupt,
  // Run inside the store's serialized read-modify-write, including immediately
  // before the atomic rename. Never merge a conflicting IP/MAC or evict a row.
  saveGuard(visit,body,connected){
   const claim=handoff;
   if(!claim && !visit)return;
   const trace=claim?.j.trace??beginSetup();
   if(!owns(claim,visit) || claim.saving || claim.probing || !isDeepStrictEqual(body,inventoryRecord(claim.device))){
    trace('save-failed');interrupt();refused();
   }
   claim.saving=true;trace('save');
   const guard=(items,limit)=>{
    if(!connected() || !owns(claim,visit) || !claim.link.current() || !acceptsSetupSave(claim.device,body,items,limit)){
     if(claim===handoff)interrupt();refused();
    }
   };
   return Object.assign(guard,{trace});
  },
  async followup(route,body,visit,clientSignal,selection,saved,report){
   const claim=handoff;
   const trace=claim?.j.trace??beginSetup();
   if(!owns(claim,visit)){trace('link-lost');refused();}
   const {j,permit,device,link}=claim,ip=device.ipAddress,probe=route==='/api/probe';
   if(transportActive || clientSignal.aborted){trace(clientSignal.aborted?'cancelled':'busy');interrupt();refused();}
   transportActive=true;
   const deadline=followupDeadline(claim.deadline,performance.now(),probe);
   const signal=AbortSignal.any([shutdown.signal,j.controller.signal,j.operation.signal,claim.controller.signal,
    clientSignal,AbortSignal.timeout(Math.max(0,Math.ceil(deadline-performance.now())))]);
   const active=()=>!signal.aborted && owns(claim,visit) && performance.now()<deadline;
   const verify=async proof=>{
    const current=()=>active() && (!proof || proof.current());
    if(!current())refused();
    if(inventoryState(device,await saved('GET'))!=='saved'){trace('inventory-mismatch');refused();}
    if(!current())refused();
    const {exchange}=await import('./setup-handoff.js');
    if(!current())refused();
    return exchange({device,link,signal,deadline,current,trace,report:probe?null:phase=>{
      attempted=true;report(phase);
     }});
   };
   // Release the selection and transport locks even if a store read or
   // OS association query stalls. The late continuation still checks active().
   const run=proof=>{
    const {promise:stopped,reject:stop}=Promise.withResolvers();
    const abort=()=>stop(Error('Setup no longer active.'));
    signal.throwIfAborted();signal.addEventListener('abort',abort,{once:true});
    return Promise.race([verify(proof),stopped]).finally(()=>signal.removeEventListener('abort',abort));
   };
   let selected=false,attempted=false;
   trace(probe?'probe':'lamp-check');
   try{
    if(probe){
     if(!permit.probe(body,performance.now()))refused();
     claim.probing=true;
     const result=await selection.probe(ip,()=>run());
     if(!active() || !permit.selected(result.device?.modeSelection,performance.now()))refused();
     selected=true;trace('selected');return result;
    }
    const token=permit.light(body,performance.now());
    if(!token)refused();
    if(j.recovery)trace('recovery-green');
    const result=await selection.withSelection(ip,token,run);
    if(result?.lightOutcome==='acknowledged')trace('lamp-ack');
    else trace('lamp-unconfirmed');
    return result;
   }catch(e){
    if(performance.now()>=deadline)trace('verification-timeout');
    else if(signal.aborted)trace('cancelled');
    trace(probe?'probe-failed':attempted?'lamp-unconfirmed':'lamp-not-sent');
    if(e instanceof SetupError)throw e;
    reject(502,probe?'Could not verify the setup selection.':'Could not confirm the Lamp command.');
   }finally{
    if(!selected && handoff===claim)interrupt();
    transportActive=false;
   }
  },
  async handle(action,b={},clientSignal,visitId){
   if(action==='smart-radios'){
    const note=beginSetup('smart');
    const names=b?.mode==='names';
    const active=names?offered.some(row=>row.choice===b.choice && row.wired):b?.refresh===true;
    note(active?'scan-request':'scan-cache');
    const finish=(status,values=[],error=0)=>{
     note('scan-result',{status,count:values.length,error});
     return names?{status,names:values}:{status,radios:values};
    };
    if(closed || !clientSignal || clientSignal.aborted)return finish('cancelled');
    if(readingRadios || transportActive || handoff)return finish('busy');
    if(active){
     const now=performance.now();if(now-lastScan<5000)return finish('cooldown');lastScan=now;
    }
    const signal=AbortSignal.any([shutdown.signal,clientSignal,AbortSignal.timeout(7500)]);
    const original=offered;readingRadios=true;
    try{
     const result=names?await networkNames(offered,b,signal):await radioReport(offered,b,signal);
     if(signal.aborted)return finish(signal.reason?.name==='TimeoutError'?'timeout':'cancelled');
     if(closed || original!==offered || transportActive || handoff)return finish('changed');
     return finish(result.status,names?result.names:result.radios,result.error);
    }catch{return finish('unavailable');}finally{readingRadios=false;}
   }
   if(action==='smart-prepare'){
    const trace=beginSetup('smart');
    if(options.smartReceiverCheck!==true && options.macWiredReceiver!==true)reject(404,'Setup unavailable.');
    if(transportActive || closed)reject(409,'Another setup is in progress.');
    if(!b || Object.keys(b).join(',')!=='choice' || typeof b.choice!=='string' || b.choice.length!==64 || !/^[a-f0-9]+$/.test(b.choice))reject(400,'Choose a local sending interface.');
    const signal=clientSignal?AbortSignal.any([shutdown.signal,clientSignal]):shutdown.signal;
    transportActive=true;
    try {
     const current=offered;
     const ports=offered.filter(n=>n.choice===b.choice && macPortOf(n));
     if(options.macWiredReceiver && ports.length!==1)return {ready:false};
     const result=options.prepareSmartReceiver ? await options.prepareSmartReceiver(b.choice,signal) :
       await prepareSmartReceiver(b.choice,signal,undefined,trace,ports[0]);
     const ready=!signal.aborted && current===offered && result?.ready===true;
     trace(ready?'smart-ready':signal.aborted?'cancelled':'preflight-failed');return {ready};
    }catch{trace('preflight-failed');return {ready:false};}finally{transportActive=false;}
   }
   if(action==='smart-networks'){
    let accessDenied=false,link='unknown';
    offered=await lookup(smartNetworks,beginSetup('smart'),{onDenied:()=>{accessDenied=true;},onLink:state=>{link=state;}});
    return {link,...(accessDenied?{accessDenied:true}:{}),networks:offered.map(({choice,ssid,bssid,bssidReason,interface:name,localIp,blocked,wired,manualOnly,band,crossBand})=>
     ({choice,ssid,bssid,interface:name,localIp,...(wired===true?{wired:true}:{band,crossBand:crossBand===true}),...(manualOnly===true?{manualOnly:true}:{}),...(blocked?{blocked:true}:{}),...(!bssid && isMacBssidReason(bssidReason)?{bssidReason}:{})}))};
   }
   if(action==='ap-entry'){
    if(options.winAPPrepare!==true)reject(404,'Setup unavailable.');
    if(!b || Object.keys(b).length)reject(400,'Invalid AP readiness check.');
    if(closed || transportActive || !clientSignal)reject(409,'Setup unavailable.');
    transportActive=true;
    try{
     const signal=AbortSignal.any([shutdown.signal,clientSignal,AbortSignal.timeout(6500)]);
     const inspect=options.readAPEntry ?? (await import('./setup-home-find.js')).readWindowsAPEntry;
     const result=await inspect(signal);
     if(!signal.aborted)return result;
    }catch{}finally{transportActive=false;}
    return {link:'unavailable',readable:false,ssid:''};
   }
   if(action==='ap-names'){
    if(!b || Object.keys(b).length!==1 || typeof b.refresh!=='boolean')reject(400,'Invalid AP name request.');
    const busy=()=>closed || transportActive || handoff || !clientSignal || clientSignal.aborted;
    if(readingRadios || busy())return {names:[]};
    const refresh=options.winAPPrepare===true && b.refresh;
    if(refresh){
     const now=performance.now();if(now-lastScan<5000)return {names:[]};lastScan=now;
    }
    const signal=AbortSignal.any([shutdown.signal,clientSignal,AbortSignal.timeout(7500)]);
    readingRadios=true;
    try{
     const names=await apNetworkNames(signal,refresh);
     return {names:signal.aborted || busy()?[]:names};
    }catch{return {names:[]};}finally{readingRadios=false;}
   }
   if(action==='ap-home-hint'){
    // A passive read can overlap the Windows receiver preflight; neither supplies send authority.
    if(closed || !b || Object.keys(b).length || !clientSignal)return {ssid:''};
    const signal=AbortSignal.any([shutdown.signal,clientSignal,AbortSignal.timeout(4500)]);
    try{
     const {readHomeSuggestion}=await import('./setup-home-find.js');
     return {ssid:await readHomeSuggestion(signal)};
    }catch{return {ssid:''};}
   }
   if(action==='ap-prepare' || action==='ap-preflight'){
    const trace=beginSetup('ap');
    if(options.winAPPrepare!==true)reject(404,'Setup unavailable.');
    if(closed || transportActive)reject(409,'Setup already in progress.');
    if(!b || Object.keys(b).length)reject(400,'Invalid listener check.');
    transportActive=true;
    try { const signal=clientSignal ? AbortSignal.any([shutdown.signal,clientSignal]) : shutdown.signal;
      if(action==='ap-preflight'){
       const inspect=options.preflightAP ?? (await import('./setup-ap.js')).preflightAP;
       const result=await inspect(signal);
       const profile=['Private','Public'].includes(result?.profile)?result.profile:'unknown';
       const ready=!signal.aborted && profile==='Private' && result?.ready===true && result?.reason==='checked';
       const reason=ready?'checked':!signal.aborted && ['profile','port-busy','no-wifi','ambiguous','address','lookup-timeout'].includes(result?.reason)?result.reason:'unavailable';
       const detail=['ap-query-denied','ap-bind-denied','lookup-failed'].includes(result?.reason)?result.reason:'preflight-failed';
       trace(signal.aborted?'cancelled':reason==='unavailable'?detail:reason);
       return {ready,profile,reason};
      }
      const prepare=options.prepareAP ?? (await import('./setup-ap.js')).prepareAP;
      const review=hotspotReview(trace);
      trace('ap-check');
      let reason;
      const ready=(await prepare(signal,(code,details)=>{
        if(apFailures.has(code))reason=code;
        // Preserve the existing public failure contract; only Logs need the finer cause.
        if(code==='ap-query-denied')reason='lookup-failed';
        if(code==='ap-bind-denied')reason='bind-failed';
        review.observe(code,details);
      })).ready===true && !signal.aborted;
      if(!ready)trace(signal.aborted?'cancelled':'ap-unavailable');
      if(!ready && !signal.aborted && reason)return {ready:false,reason};
      return review.result(ready);
    }catch{
      // OS check failures have explicit results. Never turn a session exception
      // into a diagnosis of the user's network, or log the exception itself.
      trace(shutdown.signal.aborted || clientSignal?.aborted?'cancelled':'ap-internal');
      return action==='ap-preflight'?{ready:false,profile:'unknown',reason:'unavailable'}:{ready:false};
    }finally{transportActive=false;}
   }
   if(action==='ap-check'){
    const trace=beginSetup('ap');trace('ap-check');
    const review=hotspotReview(trace);
    if(closed || transportActive)return {ready:false};
    const signal=clientSignal?AbortSignal.any([shutdown.signal,clientSignal]):shutdown.signal;
    try{
     const ready=(await checkAP(review.observe,signal)).ready===true && !signal.aborted;
     if(!ready)trace(signal.aborted?'cancelled':'ap-unavailable');
     return review.result(ready);
    }
    catch{trace('lookup-failed');return {ready:false};}
   }
   if(action==='start'){
    if(closed || transportActive)reject(409,'Another setup is in progress.');
    if(!b||b.confirmed!==true||!['ap','smart'].includes(b.method)||typeof b.ssid!=='string'||!b.ssid.trim()||Buffer.byteLength(b.ssid)>32||typeof b.password!=='string'||Buffer.byteLength(b.password)>63||(b.password && Buffer.byteLength(b.password)<8)||/[\x00\r\n]/.test(b.ssid+b.password)) reject(400,'Confirm the setup method and enter valid Wi-Fi details.');
    const {method,ssid,password}=b;
    const trace=beginSetup(method);trace('start');
    const operation=options.smartOperation?.();
    if(!operation || operation.method!==method || !operation.claim(b.operation,performance.now())){trace('not-active');reject(409,'Setup is no longer active.');}
    if(method==='ap' && (Object.keys(b).sort().join(',')!=='confirmed,method,operation,password,ssid' || ssid==='Tittle-AP'))
     reject(400,'Enter the home Wi-Fi details.');
    const visit=operation.signal;
    const stopAt=operation.stopAt;
    let network,radio;
    if(method==='smart'){
     const fields=['method','choice','ssid','bssid','password','confirmed','operation'];
     if(typeof b.choice!=='string'||b.choice.length!==64||!/^[a-f0-9]+$/.test(b.choice)||!validSmartTarget(b)||
        Object.keys(b).some(k=>!fields.includes(k)))
       reject(400,'Choose a local sending interface and enter valid Wi-Fi details.');
     transportActive=true;
     try{
      const offeredMatches=offered.filter(n=>n?.choice===b.choice);
      const matches=(await lookup(smartNetworks,trace)).filter(n=>n?.choice===b.choice);
      if(offeredMatches.length!==1 || !sameSmartSender(offeredMatches[0],matches[0],b)){trace('association-changed');reject(422,'Wi-Fi changed.');}
      if(closed||visit?.aborted||performance.now()>=stopAt||matches.length!==1||!privateIP(matches[0].localIp)||typeof matches[0].interface!=='string'||!matches[0].interface)
        {trace('adapter-changed');reject(422,'The selected local sending interface is unavailable.');}
      const {choice,interface:name,localIp}=matches[0];
      const pinned=matches[0],target={ssid,bssid:b.bssid.toLowerCase()};
      radio={pinned,target,observed:Boolean(offeredMatches[0].ssid && offeredMatches[0].bssid && pinned.ssid && pinned.bssid)};
      network={stopAt,choice,interface:name,localIp,bssid:target.bssid,confirmed:true,
       authorized:()=>!closed && operation.ready(performance.now()),
       wired:pinned.wired===true,macPort:macPortOf(pinned),
       recheckRadio:async signal=>{
        if(pinned.wired)return await checkWiredLink(pinned,signal??visit) && operation.ready(performance.now());
        const rows=(await lookup(()=>radioNetworks(signal??visit))).filter(n=>n?.choice===choice);
        return rows.length===1 && sameRadio(pinned,rows[0],target) && operation.ready(performance.now());
       }};
     }finally{transportActive=false;}
    }
    interrupt();
    const job=current={id:randomUUID(),state:'sending',method,operation,radio,trace,controller:new AbortController()};transportActive=true;
    const waiting=()=>['sending','ap-rejoin','ap-await-purple','smart-checking'].includes(job.state);
    const stop=reason=>{
     if(!waiting())return;
     job.state=method==='smart'?stoppedSmart(job,performance.now(),stopAt):reason;
     if(reason!==job.state)trace(reason);
     job.controller.abort();operation?.revoke();job.rejoin?.cancel();job.purple?.(false);job.purple=null;
    };
    job.cancel=()=>stop('cancelled');
    visit?.addEventListener('abort',job.cancel,{once:true});
    const expire=()=>stop('timed-out');
    if(method==='smart'){
     const stale=()=>closed || current!==job || job.controller.signal.aborted || performance.now()>=stopAt ||
       (operation && !operation.ready(performance.now()));
     network.confirmSmart=async(device,signal)=>{
      if(stale() || signal.aborted || job.state!=='sending' || job.identified ||
         !homeAddress(device.ip) || !usableMac(device.mac))return false;
      job.identified=device;job.ip=device.ip;
      job.state='smart-checking';trace('smart-checking');return true;
     };
     network.beforeFinish=device=>{
      if(stale() || job.state!=='smart-checking' || device!==job.identified || job.finishAttempted)return false;
      job.finishAttempted=true;trace('finishing');return true;
     };
    }
    let timer=setTimeout(expire,method==='smart'?Math.max(1,Math.ceil(stopAt-performance.now())):Math.min(apSendMs,Math.max(1,Math.ceil(stopAt-performance.now()))));timer.unref();
    let ap={};
    if(method==='ap'){
     job.ssid=ssid;
     const gate=Promise.withResolvers();job.purple=gate.resolve;
     ap={stopAt,authorized:()=>!closed && current===job && operation.ready(performance.now()),
      onNetworkEvent:options.onAPNetworkEvent,purple:gate.promise,
      onAPBinding:(id,radio)=>{job.interfaceId=id;job.hotspot=radio;},
      onRejoin:async reason=>{
       if(closed || current!==job || job.controller.signal.aborted || !job.purple || job.rejoin ||
          !job.attempted || job.purpleConfirmed || !['sending','ap-await-purple'].includes(job.state))return false;
       const prompt=job.rejoin=rejoinPrompt();
       job.linkChecking=false;job.rejoinReason=reason==='uncertain'?'uncertain':reason==='away'?'away':undefined;
       job.state='ap-rejoin';job.recheckId=prompt.id;
       const approved=await prompt.decision;
       if(job.rejoin===prompt)job.rejoin=null;
       return approved && current===job && !closed && !job.controller.signal.aborted && operation.ready(performance.now());
      },onAwaitPurple:()=>{
      if(job.controller.signal.aborted || !job.purple || job.state!=='sending')return;
      job.state='ap-await-purple';trace('ap-await-purple');
      // Rechecking the same hotspot cannot renew a running purple/Finish budget.
      if(!job.purpleWindowStarted){
       job.purpleWindowStarted=true;
       clearTimeout(timer);timer=setTimeout(expire,Math.min(apPurpleMs,Math.max(1,Math.ceil(stopAt-performance.now()))));timer.unref();
      }
     }};
    }
    trace('waiting-delivery');
    Promise.resolve().then(async()=>{
     if(!await operation.delivery || !operation.ready(performance.now())){trace('no-delivery');stop('cancelled');return;}
     if(job.controller.signal.aborted)return;
     return (method==='ap'?runAP:runSmart)({ssid,password,...network,...ap,signal:job.controller.signal,onStage:stage=>{
       if(method==='ap' && stage==='ap-link-checking')job.linkChecking=true;
       if(method==='ap' && stage==='rejoin-verified' && job.linkChecking){job.linkChecking=false;if(job.state==='ap-await-purple')job.state='sending';}
       if(stage==='attempted'){job.attempted=true;trace('attempted');}
       else trace(stage);
      }});
    }).then(result=>{
     if(job.controller.signal.aborted)return;
     if(result?.ambiguous===true){job.ambiguous=true;job.state=result.completion==='confirmed'?'confirmed-conflict':'ambiguous';return;}
     if(method==='ap' && ['confirmed','unconfirmed','not-sent'].includes(result?.completion)){
      if(result.incompleteReport===true){job.state=incompleteFinishState(result.completion);return;}
      if(result.ip!==null && !(homeAddress(result.ip) && usableMac(result.mac))){job.state='unverified';return;}
      job.noReport=result.ip===null && result.mac==null && result.name==null && result.finishAttempted===true;
      if(result.ip){job.ip=result.ip;job.reportMac=result.mac.toLowerCase();job.reportName=result.name;}
      job.allowWired=canCheckAPEthernet(options,job,result);
      job.allowWideDiscover=options.winAPPrepare===true && canDiscoverWideAP(job,result);
      if(canRecoverAP(job,result)){
       job.recovery=true;job.state='ap-recovery-offered';return;
      }
      job.state=({'confirmed':'ap-completed','unconfirmed':'ap-finish-unconfirmed','not-sent':'ap-not-sent'})[result.completion];return;
     }
     if(method==='smart' && job.identified){
      const device=job.identified;
      if(!job.finishAttempted){job.state='smart-not-sent';return;}
      if(result?.completion==='confirmed' && result.ip===device.ip && result.mac?.toLowerCase()===device.mac){
       job.device=receiptDevice(device,device);job.receiptUntil=Math.min(stopAt,performance.now()+setupTiming.receipt);
       job.state='completed';return;
      }
      job.state='completion-unconfirmed';return;
     }
     if(isIPv4(result?.ip)){
      job.state='reported';
      if(homeAddress(result.ip)){
       job.ip=result.ip;
      }
     }else{
      // Only the AP transport returns {ip:null} after flushing credentials and waiting for a report.
      job.state=method==='ap'&&result?.ip===null?'sent':'unverified';
     }
    },e=>{
     if(!job.controller.signal.aborted){
      const cause=new Map([['SMART_PORT','port-busy'],['SMART_IO','io-error'],['SMART_ADAPTER','adapter-changed'],
        ['SMART_CANCELLED','cancelled'],['SMART_INPUT','invalid-input'],['SMART_BUSY','busy']]).get(e?.code);
      if(cause)trace(cause);
     }
     if(job.identified){stop('failed');return;}
     if(method==='ap' && options.winAPPrepare && !job.attempted && !job.ambiguous &&
        !job.controller.signal.aborted && !e?.finishAttempted && apFailures.has(e?.apFailure)) {
       job.apFailure=e.apFailure;
       job.state='failed';
       if(job.apFailure==='ap-connect-failed')trace('ap-connect-failed');
       return;
     }
     if(!job.controller.signal.aborted)job.state=method==='ap' && e?.finishAttempted===true ? 'ap-finish-unconfirmed' : ['AP_TIMEOUT','SMART_TIMEOUT'].includes(e?.code)?'timed-out':'failed';
    }).finally(()=>{
     job.trace(job.state);
     clearTimeout(timer);visit?.removeEventListener('abort',job.cancel);
     job.rejoin?.cancel();job.rejoin=null;job.identified=null;job.cancel=null;job.purple=null;transportActive=false;
    });
    return status(job);
   }
   const j=find(b.id);
   if(action==='status')return status(j);
   if(action==='ap-rejoin'){
    if(j.method!=='ap' || closed || clientSignal?.aborted || j.controller.signal.aborted ||
       Object.keys(b).sort().join(',')!=='id,operation,prompt' ||
       visitId!==j.operation.id || b.operation!==visitId || options.smartOperation?.()!==j.operation ||
       !j.operation.ready(performance.now()))refused();
    if(j.state!=='ap-rejoin' || !j.rejoin?.accept(b.prompt))refused();
    j.state='sending';j.trace('rejoin-check');return status(j);
   }
   if(action==='ap-purple'){
    if(Object.keys(b).sort().join(',')!==(j.recheckId?'confirmed,id,prompt':'confirmed,id') ||
       b.prompt!==j.recheckId || b.confirmed!==true)reject(400,'Confirm the purple waterfall animation.');
    if(closed || j.controller.signal.aborted || j.linkChecking || j.state!=='ap-await-purple' || !j.purple)reject(409,'AP finish is no longer pending.');
    j.purpleConfirmed=true;j.trace('purple');
    const resume=j.purple;j.purple=null;j.state='sending';resume(true);return status(j);
   }
   if(action==='claim-device' || action==='ap-return'){
    const {trace}=j;
    const recovery=j.method==='ap' && j.recovery===true && j.state==='ap-recovery-offered';
    const explicit=recovery && action==='claim-device';
    if(Object.keys(b).sort().join(',')!==(explicit?'id,operation,recovery':'id,operation') ||
       (explicit && b.recovery!==true) || b.operation!==j.operation.id || visitId!==j.operation.id)reject(400,'Invalid visit.');
    const currentVisit=()=>!closed && current===j && !clientSignal?.aborted && !j.controller.signal.aborted &&
     options.smartOperation?.()===j.operation && j.operation.ready(performance.now());
    if(!currentVisit() || transportActive || j.consumed || j.ambiguous ||
       (j.method==='ap'?!recovery && j.state!=='ap-completed':j.state!=='completed'))reject(409,'No current receipt.');
    // Continue opens one read-only return window. A not-ready result can
    // relinquish foreground protection, never move this deadline.
    if(action==='ap-return'){
     if(j.method!=='ap' || j.returnUntil!==undefined)refused();
     const now=performance.now();
     j.returnUntil=homeDeadline(j.operation.stopAt,now);
     if(!j.returnUntil)refused();
     j.wiredPending=!recovery && j.allowWideDiscover===true;
     trace('home-continue');return {remainingMs:Math.floor(j.returnUntil-now),checkEthernet:j.allowWired===true || j.wiredPending};
    }
    if(recovery)trace('home-recovery-requested');
    trace('claim');
    const withinReturn=()=>j.method!=='ap' || performance.now()<j.returnUntil;
    if(!withinReturn()){trace('home-expired');refused();}
    j.consumed=true;
    if(!j.operation.protect(performance.now()))refused();
    const publish=(device,link)=>{
     if(!device || !link || !currentVisit() || !withinReturn() || !link.current()){trace(!device?'identity-changed':'link-lost');return {device:null};}
     // A delayed poll cannot renew Smart identity. AP has just verified on the home network.
     const deadline=Math.min(j.operation.stopAt,j.method==='smart'?j.receiptUntil:Math.min(j.returnUntil,performance.now()+setupTiming.receipt));
     if(!Number.isFinite(deadline) || performance.now()>=deadline){trace('verification-timeout');return {device:null};}
     const claim=handoff={j,device:Object.freeze(device),link,deadline,controller:new AbortController(),permit:handoffPermit(device,deadline)};
     j.operation.signal.addEventListener('abort',()=>{if(claim===handoff)interrupt();},{once:true});
     if(recovery)trace('home-recovery-verified');
      trace('claim-ready');return recovery?{device,recovery:true}:{device};
    };
    if(j.method==='smart' && !j.radio.pinned.wired && !j.radio.observed){trace('handoff-incomplete-radio');return {device:null};}
    if(j.method==='smart')return publish(j.device,await smartLink(j.radio,j.ip,radioNetworks,j.operation.signal));
    // With no report, require explicit purple confirmation and the original SoftAP pair.
    // Never downgrade a partial, contradictory or failed report to a new search.
    const recover=j.noReport && j.purpleConfirmed && !j.ip && !j.reportMac && !j.reportName;
    if(!j.interfaceId || (recover?!usableMac(j.hotspot):!j.reportMac || !j.reportName || !j.ip)){
     trace('missing-proof');return {device:null};
    }
    const remaining=Math.max(0,Math.ceil(j.returnUntil-performance.now()));
    const signal=AbortSignal.any([shutdown.signal,j.controller.signal,j.operation.signal,AbortSignal.timeout(remaining),...(clientSignal?[clientSignal]:[])]);
    transportActive=true;
    try{
     let link;
     const r=await findHomeDevices({ssid:j.ssid,interfaceId:j.interfaceId,allowHomeRebind:true,allowWired:j.allowWired===true,
       wiredDiscovery:takeWiredDiscovery(j),
       ...(recover?{hotspot:j.hotspot,allowWideDiscover:j.allowWideDiscover===true && !recovery}:{ip:j.ip,mac:j.reportMac}),
       wifiVisit:options.winAPPrepare===true && !recovery && recover ? ()=>currentVisit() && withinReturn() : undefined,
       signal,trace,reportOnly:true,onVerifiedLink:value=>{link=value;}});
     if(!withinReturn()){trace('home-expired');return {device:null};}
     if(signal.aborted || !currentVisit()){trace('link-lost');return {device:null};}
     if(r?.networkReady===false && !r.ambiguous && !r.devices?.length && j.operation.waitForHome(performance.now())){
      // Mac Ethernet is a Continue-only check. Retry remains Wi-Fi only.
      if(options.macWiredReceiver===true)j.allowWired=false;
      trace('network-wait');j.consumed=false;return {networkReady:false};
     }
     if(r?.networkReady!==true || !Array.isArray(r.devices) || r.ambiguous || r.devices.length!==1){
      const ambiguous=Boolean(r?.ambiguous || r?.devices?.length>1);
      trace(ambiguous?'ambiguous':'no-peer');return {device:null,ambiguous};
     }
     const expected=recover?r.recovered:{ip:j.ip,mac:j.reportMac,name:j.reportName};
     return publish(receiptDevice(expected,r.devices[0]),link);
    }finally{transportActive=false;}
   }
   if(action==='cancel'){
    if(!j.cancel)j.trace('cancelled');
    j.cancel?.();j.consumed=true;j.controller.abort();j.operation.revoke();
    return status(j);
   }
   reject(404,'Unknown setup operation.');
  },close(){closed=true;interrupt();shutdown.abort();current?.cancel?.();current?.controller.abort();}
 };
}
export {SetupError};