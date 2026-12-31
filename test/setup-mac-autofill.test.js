import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {createStudioServer} from '../app/src/server.js';

const action='mac-wifi-autofill';
const session={'x-lumatess-session':'native-fixture'};
async function fixture(t,setupOptions={},overrides={}) {
  const s=createStudioServer({desktopModes:true,desktopPlatform:'darwin',
    authorizeClient:req=>req.headers['x-lumatess-session']===session['x-lumatess-session'],
    setupOptions:{host:'mac',smartNetworks:async()=>[],checkAP:async()=>({ready:false}),...setupOptions},...overrides});
  await new Promise(r=>s.listen(0,'127.0.0.1',r));
  t.after(()=>{s.closeAllConnections();return new Promise(r=>s.close(r));});
  const base=`http://127.0.0.1:${s.address().port}`;
  const send=(path,{method='GET',headers=session,body}={})=>new Promise((resolve,reject)=>{
    const q=request(base+'/api/setup/'+path,{method,headers},res=>{
      let text='';res.setEncoding('utf8').on('data',s=>text+=s).on('end',()=>resolve([res.statusCode,text?JSON.parse(text):null]));
    });q.on('error',reject);q.end(body);
  });
  const headers={...session,origin:base,'content-type':'application/json'};
  const post=(options={})=>send(action,{method:'POST',headers,body:'{}',...options});
  return {send,post,headers,base};
}

test('only a dedicated Mac POST requests authorization; capabilities, AP and inventory are passive',async t=>{
  let calls=0;
  const {send,post}=await fixture(t,{macWifiAutofill:async()=>{calls++;return 'allowed';}});
  assert.deepEqual(await send('capabilities'),[200,{enabled:true,host:'mac',methods:['ap','smart'],macWifiAutofill:true,networkLog:true}]);
  const [status,data]=await send('smart-networks');assert.equal(status,200);assert.deepEqual(data.networks,[]);assert.ok(Number.isSafeInteger(data.pickerLog));
  assert.deepEqual(await send('ap-check'),[200,{ready:false}]);
  assert.equal(calls,0);
  assert.deepEqual(await post(),[200,{state:'allowed'}]);assert.equal(calls,1);
});

test('automatic requests return before the decision and never repeat the native prompt',async t=>{
  const mac=await import('../app/src/setup-mac.js');
  let state='allowed', requests=0, reads=0, waits=0;
  const binding={authorization(){reads++;return state;},requestAuthorization(){requests++;return 'undecided';}};
  const auto=mac.createMacWifiAutofill({binding,wait:async()=>{waits++;}});
  const {send,post}=await fixture(t,{macWifiAutofill:auto});
  await send('capabilities');await send('smart-networks');await send('ap-check');assert.equal(reads,0);
  for(state of ['allowed','disabled','denied','restricted','other'])
    assert.deepEqual(await post(),[200,{state:state==='other'?'unavailable':state}]);
  assert.equal(requests,0);
  state='undecided';
  assert.deepEqual(await Promise.all([post(),post()]),Array(2).fill([200,{state:'undecided'}]));
  assert.equal(waits,0,'automatic HTTP request must not wait for the user');
  assert.deepEqual(await post(),[200,{state:'undecided'}]);assert.equal(requests,1);
  state='allowed';assert.deepEqual(await post(),[200,{state:'allowed'}]);
  state='denied';assert.deepEqual(await post(),[200,{state:'denied'}]);assert.equal(requests,1);
  // The separate explicit menu action can still ask when undecided.
  state='undecided';const manual=await mac.requestMacWifiAccess({binding,wait:async()=>{state='allowed';}});
  assert.equal(manual,'allowed');assert.equal(requests,2);
});

test('session, loopback origin, exact URL, POST and empty JSON are checked before the native adapter',async t=>{
  let calls=0;const {send,post,headers,base}=await fixture(t,{macWifiAutofill:()=>{calls++;return 'denied';}});
  const alias=base.replace('127.0.0.1','localhost');
  const {origin,...noOrigin}=headers;
  for(const [label,promise,expected] of [
    ['unauthenticated capability',send('capabilities',{headers:{}}),403],
    ['unauthenticated action',post({headers:{origin,'content-type':'application/json'}}),403],
    ['wrong session',post({headers:{...headers,'x-lumatess-session':'other'}}),403],
    ['missing Origin',post({headers:noOrigin}),403],
    ['unrelated Origin',post({headers:{...headers,origin:'http://elsewhere.invalid'}}),403],
    ['loopback alias',post({headers:{...headers,host:new URL(alias).host,origin:alias}}),403],
    ['different port',post({headers:{...headers,host:'127.0.0.1:1',origin:'http://127.0.0.1:1'}}),403],
    ['forwarded',post({headers:{...headers,forwarded:'for=127.0.0.1'}}),403],
    ['cross-site',post({headers:{...headers,'sec-fetch-site':'cross-site'}}),403],
    ['GET',send(action),405],['PUT',post({method:'PUT'}),405],
    ['URL query',send(action+'?extra=1',{method:'POST',headers,body:'{}'}),400],
    ['URL suffix',send(action+'/',{method:'POST',headers,body:'{}'}),404],
    ['non-JSON media',post({headers:{...headers,'content-type':'text/plain'}}),415],
    ['oversized',post({body:' '.repeat(2048)+'{}'}),413],
    ...['', 'null','[]','{}{}','false','{"ssid":"fixture"}','{"password":"fixture"}','{"__proto__":{}}'].map(body=>[body,post({body}),400]),
  ]) assert.equal((await promise)[0],expected,label);
  assert.equal((await send('capabilities',{headers:{...session,host:new URL(alias).host}}))[1].macWifiAutofill,undefined);
  assert.equal(calls,0);
});

test('non-Mac and non-native setups cannot advertise or directly invoke the adapter',async t=>{
  let calls=0;const adapter=()=>{calls++;return 'allowed';};
  for(const [options,overrides] of [
    [{macWifiAutofill:adapter},{desktopPlatform:'win32'}],
    [{macWifiAutofill:adapter},{desktopPlatform:'android'}],
    [{macWifiAutofill:adapter},{desktopModes:false}],
    [{macWifiAutofill:adapter},{desktopModes:false,authorizeClient:undefined}],
    [{macWifiAutofill:adapter,host:'other'},{}],
    [{},{}], // unpackaged Darwin launcher omits the adapter
    [{},{setupOptions:undefined}],
  ]) {
    const {send,post}=await fixture(t,options,overrides);
    assert.equal((await send('capabilities'))[1].macWifiAutofill,undefined);
    assert.equal((await post())[0],404);
  }
  assert.equal(calls,0);
});

test('authorization result never discloses native data or exception text',async t=>{
  let result;const {post}=await fixture(t,{macWifiAutofill:()=>{if(result instanceof Error)throw result;return result;}});
  for(result of ['allowed','undecided','denied','restricted','disabled','unavailable'])
    assert.deepEqual(await post(),[200,{state:result}]);
  for(result of [undefined,'unrecognized',{state:'allowed',detail:'private'},new Error('private')])
    assert.deepEqual(await post(),[200,{state:'unavailable'}]);
});
