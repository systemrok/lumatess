import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createStudioServer} from '../app/src/server.js';
import * as network from '../app/src/network-log.js';


const origin='http://cube.test:5177', host=new URL(origin).host;
const ip='10.0.0.1', opt={'X-Lumatess-Receive-Bytes':'1'};
const ack=()=>({ok:true,responseHex:'00 00 10 00 0d 0a'});
async function fixture(t,protocol,options={}) {
  // All device callbacks are injected; only HTTP uses a loopback socket.
  const server=createStudioServer({...options,deviceProtocol:protocol});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const port=server.address().port;
  function request(path='/api/off',headers=opt,body={ip},method='POST') {
    const fields={Host:host,Origin:origin,'Content-Type':'application/json',...headers};
    for(const k of Object.keys(fields))if(fields[k]===undefined)delete fields[k];
    return new Promise((resolve,reject)=>{
      const req=http.request({hostname:'127.0.0.1',port,agent:false,path,method,
        headers:Object.entries(fields).flatMap(([k,v])=>[v].flat().flatMap(value=>[k,value]))},async res=>{
        try{const parts=[];for await(const p of res)parts.push(p);
          resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(Buffer.concat(parts))});
        }catch(e){reject(e);}
      });req.on('error',reject);req.end(method==='POST'?JSON.stringify(body):undefined);
    });
  }
  return {request,port,server};
}
function env(t,flags={}) {
  for(const [key,value] of Object.entries({LUMATESS_PUBLIC_ORIGIN:origin,LUMATESS_EXTRA_APP_ORIGIN:'https://secondary.test',
    LUMATESS_ENABLE_ORIGIN_PLAYBACK:'1',LUMATESS_ENABLE_ORIGIN_SETTINGS:'0',LUMATESS_ENABLE_LAN_LOGS:'0',...flags})) {
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
}

test('Web requests cannot enable raw replies or change the receipt',async t=>{
  env(t);const {request}=await fixture(t,{sendLightCommand:async()=>{
    const receive=network.captureReceivedBytes('TCP');
    receive(Buffer.from([0,0]));receive(Buffer.from([16,0,13,10]));return ack();
  }});
  const plain=await request('/api/off',{});assert.equal(plain.status,200);
  const result=await request();assert.equal(result.status,plain.status);
  const {receivedReplies,...receipt}=result.body;assert.deepEqual(receipt,plain.body);
  assert.equal(receivedReplies,undefined);
});

test('one byte and record budget covers both protocols, even on device errors',async t=>{
  env(t);let simulate;
  const {request}=await fixture(t,{sendLightCommand:async()=>{simulate();return {ok:false};}});
  for(const kind of ['bytes','records']){
    simulate=()=>{
      const tcp=network.captureReceivedBytes('TCP'),udp=network.captureReceivedBytes('UDP');
      tcp(Buffer.from([0xcc]));
      if(kind==='bytes')udp(Buffer.alloc(65538,0xaf));
      else for(let i=0;i<515;i++)udp(Buffer.from([i&255,0xaa]));
      tcp(Buffer.from([0xf1,0xf2,0xf3]));
    };
    const plain=await request('/api/off',{}), {status,body}=await request();
    assert.equal(status,502);const {receivedReplies,...error}=body;
    assert.deepEqual(error,plain.body);
    assert.equal(Object.hasOwn(body,'receivedReplies'),false);
  }
});

test('only eight authorized Web POSTs can opt in; handlers retain their own errors',async t=>{
  env(t);const {request}=await fixture(t,{sendLightCommand:async()=>ack()});
  const routes=['/api/scan','/api/probe','/api/light','/api/off','/api/studio/modes/start','/api/studio/device/play','/api/studio/weather/start','/api/rename'];
  for(const path of routes){
    // Extra fields fail in the ordinary handler without enumerating adapters or contacting devices.
    const input={unexpected:true}, plain=await request(path,{},input), result=await request(path,opt,input);
    assert.ok(result.status>=400,path);assert.equal(result.status,plain.status,path);
    const {receivedReplies,...original}=result.body;assert.deepEqual(original,plain.body,path);
    assert.equal(receivedReplies,undefined,path);
    for(const key of ['content-type','cache-control','connection','x-frame-options'])assert.equal(result.headers[key],plain.headers[key]);
  }
  for(const [path,method,status] of [['/api/setup/start','POST',404],['/api/studio/settings','POST',403],
    ['/api/off?other','POST',403],['/api/off','GET',405],['/api/unknown','POST',404]]){
    const result=await request(path,opt,{unexpected:true},method);
    assert.equal(result.status,status,path);assert.equal(Object.hasOwn(result.body,'receivedReplies'),false,path);
  }
  process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK='0';
  for(const path of routes.slice(-4)){
    const r=await request(path,opt,{});assert.equal(r.status,403,path);assert.equal(Object.hasOwn(r.body,'receivedReplies'),false,path);
  }
});

function latch(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
test('disconnected client revokes captured sinks before an unfinished operation returns',async t=>{
  env(t);const entered=latch(),release=latch(),closed=latch();let receive;
  const {port,server}=await fixture(t,{sendLightCommand:async()=>{
    receive=network.captureReceivedBytes('TCP');entered.resolve();await release.promise;return ack();
  }});
  server.once('request',(_req,res)=>res.once('close',closed.resolve));
  const req=http.request({hostname:'127.0.0.1',port,path:'/api/off',agent:false,method:'POST',
    headers:{Host:host,Origin:origin,'Content-Type':'application/json',...opt}});
  req.on('error',()=>{});req.end(JSON.stringify({ip}));await entered.promise;
  req.destroy();await closed.promise;
  try{
    const late=Buffer.from('late');late.toString=()=>assert.fail('encoded data after HTTP disconnect');receive(late);
  }finally{release.resolve();}
});

test('ambiguous, absent, or mismatched authority and non-exact opt-in never encode bytes',async t=>{
  env(t);let encodes=0,calls=0;
  const {request,port}=await fixture(t,{sendLightCommand:async()=>{
    calls++;const data=Buffer.from([0xab]),encode=data.toString.bind(data);
    data.toString=(...args)=>{encodes++;return encode(...args);};network.captureReceivedBytes('TCP')(data);return ack();
  }});
  const local=`127.0.0.1:${port}`, loop={Host:local,Origin:`http://${local}`};
  for(const [headers,status] of [ [{},200], [{'X-Lumatess-Receive-Bytes':'01'},200],
    [{'X-Lumatess-Receive-Bytes':['1','1']},200],[{'X-Lumatess-Log':'reply','X-Lumatess-Probe-Reply':'1'},200],
    [{...opt,Origin:undefined},200],[{...opt,Origin:'https://secondary.test'},403],
    [{...opt,Host:'secondary.test',Origin:'https://secondary.test'},403],
    [{...opt,'Sec-Fetch-Site':'cross-site'},403],[{...opt,Host:[host,host]},403],
    [{...opt,Host:'localhost:65534',Origin:'http://localhost:65534'},200],
    [{...opt,...loop,'X-Forwarded-Host':host},200] ]){
    const before=calls,r=await request('/api/off',headers);
    assert.equal(r.status,status,JSON.stringify(headers));assert.equal(calls-before,status===200?1:0);
    assert.equal(Object.hasOwn(r.body,'receivedReplies'),false);assert.equal(encodes,0);
  }
  const r=await request('/api/off',{...opt,...loop});assert.equal(r.status,200);
  assert.equal(r.body.receivedReplies,undefined);
  assert.equal(encodes,0);
});

test('Web transport summaries are bounded, typed, and independent of reply consent',async t=>{
  env(t);const trace={'X-Lumatess-Transport':'1'};
  const {request}=await fixture(t,{sendLightCommand:async()=>{
    const record=network.traffic('command','TCP');
    for(let n=0;n<40;n++)record('send',ip,9999,n);
    record('timeout',ip,9999);
    network.traffic('Smart credentials','UDP')('send',ip,9999,777);
    network.traffic('setup finish','TCP')('send',ip,9999,888);
    network.captureReceivedBytes('TCP')(Buffer.from('private'));
    return ack();
  }});
  const result=await request('/api/off',trace);assert.equal(result.status,200);
  assert.equal(result.body.receivedReplies,undefined);assert.equal(result.body.networkLog,undefined);
  const traceHeader=result.headers['x-lumatess-transport'];assert.ok(traceHeader?.length<=4096);
  const {events,omitted}=JSON.parse(traceHeader);assert.equal(omitted,9);assert.equal(events.length,32);
  assert.deepEqual(events.at(-1).slice(1),['timeout','command','TCP',ip,9999,null]);
  assert.ok(events.every(r=>r[2]==='command' && r.length===7));
  for(const denied of [{Origin:undefined},{Host:[host,host]},{Origin:'https://other.invalid'},
    {'Sec-Fetch-Site':'cross-site'},{'X-Lumatess-Transport':['1','1']}]){
    const r=await request('/api/off',{...trace,...denied});assert.equal(r.headers['x-lumatess-transport'],undefined);
  }
});

test('native session gate stays authoritative even for an authenticated localhost client',async t=>{
  env(t);let calls=0;
  const protocol={sendLightCommand:async()=>{calls++;network.captureReceivedBytes('TCP')(Buffer.from([1]));return ack();}};
  for(const options of [{desktopModes:true},{}]){
    const {request,port}=await fixture(t,protocol,{...options,authorizeClient:req=>req.headers['x-native']==='yes'});
    const local=`localhost:${port}`, h={...opt,Host:local,Origin:'http://'+local};
    const before=calls, denied=await request('/api/off',h);assert.equal(denied.status,403);assert.equal(calls,before);
    assert.equal(denied.body.receivedReplies,undefined);
    const allowed=await request('/api/off',{...h,'X-Native':'yes'});assert.equal(allowed.status,200);
    assert.equal(calls,before+1);assert.equal(allowed.body.receivedReplies,undefined);
  }
});

test('interleaved same-IP clients keep the sink chosen at socket registration',async t=>{
  env(t);let callback;
  const {request}=await fixture(t,{sendLightCommand:async()=>{await callback();return ack();}});
  for(const [a,b] of [[true,true],[false,true],[true,false]]){
    const entered=latch(),release=latch();let firstSink,secondSink;
    callback=async()=>{firstSink=network.captureReceivedBytes('TCP');entered.resolve();await release.promise;};
    const pending=request('/api/off',a?opt:{});await entered.promise;
    callback=async()=>{
      secondSink=network.captureReceivedBytes('TCP');
      firstSink(Buffer.from([0xab]));secondSink(Buffer.from([0xcd]));
    };
    let second;
    try{second=await request('/api/off',b?opt:{});}finally{release.resolve();}
    const first=await pending;
    for(const [r,on,hex] of [[first,a,'ab'],[second,b,'cd']]){
      assert.equal(r.status,200);assert.equal(r.body.receivedReplies,undefined);
    }
    const late=Buffer.from([0x77]);late.toString=()=>assert.fail('closed sink encoded bytes');
    firstSink(late);secondSink(late);
  }
});

test('malformed secondary configuration cannot turn a permissive localhost route into byte authority',async t=>{
  const malformed='http://localhost:99999';env(t,{LUMATESS_EXTRA_APP_ORIGIN:malformed});
  const {request}=await fixture(t,{sendLightCommand:async()=>{network.captureReceivedBytes('TCP')(Buffer.from([0xee]));return ack();}});
  const r=await request('/api/off',{...opt,Host:'localhost:99999',Origin:malformed});
  assert.equal(r.status,200);assert.equal(Object.hasOwn(r.body,'receivedReplies'),false);
});

test('probe frame, protected log, and raw receive consent stay independent',async t=>{
  env(t,{LUMATESS_ENABLE_LAN_LOGS:'1',LUMATESS_ENABLE_ORIGIN_SETTINGS:'1'});
  const frame=Buffer.from('70051000010203ffffffffff0d0a','hex');
  const {request}=await fixture(t,{probeTittle:async address=>({ipAddress:address,source:'device-info'}),
    readCurrentMode:async address=>{
      network.captureReceivedBytes('TCP')(frame);network.validatedProbeReplySink(address)?.('Lamp',frame);return 'Lamp';
    }});
  for(const [raw,probe,events] of [[false,true,true],[true,false,false],[true,true,true]]){
    const r=await request('/api/probe',{...(raw?opt:{}),...(probe?{'X-Lumatess-Probe-Reply':'1'}:{}),
      ...(events?{'X-Lumatess-Log':'events'}:{})},{ip,includeCurrentMode:true});
    assert.equal(r.status,200);assert.equal(r.body.device.currentMode,'Lamp');
    assert.equal(r.body.probeReplyHex,undefined);
    assert.equal(r.body.receivedReplies,undefined);
    assert.equal(Object.hasOwn(r.body,'networkLog'),events);
    assert.ok(!JSON.stringify(r.body.networkLog??{}).includes(frame.toString('hex')));
  }
});

test('requests rejected before device I/O keep the actual status and only RCs receive an empty envelope',async t=>{
  env(t);let calls=0;const {request}=await fixture(t,{sendLightCommand:async()=>{calls++;return ack();}});
  for(const [path,body,headers,status] of [
    ['/api/off',{extra:'a'.repeat(17*1024)},{},413],['/api/light',{}, {'Content-Type':'text/plain'},415],
    ['/api/studio/device/play',{extra:'b'.repeat(97*1024)},{},413],['/api/studio/modes/start',{extra:'c'.repeat(2048)},{},413]
  ]){
    const plain=await request(path,headers,body), result=await request(path,{...headers,...opt},body);
    assert.equal(result.status,status,path);assert.equal(result.status,plain.status);
    const {receivedReplies,...original}=result.body;assert.deepEqual(original,plain.body);
    assert.equal(receivedReplies,undefined,path);
  }
  assert.equal(calls,0);
});
