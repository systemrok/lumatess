import {randomUUID} from 'node:crypto';
import {isIPv4} from 'node:net';
import {homeAddress,usableMac} from './setup-ap-completion.js';
import {smartNetworks as detectNetworks,isMacBssidReason,listSmartSenders,validSmartTarget,prepareSmartReceiver} from './setup-smart.js';

class SetupError extends Error { constructor(status,message){super(message);this.status=status;} }
const reject=(code,message)=>{throw new SetupError(code,message);};
const privateIP=ip=>typeof ip==='string'&&isIPv4(ip)&&/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip);

const messages={
 'ap-await-purple':'Waiting for the device report or blinking-purple confirmation.',
 'ap-not-sent':'The AP finish command was not sent.',
 'ap-completed':'The device acknowledged AP setup completion.',
 'ap-unconfirmed':'The Tittle reported an address; AP setup completion was not acknowledged.',
 'ap-finish-unconfirmed':'No matching completion reply. The finish command will not be repeated.',
 sending:'Sending Wi-Fi details.', sent:'Credentials sent. No address was reported.',
 reported:'The device reported a network address. Joining home Wi-Fi is not confirmed.',
 completed:'The device confirmed Smart Config completion.',
 'completion-unconfirmed':'Device identity verified. No matching completion reply was received.',
 'timed-out':'Setup timed out.', unverified:'The send outcome is unknown.',
 cancelled:'Stopped. Details already sent cannot be recalled.', failed:'Setup could not finish.'
};
export function createSetupSession(options){
 const {runAP=async o=>(await import('./setup-ap.js')).runAP(o),runSmart=async o=>(await import('./setup-smart.js')).runSmart(o),checkAP=async ()=>(await import('./setup-ap.js')).checkAP()}=options;
 const {smartNetworks=detectNetworks,
  findHomeDevices=async ctx=>(await import('./setup-home-find.js')).findHomeDevices(ctx)}=options;
 // A send needs a fresh interface inventory, not another WLAN permissions probe.
 const senders=options.smartNetworks??listSmartSenders;
 const shutdown=new AbortController();
 const lookup=async(provider)=>{try{const rows=await provider();return Array.isArray(rows)?rows:[];}catch{return [];}};
 let current,transportActive=false,closed=false;
 const status=j=>({id:j.id,state:j.state,message:messages[j.state],...(j.ip?{ip:j.ip}:{}),
  ...(typeof j.saved==='boolean'?{saved:j.saved}:{})});
 // Only native completion handlers call this, never a status read or a renderer payload.
 function confirm(j,ip,mac,name){
  j.ip=ip;j.state=j.method==='ap'?'ap-completed':'completed';
  j.saving=(async()=>{
   try {await options.saveDevice({ipAddress:ip,macAddress:mac.toLowerCase(),...(name?{name}:{})});j.saved=true;}
   catch {j.saved=false;} // Setup was acknowledged even if local persistence failed.
  })();
  return j.saving;
 }
 const find=id=>{if(!current||current.id!==id)reject(404,'Setup session not found.');return current;};
 return {
  busy:()=>transportActive,
  async handle(action,b={},clientSignal){
   if(action==='smart-prepare'){
    if(options.smartReceiverCheck!==true)reject(404,'Setup unavailable.');
    if(transportActive || closed)reject(409,'Another setup is in progress.');
    if(!b || Object.keys(b).join(',')!=='choice' || typeof b.choice!=='string' || b.choice.length!==64 || !/^[a-f0-9]+$/.test(b.choice))reject(400,'Choose a local sending interface.');
    const signal=clientSignal?AbortSignal.any([shutdown.signal,clientSignal]):shutdown.signal;
    transportActive=true;
    try {const result=await (options.prepareSmartReceiver??prepareSmartReceiver)(b.choice,signal);return {ready:!signal.aborted && result?.ready===true};}
    catch{return {ready:false};}finally{transportActive=false;}
   }
   if(action==='smart-networks')return {networks:(await lookup(smartNetworks)).map(({choice,ssid,bssid,bssidReason,interface:name,localIp})=>
     ({choice,ssid,bssid,interface:name,localIp,...(!bssid && isMacBssidReason(bssidReason)?{bssidReason}:{})}))};
   if(action==='ap-prepare' || action==='ap-preflight'){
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
       const reason=ready?'checked':!signal.aborted && ['profile','port-busy','no-wifi','ambiguous','address'].includes(result?.reason)?result.reason:'unavailable';
       return {ready,profile,reason};
      }
      const prepare=options.prepareAP ?? (await import('./setup-ap.js')).prepareAP;
      return {ready:(await prepare(signal)).ready===true && !signal.aborted};
    }catch{return action==='ap-preflight'?{ready:false,profile:'unknown',reason:'unavailable'}:{ready:false};}finally{transportActive=false;}
   }
   if(action==='ap-check'){try{return {ready:(await checkAP()).ready===true};}catch{return {ready:false};}}
   if(action==='start'){
    if(closed || transportActive)reject(409,'Another setup is in progress.');
    if(!b||b.confirmed!==true||!['ap','smart'].includes(b.method)||typeof b.ssid!=='string'||!(b.method==='smart'?b.ssid:b.ssid.trim())||Buffer.byteLength(b.ssid)>32||typeof b.password!=='string'||Buffer.byteLength(b.password)>63||/[\x00\r\n]/.test(b.ssid+b.password)) reject(400,'Confirm the setup method and enter valid Wi-Fi details.');
    const {method,ssid,password}=b;
    let network;
    if(method==='smart'){
     if(typeof b.choice!=='string'||b.choice.length!==64||!/^[a-f0-9]+$/.test(b.choice)||!validSmartTarget(b)||
        Object.keys(b).some(k=>!['method','choice','ssid','bssid','password','confirmed'].includes(k)))
       reject(400,'Choose a local sending interface and enter valid Wi-Fi details.');
     transportActive=true;
     try{
      const matches=(await lookup(senders)).filter(n=>n?.choice===b.choice);
      if(closed||matches.length!==1||!privateIP(matches[0].localIp)||typeof matches[0].interface!=='string'||!matches[0].interface)
        reject(422,'The selected local sending interface is unavailable.');
      const {choice,interface:name,localIp}=matches[0];
      network={choice,interface:name,localIp,bssid:b.bssid.toLowerCase(),confirmed:true};
     }finally{transportActive=false;}
    }
    const job=current={id:randomUUID(),state:'sending',method,controller:new AbortController()};transportActive=true;
    const waiting=()=>['sending','ap-await-purple'].includes(job.state);
    const expire=()=>{job.controller.abort();if(waiting())job.state='timed-out';};
    let timer=setTimeout(expire,90000);timer.unref();
    let ap={};
    if(method==='ap'){
     job.ssid=ssid;
     const gate=Promise.withResolvers();job.purple=gate.resolve;
     ap={purple:gate.promise,onAPBinding:id=>{job.interfaceId=id;},onAwaitPurple:()=>{
      if(job.controller.signal.aborted || !job.purple || job.state!=='sending')return;
      job.state='ap-await-purple';clearTimeout(timer);timer=setTimeout(expire,80000);timer.unref();
     }};
    }
    Promise.resolve().then(()=>(method==='ap'?runAP:runSmart)({ssid,password,...network,...ap,signal:job.controller.signal,onStage:()=>{}})).then(result=>{
     if(job.controller.signal.aborted)return;
     if(method==='ap' && ['confirmed','unconfirmed','not-sent'].includes(result?.completion)){
      if(result.ip!==null && !(homeAddress(result.ip) && usableMac(result.mac))){job.state='unverified';return;}
      if(result.ip){job.ip=result.ip;job.reportMac=result.mac.toLowerCase();}
      job.state=({'confirmed':'ap-completed','unconfirmed':'ap-finish-unconfirmed','not-sent':'ap-not-sent'})[result.completion];return;
     }
     if(isIPv4(result?.ip)){
      job.state='reported';
      if(homeAddress(result.ip)){
       job.ip=result.ip;
       if(method==='ap' && usableMac(result.mac))job.reportMac=result.mac.toLowerCase();
       if(result.completion==='confirmed' && usableMac(result.mac)){
        clearTimeout(timer);
        return confirm(job,result.ip,result.mac);
       }
       if(method==='smart' && result.completion==='unconfirmed')job.state='completion-unconfirmed';
      }
     }else{
      // Only the AP transport returns {ip:null} after flushing credentials and waiting for a report.
      job.state=method==='ap'&&result?.ip===null?'sent':'unverified';
     }
    },e=>{
     if(!job.controller.signal.aborted)job.state=method==='ap' && e?.finishAttempted===true ? 'ap-finish-unconfirmed' : ['AP_TIMEOUT','SMART_TIMEOUT'].includes(e?.code)?'timed-out':'failed';
    }).finally(()=>{clearTimeout(timer);job.purple=null;transportActive=false;});
    return status(job);
   }
   const j=find(b.id);
   if(j.saving)await j.saving; // Do not publish a terminal result before the inventory write settles.
   if(action==='status')return status(j);
   if(action==='ap-purple'){
    if(Object.keys(b).sort().join(',')!=='confirmed,id' || b.confirmed!==true)reject(400,'Confirm blinking purple.');
    if(closed || j.controller.signal.aborted || j.state!=='ap-await-purple' || !j.purple)reject(409,'AP finish is no longer pending.');
    const resume=j.purple;j.purple=null;j.state='sending';resume(true);return status(j);
   }
   if(action==='ap-find' || action==='ap-choose'){
    const choose=action==='ap-choose';
    if(closed || transportActive || j.method!=='ap' || !['sent','reported','ap-completed','ap-not-sent','ap-finish-unconfirmed','ap-unconfirmed'].includes(j.state))reject(409,'Home Wi-Fi search unavailable.');
    if(Object.keys(b).sort().join(',')!==(choose?'choice,id':'id'))reject(400,'Invalid device search.');
    if(!choose && j.homeResult)return j.homeResult;
    const selected=choose && j.choices?.get(b.choice);
    if(choose && (!selected || performance.now()>=j.choicesUntil))reject(409,'Search again before choosing a device.');
    j.choices=new Map();transportActive=true;
    try{
     const empty={networkReady:false,found:false,choices:[]};
     if(!j.interfaceId)return empty;
     const signal=clientSignal?AbortSignal.any([shutdown.signal,clientSignal]):shutdown.signal;
     const match=selected || {ip:j.ip,mac:j.reportMac};
     const saved=options.listSaved?(await lookup(options.listSaved)).map(({ipAddress,macAddress})=>({ipAddress,macAddress})):[];
     if(signal.aborted)return empty;
     const r=await findHomeDevices({ssid:j.ssid,interfaceId:j.interfaceId,allowHomeRebind:true,ip:match.ip,mac:match.mac,saved,signal});
     if(closed || signal.aborted || r?.networkReady!==true || !Array.isArray(r.devices))return empty;
     const devices=r.devices.filter(d=>homeAddress(d?.ip) && usableMac(d.mac) && typeof d.name==='string' && d.name.trim());
     const unique=devices.filter(d=>devices.filter(x=>x.mac.toLowerCase()===d.mac.toLowerCase() || x.ip===d.ip).length===1);
     if(match.mac){
      const found=unique.find(d=>d.mac.toLowerCase()===match.mac);
      if(!found)return {...empty,networkReady:true};
      try{await options.saveDevice({ipAddress:found.ip,macAddress:match.mac,name:found.name});j.saved=true;}catch{j.saved=false;}
      return j.homeResult={networkReady:true,found:true,choices:[],saved:j.saved};
     }
     // With no report, even the only responder may be an unrelated Tittle.
     // Identical display names cannot serve as a user's physical identification.
     const choices=[];
     for(const d of unique){
      if(devices.filter(x=>x.name.trim().toLowerCase()===d.name.trim().toLowerCase()).length!==1)continue;
      const choice=randomUUID();j.choices.set(choice,{ip:d.ip,mac:d.mac.toLowerCase()});choices.push({choice,name:d.name});
     }
     j.choicesUntil=performance.now()+120000;
     return {networkReady:true,found:false,choices,ambiguous:unique.length>choices.length};
    }finally{transportActive=false;}
   }
   if(action==='cancel'){
    if(['sending','ap-await-purple'].includes(j.state)){j.controller.abort();j.purple?.(false);j.purple=null;j.state='cancelled';}
    return status(j);
   }
   reject(404,'Unknown setup operation.');
  },close(){closed=true;shutdown.abort();current?.controller.abort();}
 };
}
export {SetupError};
