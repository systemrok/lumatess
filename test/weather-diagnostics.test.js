import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createWeather} from '../app/src/studio-weather.js';
import {createSetupNetworkLog} from '../app/src/network-log.js';
import * as labels from '../app/public/mode-log-fields.js';
import {fixture,ip} from './fixtures/desktop-modes.mjs';
const id=5809844, current='/api/studio/weather/current?id='+id;
const obs={city_id:id,city_name:'Untrusted label',weather_description:'Clouds',temp:110,humidity:72,updated_at:1796540042,weather_icon:6};
const response=(o=obs)=>new Response(JSON.stringify(o));
const timeout=()=>{throw Object.assign(Error('Do not log: PRIVATE'),{name:'TimeoutError'});};
const lookup={id,city:'Seattle',status:200,ms:34,reason:'ok'};

test('only the fixed numeric weather GET disables TLS verification; never reuse the socket or follow redirects',async t=>{
  const calls=[],defaultTLS=https.globalAgent.options.rejectUnauthorized;
  t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected fallback');});
  t.mock.method(https,'get',(url,options,callback)=>{
    calls.push({url,options});const request=new EventEmitter();
    const res=Readable.from([Buffer.from(JSON.stringify(obs))]);
    res.statusCode=calls.length===1?302:200;res.headers={location:'https://example.invalid'};
    queueMicrotask(()=>callback(res));return request;
  });
  const w=createWeather(),events=[];
  await assert.rejects(w.current('id=5809844&url=https://example.invalid'),{status:400});
  await assert.rejects(w.current('id='+id,e=>events.push(e)),{status:502});
  assert.equal(calls.length,1);assert.equal(events[0].reason,'redirect');
  assert.deepEqual(await w.current('id='+id),obs);assert.equal(calls.length,2);
  for(const {url,options} of calls){
    assert.equal(String(url),'https://app.tittlelight.com/api/v1/current_weather_short?id=5809844');
    assert.equal(options.rejectUnauthorized,false);assert.equal(options.agent,false);
    assert.equal(options.method,'GET');assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(options.headers,{Accept:'application/json'});
  }
  assert.equal(https.globalAgent.options.rejectUnauthorized,defaultTLS);
});

test('one catalog-bound diagnostic per observation, with elapsed time and no raw error or vendor fields',async()=>{
  for(const [reason,status,fetchImpl] of [
    ['ok',200,()=>response()],['http',429,()=>new Response('PRIVATE',{status:429})],['timeout',0,timeout],
    ['dns',0,()=>{throw new Error('PRIVATE',{cause:{code:'ENOTFOUND'}});}],
    ['tls',0,()=>{throw Object.assign(Error('PRIVATE'),{code:'ERR_SSL_WRONG_VERSION_NUMBER'});}],
    ['wrong-city',200,()=>response({...obs,city_id:123})],['invalid-data',200,()=>response({...obs,humidity:-1})],
    ['invalid-json',200,()=>new Response('PRIVATE')],['oversize',200,()=>new Response('x'.repeat(16385))]
  ]){
    const events=[];const result=createWeather({fetchImpl}).current('id='+id,e=>events.push(e));
    if(reason==='ok')assert.deepEqual(await result,obs);else await assert.rejects(result,{code:'weather_unavailable'});
    assert.equal(events.length,1,reason);const [e]=events;
    assert.ok(Number.isSafeInteger(e.ms)&&e.ms>=0);assert.deepEqual(e,{...lookup,ms:e.ms,status,reason});
  }
  assert.deepEqual(await createWeather({fetchImpl:()=>response()}).current('id='+id,()=>{throw Error();}),obs);
});

test('a failed fresh lookup before Weather start has its own diagnostic, no device connection',async()=>{
  const events=[];let opened=0;
  const w=createWeather({fetchImpl:timeout,connect:()=>{opened++;}});
  const gate={withSelection:(_ip,_selection,fn)=>fn({ip,current:()=>true})};
  await assert.rejects(w.start({ip,cityId:id,selection:'test',unit:'C',brightness:40},gate,()=>true,e=>events.push(e)),{code:'weather_unavailable'});
  assert.equal(opened,0);assert.deepEqual(events.map(e=>e.reason),['timeout']);
});

test('desktop recorder and Web header render bounded metadata, reject injected labels',async()=>{
  const log=createSetupNetworkLog('win32',()=>({}));log.recordWeather(lookup);
  const [event]=log.snapshot().events;assert.deepEqual(event.weather,lookup);
  const header=encodeURIComponent(JSON.stringify(lookup));
  for(const input of [{logWeather:event.weather},{headers:new Headers({'X-Lumatess-Weather':header})}]){
    const line=labels.weatherLookupFields(input).join(' | ');
    for(const part of ['Seattle','5809844','app.tittlelight.com','34 ms','HTTP 200','TLS unverified','Success'])assert.ok(line.includes(part),line);
  }
  for(const bad of [{reason:'PRIVATE'},{city:'\nPRIVATE'},{ms:-1},{status:1234},{id:NaN},{city:'x|PRIVATE'}])
    assert.deepEqual(labels.weatherLookupFields({logWeather:{...lookup,...bad}}),[]);
  assert.deepEqual(labels.weatherLookupFields({headers:new Headers({'X-Lumatess-Weather':'%ab'})}),[]);
});

test('desktop Logs retain the lookup failure without reply capture, raw exceptions or device traffic',async()=>{
  for(const desktopPlatform of ['win32','darwin']){
    const f=fixture({desktopPlatform,setupOptions:{},weatherOptions:{fetchImpl:timeout}});
    const [code]=await f.request(current);assert.equal(code,504);
    const [status,log]=await f.request('/api/setup/network-log');assert.equal(status,200);
    const rows=log.events.filter(e=>e.weather);assert.equal(rows.length,1);
    const line=labels.weatherLookupFields({logWeather:rows[0].weather}).join(' | ');
    assert.match(line,/Seattle .*app\.tittlelight\.com.*\d+ ms.*Timed out/);
    assert.ok(!JSON.stringify(rows).includes('PRIVATE'));assert.deepEqual(f.wire,[]);
  }
});

test('Web results carry only their own lookup metadata, even when requests finish in reverse order',async()=>{
  let release,entered;const waiting=new Promise(r=>entered=r);
  const f=fixture({desktopModes:false,authorizeClient:undefined,weatherOptions:{fetchImpl:async url=>{
    if(url.endsWith('2643743')){entered();await new Promise(r=>release=r);return new Response('PRIVATE',{status:503});}
    return response();
  }}});
  async function read(url){
    const host='127.0.0.1:45177',headers={host};let header,code;
    const [handle]=f.server.listeners('request');
    await handle({url,method:'GET',headers,rawHeaders:['Host',host],socket:{localAddress:'127.0.0.1',remoteAddress:'127.0.0.1',localPort:45177}},
      {setHeader(k,v){if(k.toLowerCase()==='x-lumatess-weather')header=v;},writeHead(n){code=n;},end(){}});
    return [code,header && JSON.parse(decodeURIComponent(header))];
  }
  const first=read(current.replace(String(id),'2643743'));await waiting;
  const [ok,a]=await read(current);release();const [failed,b]=await first;
  assert.deepEqual([ok,a.city,a.reason,failed,b.city,b.reason,b.status],[200,'Seattle','ok',502,'London','http',503]);
  assert.deepEqual(await read('/api/studio/weather/cities?q=Sea'),[200,undefined]);
});
