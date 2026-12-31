import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStudioServer} from '../app/src/server.js';
import {readCurrentMode} from '../app/src/tittle-protocol.js';


const primary='http://primary.test', secondary='https://alt.example.test:9443';
async function fixture(t) {
  const flags={LUMATESS_PUBLIC_ORIGIN:primary,LUMATESS_EXTRA_APP_ORIGIN:secondary,LUMATESS_ENABLE_LAN_LOGS:'1',LUMATESS_ENABLE_ORIGIN_SETTINGS:'1',LUMATESS_ENABLE_ORIGIN_PLAYBACK:'1'};
  const old=Object.fromEntries(Object.keys(flags).map(k=>[k,process.env[k]])); Object.assign(process.env,flags);
  t.after(()=>{for(const [k,v] of Object.entries(old)) if(v===undefined) delete process.env[k]; else process.env[k]=v;});
  const dataDir=await mkdtemp(join(process.env.TMPDIR||tmpdir(),'hosted-log-test-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const reply=Buffer.from('700500ffffffffff0d0a','hex');
  const cube=net.createServer(socket=>socket.once('data',data=>{
    assert.deepEqual(data,Buffer.from([0x70,5,13,10])); setTimeout(()=>socket.end(reply),15);
  })); cube.listen(0,'127.0.0.1'); await once(cube,'listening'); t.after(()=>new Promise(done=>cube.close(done)));
  const server=createStudioServer({dataDir,deviceProtocol:{
    probeTittle:async ip=>({ipAddress:ip,source:'device-info'}),
    readCurrentMode:ip=>readCurrentMode(ip,1500,()=>net.createConnection(cube.address().port,'127.0.0.1'))
  }}); server.listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>new Promise(done=>server.close(done)));
  return (path,{method='GET',origin=method==='GET'?null:primary,host='primary.test',mode,body,headers={}}={})=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path,method,agent:false,headers:{Host:host,...(origin?{Origin:origin}:{}),...(mode?{'X-Lumatess-Log':mode}:{}),...(method==='POST'?{'Content-Type':'application/json'}:{}),...headers}},async res=>{
      try{const parts=[];for await(const chunk of res)parts.push(chunk);const text=Buffer.concat(parts).toString();resolve({status:res.statusCode,headers:res.headers,body:res.headers['content-type']?.includes('application/json')?JSON.parse(text):text});}catch(e){reject(e);}
    });req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
  });
}

test('overlapping probe requests isolate real TCP events and reply consent',async t=>{
  const request=await fixture(t); const ips=['10.0.0.1','10.0.0.2','10.0.0.3'];
  const results=await Promise.all(ips.map((ip,i)=>request('/api/probe',{method:'POST',mode:['events','reply',undefined][i],body:{ip,includeCurrentMode:true}})));
  for(const [i,r] of results.entries()) {
    assert.equal(r.status,200); assert.equal(r.body.device.ipAddress,ips[i]);
    assert.equal(Object.hasOwn(r.body,'probeReplyHex'),false); // The protected log header is not scoped-probe consent.
    if(i===2){assert.equal(Object.hasOwn(r.body,'networkLog'),false);continue;}
    assert.ok(r.body.networkLog,'expected request-local networkLog');const {events,discarded}=r.body.networkLog;
    assert.deepEqual(Object.keys(r.body.networkLog).sort(),['discarded','events']);assert.equal(discarded,0);
    assert.deepEqual(events.filter(e=>e.protocol==='TCP').map(e=>[e.direction,e.peer,e.bytes]),[['send',ips[i],4],['receive',ips[i],10]]);
    assert.equal(events[0].outcome,'requested');assert.equal(events.at(-1).outcome,'HTTP result');assert.equal(events.at(-1).code,200);
    assert.ok(events.every(e=>e.operation==='Probe' && (!e.peer || e.peer===ips[i])));
    assert.ok(events.every(e=>!Object.hasOwn(e,'replyHex')));
  }
});

test('startup inventory is primary-only; there is no shared events or setup log',async t=>{
  const request=await fixture(t); const startup=()=>request('/api/logs/startup');const r=await startup();
  assert.equal(r.status,200);assert.deepEqual(Object.keys(r.body).sort(),['app','build','capacity','startup','version']);assert.equal(r.body.app,'Lumatess');assert.ok(r.body.startup.some(e=>e.operation==='Startup'));
  const script=await request('/hosted-logs.js');assert.equal(script.status,200);assert.match(script.headers['content-type'],/javascript/);
  for(const opts of [{host:'secondary.test:9443'},{host:new URL(secondary).host,origin:secondary},{origin:secondary},{host:'localhost'},{headers:{'Sec-Fetch-Site':'cross-site'}}]){
    assert.equal((await request('/api/logs/startup',opts)).status,403);assert.equal((await request('/hosted-logs.js',opts)).status,403);
  }
  for(const route of ['/api/logs','/api/logs/events','/api/setup/start']){const res=await request(route,{method:'POST',mode:'events',body:{}});assert.equal(res.status,404);assert.equal(res.body.networkLog,undefined);}
  for(const key of ['LUMATESS_ENABLE_LAN_LOGS','LUMATESS_ENABLE_ORIGIN_SETTINGS']){process.env[key]='0';assert.equal((await startup()).status,403);assert.equal((await request('/api/off',{method:'POST',mode:'reply',body:{}})).body.networkLog,undefined);process.env[key]='1';}
});

test('configured secondary serves the local viewer but not inventory or opted-in probe diagnostics',async t=>{
  const request=await fixture(t), opts={host:new URL(secondary).host,origin:secondary};
  const script=await request('/local-logs.js',opts);
  assert.equal(script.status,200); assert.match(script.headers['content-type'],/javascript/);
  assert.equal((await request('/hosted-logs.js',opts)).status,403);
  assert.equal((await request('/api/logs/startup',opts)).status,403);
  const reply=await request('/api/probe',{...opts,method:'POST',mode:'reply',body:{ip:'192.0.2.8',includeCurrentMode:true}});
  assert.equal(reply.body.networkLog,undefined);
  assert.doesNotMatch(JSON.stringify(reply.body),/replyHex|700500ffffffffff0d0a/i);
});

test('errors keep status, headers and original fields; exact matching Origin and opt-in required',async t=>{
  const request=await fixture(t); const send=(route,opts={})=>request(route,{method:'POST',body:{unrecognized:'SENSITIVE_TEST_FIELD'},...opts});
  for(const route of ['/api/scan','/api/probe','/api/light','/api/off','/api/studio/modes/start','/api/studio/device/play','/api/studio/weather/start','/api/rename']){
    const a=await send(route),b=await send(route,{mode:'events'});
    assert.ok(a.status>=400);assert.equal(b.status,a.status);assert.equal(a.body.networkLog,undefined);
    const {networkLog,...original}=b.body;assert.deepEqual(original,a.body);assert.ok(networkLog,route);
    assert.equal(networkLog.events.at(-1).code,a.status);assert.ok(!JSON.stringify(networkLog).includes('SENSITIVE_TEST_FIELD'));
    for(const h of ['content-type','cache-control','x-content-type-options','x-frame-options','allow','connection'])assert.equal(b.headers[h],a.headers[h]);
  }
  for(const opts of [{origin:null},{origin:secondary},{host:new URL(secondary).host,origin:secondary},{headers:{'Sec-Fetch-Site':'cross-site'}},{mode:'other'}]){
    assert.equal((await send('/api/off',{mode:'events',...opts})).body.networkLog,undefined);
  }
});
