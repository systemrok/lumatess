import {Worker} from 'node:worker_threads';
import https from 'node:https';
import {openModeSession} from './studio-clock-session.js';
import {createDeviceStatusPacket,parseDeviceStatus} from './tittle-protocol.js';


const fold=s=>s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/ß/g,'ss');
export class WeatherError extends Error {
  constructor(status,code,message){super(message);Object.assign(this,{status,code});}
}
function unverifiedWeather(unit,minor,receipt){
  const {flushed=false,received=0,prefix}=receipt??{};
  const hex=prefix?.toString('hex').match(/../g)?.join(' ');
  const evidence=received?`${received} reply byte${received===1?'':'s'}${received>prefix.length?`; first ${prefix.length}`:''}: ${hex}`:'no reply bytes';
  return new WeatherError(502,'weather_ack_unverified',`Weather °${unit} request (firmware 2.${minor}): ${flushed?'locally written':'local write not confirmed'}; ${evidence}. No retry.`);
}
function invalid(){throw new WeatherError(400,'invalid_request','Invalid Weather request.');}
// One lazy worker for this process. An idle directory cannot hold the app open.
let currentWorker,serial=0;
const noDirectory=()=>new WeatherError(503,'catalog_unavailable','Weather directory unavailable.');
function createDirectoryWorker(){
  const worker=new Worker(new URL('./weather-directory.js',import.meta.url),{execArgv:[]});
  const pending=new Map();let idle;
  function stop(){
    if(currentWorker?.worker!==worker)return;
    currentWorker=undefined;clearTimeout(idle);
    for(const request of pending.values()){
      clearTimeout(request.timeout);request.reject(noDirectory());
    }
    pending.clear();void worker.terminate();
  }
  worker.on('error',stop).on('exit',stop);
  worker.on('message',({id,result,error})=>{
    const request=pending.get(id);
    if(!request)return;
    pending.delete(id);clearTimeout(request.timeout);
    if(error)request.reject(noDirectory());else request.resolve(result);
    if(!pending.size){worker.unref();idle=setTimeout(stop,60000);idle.unref();}
  });
  return {worker,search(terms,offset){
    if(pending.size>=64)throw noDirectory();
    clearTimeout(idle);worker.ref();
    return new Promise((resolve,reject)=>{
      const id=++serial;
      pending.set(id,{resolve,reject,timeout:setTimeout(stop,10000)});
      try {worker.postMessage({id,terms,offset});} catch {stop();}
    });
  }};
}
async function search(terms,offset){
  try {return await (currentWorker??=createDirectoryWorker()).search(terms,offset);}
  catch {throw noDirectory();}
}
function query(raw,allowed){
  if(raw.length>2048 || raw.includes('#') || /%(?![0-9a-f]{2})/i.test(raw))invalid();
  const params=new URLSearchParams(raw), out=Object.create(null);
  for(const [k,v] of params){if(!allowed.includes(k) || Object.hasOwn(out,k) || /[\p{Cc}\uFFFD]/u.test(v))invalid();out[k]=v;}
  return out;
}
const decimal=s=>/^(?:0|[1-9]\d*)$/.test(s) && Number.isSafeInteger(Number(s));
export async function weatherCities(raw){
  const {q='',start='0'}=query(raw,['q','start']);
  if(q.length>120 || !decimal(start))invalid();
  return search(fold(q).trim().split(/\s+/),Number(start));
}

const integer=(n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max;
const label=s=>typeof s==='string' && s.trim().length>0 && s.length<=256 && !/[\p{Cc}\p{Cf}]/u.test(s);
const vendor='https://app.tittlelight.com/api/v1/current_weather_short?id=';
// The vendor certificate has expired. Only this fixed, public, credential-free
// GET uses unauthenticated TLS. Never pool this socket or follow Location.
function vendorGet(id,signal){
  return new Promise((resolve,reject)=>{
    const request=https.get(vendor+id,{method:'GET',agent:false,rejectUnauthorized:false,
      signal,headers:{Accept:'application/json'}},body=>{
      resolve({status:body.statusCode,length:body.headers['content-length'],body});
    });
    request.once('error',reject);
  });
}
function failureReason(error,signal){
  const code=error?.cause?.code ?? error?.code;
  if(signal?.aborted || error?.name==='TimeoutError' || code==='ETIMEDOUT')return 'timeout';
  if(code==='ENOTFOUND' || code==='EAI_AGAIN')return 'dns';
  if(code==='ECONNREFUSED')return 'refused';
  if(code==='ENETUNREACH' || code==='EHOSTUNREACH')return 'offline';
  if(code==='ECONNRESET' || code==='EPIPE' || code==='ERR_STREAM_PREMATURE_CLOSE')return 'connection';
  if(/^(?:ERR_SSL_|ERR_TLS_|CERT_|UNABLE_TO_VERIFY)/.test(code))return 'tls';
  return 'network';
}
export function createWeather({fetchImpl,connect,replyMs=2500}={}){
  async function lookup(id,record){
    if(!integer(id,1,0xffffffff))invalid();
    let started=performance.now(),signal,response,city='',status=0,reason='catalog';
    try {
      const [row]=(await search([String(id)],0)).rows;
      if(!row){reason='unknown-city';throw new WeatherError(404,'unknown_city','Location not in the Weather directory.');}
      city=row[1];started=performance.now();signal=AbortSignal.timeout(8000);reason='network';
      response=fetchImpl ? await fetchImpl(vendor+id,{method:'GET',redirect:'error',signal,headers:{Accept:'application/json'}})
                         : await vendorGet(id,signal);
      status=response.status;
      if(status!==200){reason=status>=300 && status<400?'redirect':'http';throw Error();}
      if(Number(response.length ?? response.headers?.get('content-length'))>16384){reason='oversize';throw Error();}
      const chunks=[];let size=0;
      for await(const part of response.body){if((size+=part.length)>16384){reason='oversize';throw Error();}chunks.push(part);}
      reason='invalid-json';
      const {city_id,city_name,weather_description,temp,humidity,updated_at,weather_icon}=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      reason=integer(city_id,1,0xffffffff) && city_id!==id?'wrong-city':'invalid-data';
      if(city_id!==id || !label(city_name) || !label(weather_description) || !integer(temp,0,255) || !integer(humidity,0,100) ||
         !integer(updated_at,1,8640000000000) || !integer(weather_icon,0,65535))throw Error();
      reason='ok';
      return {city_id,city_name,weather_description,temp,humidity,updated_at,weather_icon};
    }catch(error){
      if(!signal)throw error;
      if(reason==='network')reason=failureReason(error,signal);
      if(response?.body?.destroy)response.body.destroy();
      else if(response?.body && !response.body.locked)await response.body.cancel().catch(()=>{});
      throw new WeatherError(reason==='timeout'?504:502,'weather_unavailable','Current weather unavailable for this location.');
    }finally{
      try{record?.({id,city,ms:Math.round(performance.now()-started),status,reason});}catch{/* Logs never change a lookup. */}
    }
  }
  async function current(raw,record){
    const {id}=query(raw,['id']);if(!decimal(id))invalid();return lookup(Number(id),record);
  }
  async function start(body,gate,clientPresent,record){
    const {ip,selection,cityId,brightness,unit}=body;
    if(Object.keys(body).some(k=>!['ip','selection','cityId','brightness','unit'].includes(k)) ||
       !integer(cityId,1,0xffffffff) || !integer(brightness,0,255) || !['C','F'].includes(unit))invalid();
    return gate.withSelection(ip,selection,async proof=>{
      let session,attempted=false;
      const check=()=>{if(!proof.current() || !clientPresent())throw new WeatherError(409,'selection_changed',attempted?
        'Selection changed; Weather outcome unknown. No retry.':'Selection changed. No Weather command sent.');};
      const w=await lookup(cityId,record);check();
      // Retail >BIHBBBB4x2s. temp already contains the +100 offset, regardless of display unit.
      const p=Buffer.alloc(17);p[0]=0xb0;p.writeUInt32BE(cityId,1);p.writeUInt16BE(w.weather_icon,5);
      p.set([w.temp,w.humidity,brightness,unit==='F'?1:0],7);p.set([13,10],15);
      const limit=Math.min(2500,replyMs),deadline=performance.now()+2*limit;
      async function exchange(packet,framing){
        let timer;try{return await Promise.race([session.exchange(packet,{...framing,until:performance.now()+limit}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Reply deadline')),limit);})]);}
        finally{clearTimeout(timer);}
      }
      try{
        session=openModeSession(proof.ip,deadline,connect);
        const fw=parseDeviceStatus(await exchange(createDeviceStatusPacket()));
        if(fw.firmwareVersionHigh!==2 || fw.firmwareVersionLow!==proof.minor)throw Error();
        check();attempted=true;
        // Only this Weather write, after fresh status on this stream, may use the 2.5 reply.
        const shortWeatherAck=fw.firmwareVersionLow===5;
        const reply=await exchange(p,{shortWeatherAck});check();
        if(!reply.equals(Buffer.from('0000b0000d0a','hex')) &&
           !(shortWeatherAck && reply.equals(Buffer.from('00000d0a','hex'))))throw Error();
        return {ok:true,weatherAckVerified:true,cityId,unit,observation:w};
      }catch(e){if(e instanceof WeatherError)throw e;
        throw attempted?unverifiedWeather(unit,proof.minor,session.receiptFor(p)):
          new WeatherError(502,'status_unverified','Tittle status not verified. No Weather command sent.');
      }finally{session?.close();}
    });
  }
  return {current,start};
}
