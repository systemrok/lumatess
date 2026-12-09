import {readFile} from 'node:fs/promises';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {openModeSession} from './studio-clock-session.js';
import {createDeviceStatusPacket,parseDeviceStatus} from './tittle-protocol.js';

const decompress=promisify(gunzip);
const fold=s=>s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/ß/g,'ss');
export class WeatherError extends Error {
  constructor(status,code,message){super(message);Object.assign(this,{status,code});}
}
function unverifiedWeather(unit,minor,receipt){
  const {flushed=false,received=0,prefix}=receipt??{};
  const hex=prefix?.toString('hex').match(/../g)?.join(' ');
  const evidence=received?`${received} reply byte${received===1?'':'s'}${received>prefix.length?`; first ${prefix.length}`:''}: ${hex}`:'no reply bytes';
  return new WeatherError(502,'weather_ack_unverified',`Weather °${unit} request (firmware 2.${minor}): ${flushed?'locally written':'local write not confirmed'}; ${evidence}. Display not verified; no retry.`);
}
function invalid(){throw new WeatherError(400,'invalid_request','Invalid Weather request.');}
let directory;
function catalog(){
  return directory??=readFile(new URL('../resources/weather/cities.gz',import.meta.url)).then(bytes=>decompress(bytes,{maxOutputLength:32*1024*1024})).then(json=>{
    const rows=JSON.parse(json), keys=rows.map(r=>fold(r.slice(0,4).join(' '))), ids=new Map(rows.map(r=>[r[0],r]));
    return {rows,keys,ids};
  }).catch(()=>{directory=undefined;throw new WeatherError(503,'catalog_unavailable','Weather directory unavailable.');});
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
  const {rows,keys,ids}=await catalog(), terms=fold(q).trim().split(/\s+/), offset=Number(start);
  if(!terms[0])return {total:rows.length,rows:rows.slice(offset,offset+40)};
  if(terms.length===1 && decimal(terms[0])){
    const row=ids.get(Number(terms[0]));return {total:row?1:0,rows:row && !offset?[row]:[]};
  }
  const phrase=terms.join(' '), exact=[], prefix=[], other=[];
  for(let i=0;i<keys.length;i++)if(terms.every(word=>keys[i].includes(word))){
    const name=fold(rows[i][1]);(name===phrase?exact:name.startsWith(phrase)?prefix:other).push(rows[i]);
  }
  const ordered=exact.concat(prefix,other);return {total:ordered.length,rows:ordered.slice(offset,offset+40)};
}

const integer=(n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max;
const label=s=>typeof s==='string' && s.trim().length>0 && s.length<=256 && !/[\p{Cc}\p{Cf}]/u.test(s);
const vendor='https://app.tittlelight.com/api/v1/current_weather_short?id=';
export function createWeather({fetchImpl=fetch,connect,replyMs=2500}={}){
  async function lookup(id){
    if(!integer(id,1,0xffffffff))invalid();
    if(!(await catalog()).ids.has(id))throw new WeatherError(404,'unknown_city','Location not in the Weather directory.');
    const signal=AbortSignal.timeout(8000);let response;
    try {
      response=await fetchImpl(vendor+id,{method:'GET',redirect:'error',signal,headers:{Accept:'application/json'}});
      if(response.status!==200 || Number(response.headers.get('content-length'))>16384)throw Error();
      const chunks=[];let size=0;
      for await(const part of response.body){if((size+=part.length)>16384)throw Error();chunks.push(part);}
      const {city_id,city_name,weather_description,temp,humidity,updated_at,weather_icon}=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      if(city_id!==id || !label(city_name) || !label(weather_description) || !integer(temp,0,255) || !integer(humidity,0,100) ||
         !integer(updated_at,1,8640000000000) || !integer(weather_icon,0,65535))throw Error();
      return {city_id,city_name,weather_description,temp,humidity,updated_at,weather_icon};
    }catch{
      if(response?.body && !response.body.locked)await response.body.cancel().catch(()=>{});
      throw new WeatherError(signal.aborted?504:502,'weather_unavailable','Current weather unavailable for this location.');
    }
  }
  async function current(raw){
    const {id}=query(raw,['id']);if(!decimal(id))invalid();return lookup(Number(id));
  }
  async function start(body,gate,clientPresent){
    const {ip,selection,cityId,brightness,unit}=body;
    if(Object.keys(body).some(k=>!['ip','selection','cityId','brightness','unit'].includes(k)) ||
       !integer(cityId,1,0xffffffff) || !integer(brightness,0,255) || !['C','F'].includes(unit))invalid();
    return gate.withSelection(ip,selection,async proof=>{
      let session,attempted=false;
      const check=()=>{if(!proof.current() || !clientPresent())throw new WeatherError(409,'selection_changed',attempted?
        'Selection changed; Weather outcome unknown. No retry.':'Selection changed. No Weather command sent.');};
      const w=await lookup(cityId);check();
      // Retail >BIHBBBB4x2s. temp already contains the +100 offset, regardless of display unit.
      const p=Buffer.alloc(17);p[0]=0xb0;p.writeUInt32BE(cityId,1);p.writeUInt16BE(w.weather_icon,5);
      p.set([w.temp,w.humidity,brightness,unit==='F'?1:0],7);p.set([13,10],15);
      const limit=Math.min(2500,replyMs),deadline=performance.now()+2*limit;
      async function exchange(packet){
        let timer;try{return await Promise.race([session.exchange(packet),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Reply deadline')),limit);})]);}
        finally{clearTimeout(timer);}
      }
      try{
        session=openModeSession(proof.ip,deadline,connect);
        const fw=parseDeviceStatus(await exchange(createDeviceStatusPacket()));
        if(fw.firmwareVersionHigh!==2 || fw.firmwareVersionLow!==proof.minor)throw Error();
        check();attempted=true;
        const reply=await exchange(p);check();
        if(!reply.equals(Buffer.from('0000b0000d0a','hex')))throw Error();
        return {ok:true,weatherAckVerified:true,cityId,unit,observation:w};
      }catch(e){if(e instanceof WeatherError)throw e;
        throw attempted?unverifiedWeather(unit,proof.minor,session.receiptFor(p)):
          new WeatherError(502,'status_unverified','Tittle status not verified. No Weather command sent.');
      }finally{session?.close();}
    });
  }
  return {current,start};
}
