import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {weatherLookupFields} from '../../../app/public/mode-log-fields.js';

const adapter=readFileSync(new URL('../studio/android.js',import.meta.url),'utf8');
function standalone(dispatchError=false){
  const calls=[],cancelled=[];
  const window={addEventListener(){},fetch:()=>assert.fail('unexpected fetch'),AndroidStudio:{
    request(id,op,body){if(dispatchError)throw Error('private exception');calls.push({id,op,body:JSON.parse(body)});},cancelWeather(id){cancelled.push(id);}
  }};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),
    URL,Response,localStorage:{getItem:()=> '1'}});
  return {calls,cancelled,reply:window.androidReply,fetch:window.fetch};
}
const current='api/studio/weather/current?id=1', start='api/studio/weather/start';
const command={ip:'192.0.2.1',selection:'private-proof',cityId:2,brightness:99,unit:'C'};
const preview={id:1,city:'Local city',ms:17,status:200,reason:'ok'};
const refresh={id:2,city:'Other city',ms:18,status:0,reason:'dns'};
const observation={city_id:1,city_name:'untrusted provider label'};
const failure={ok:false,code:'weather_unavailable',status:502,weatherAckVerified:false};

test('standalone: concurrent preview and failed pre-Apply refresh keep separate log metadata out of control JSON',async()=>{
  const {calls,reply,fetch}=standalone();
  const first=fetch(current), second=fetch(start,{method:'POST',body:JSON.stringify(command)});
  assert.deepEqual(calls,[{id:1,op:'studio/weather/current',body:{id:1}},{id:2,op:'studio/weather/start',body:command}]);
  reply(2,failure,{...refresh,detail:'private exception'});
  reply(1,observation,preview);
  for(const [response,metadata,body,status] of [[await first,preview,observation,200],[await second,refresh,failure,409]]){
    assert.deepEqual(JSON.parse(JSON.stringify(response.logWeather??null)),metadata);
    const fields=weatherLookupFields(response).join(' | ');
    assert.ok(fields.includes(`${metadata.city} (${metadata.id})`));
    assert.ok(fields.includes('app.tittlelight.com') && fields.includes('TLS unverified'));
    assert.ok(fields.includes(`${metadata.ms} ms`));
    assert.match(fields,metadata===preview?/HTTP 200.*Success/:/DNS lookup failed/);
    assert.doesNotMatch(fields,/private|untrusted/);
    assert.equal(response.status,status);
    assert.deepEqual(await response.json(),body);
  }
});

test('failed preview and successful refresh retain provider status even if the command ACK fails',async()=>{
  const {reply,fetch}=standalone();
  const first=fetch(current);
  reply(1,failure,{...preview,status:503,reason:'http'});
  assert.equal((await first).logWeather?.status,503);
  for(const [id,ok] of [[2,true],[3,false]]){
    const sent=fetch(start,{method:'POST',body:JSON.stringify(command)});
    const result={ok,weatherAckVerified:ok,...(!ok?{code:'weather_ack_unverified'}:{})};
    reply(id,result,{...refresh,status:200,reason:'ok'});
    const response=await sent;
    assert.equal(response.logWeather?.reason,'ok');
    assert.equal(response.ok,ok);
    assert.deepEqual(await response.json(),result);
  }
});

test('wrong IDs, malformed diagnostics and non-observation routes cannot publish Weather evidence',async()=>{
  const {calls,reply,fetch}=standalone();
  for(const change of [{id:2},{ms:3600001},{ms:-1},{ms:'1'},{status:600},{status:1},{status:0},{reason:'untrusted'},
      {city:'bad\nrow'},{city:'bad|label'},{city:'x'.repeat(161)}]){
    const p=fetch(current);
    reply(calls.at(-1).id,observation,{...preview,...change});
    const response=await p;
    assert.equal(response.logWeather,undefined);
    assert.deepEqual(await response.json(),observation);
  }
  const cities=fetch('api/studio/weather/cities?q=city');
  reply(calls.at(-1).id,{rows:[]},preview);
  assert.equal((await cities).logWeather,undefined);
});

test('bridge dispatch errors cannot leak a raw exception or claim that the provider responded',async()=>{
  const response=await standalone(true).fetch(current);
  assert.equal(response.status,409);
  assert.equal(response.logWeather,undefined);
  assert.doesNotMatch(await response.text(),/private/);
});

test('cancellation targets the exact start and cannot be replaced with a late success',async()=>{
  const {calls,cancelled,reply,fetch}=standalone(), controller=new AbortController();
  const request=fetch(start,{method:'POST',body:JSON.stringify(command),signal:controller.signal});
  controller.abort();
  assert.deepEqual(cancelled,[calls[0].id]);
  reply(calls[0].id,{ok:true,weatherAckVerified:true},{...refresh,status:200,reason:'ok'});
  const response=await request;
  assert.equal(response.status,409);
  assert.equal(response.logWeather?.reason,'cancelled');
  assert.equal(response.logWeather?.id,command.cityId);
  assert.equal((await response.json()).ok,false);
  assert.equal(calls.length,1);
});
