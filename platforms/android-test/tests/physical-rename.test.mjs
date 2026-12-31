import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const adapter=readFileSync(new URL('../studio/android.js',import.meta.url),'utf8');
const ip='10.77.0.91', expectedMac='02:0d:0a:00:00:91', body={ip,expectedMac,name:'Desk A'};
const device={ipAddress:ip,macAddress:expectedMac,name:body.name,firmwareVersionLabel:'2.10'};
const verified={ok:true,verified:true,device};
const offline='https://offline.lumatess.invalid/studio.html';
function fixture(base=offline,firmwareVersionLabel='2.10'){
  const selected={...device,firmwareVersionLabel};
  const response={...verified,device:selected};
  const location=new URL(base), calls=[], values=new Map([['android.prefsImported.v1','1'],
    ['tittleSavedDevices',JSON.stringify([{...selected,name:'Old alias',customName:true}])]]);
  const window={addEventListener(){},fetch(url,opts){
    calls.push({url:new URL(url,location).href,opts});return new Response(JSON.stringify(response));
  }};
  if(base===offline)window.AndroidStudio={forget(){},request(id,op,raw){
    const data=JSON.parse(raw);calls.push({op,data});
    window.androidReply(id,op==='probe'?{controlSelection:'proof',device:{...selected,ipAddress:data.ip,macAddress:'',name:'Old'}}:response);
  }};
  if(location.hostname.startsWith('lan-'))window.LumatessLanServer={authority:()=> 'studio.home.arpa:81',
    request(id,method,route,raw,header){calls.push({method,route,raw,header});window.lumatessLanReply(id,200,response);}};
  vm.runInNewContext(adapter,{window,location,URL,Response,Headers,document:{documentElement:{dataset:{}}},
    localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}});
  const send=(url='api/rename',data=body,method='POST')=>window.fetch(url,{method,body:JSON.stringify(data)});
  const rawPost=raw=>window.fetch('api/rename',{method:'POST',body:raw});
  return {send,calls,values,rawPost,window};
}

test('physical rename uses only current standalone selection and matching inventory MAC, never caches implicitly',async()=>{
  const {send,calls,values}=fixture(), saved=values.get('tittleSavedDevices');
  assert.equal((await send()).ok,false);
  await send('api/probe',{ip});
  const reply=await send();assert.deepEqual(await reply.json(),verified);
  assert.deepEqual(calls,[{op:'probe',data:{ip}},{op:'rename',data:{...body,selection:'proof'}}]);
  assert.equal(values.get('tittleSavedDevices'),saved);
  for(const data of [{...body,ip:'10.77.0.92'},{...body,expectedMac:'02:00:00:00:00:02'},{...body,selection:'proof'},
      {...body,packet:[]},...['',' A','A ','\r','B\n','é','x'.repeat(21),true,123,null].map(name=>({...body,name}))])
    assert.equal((await send('api/rename',data)).ok,false);
  assert.equal((await send('api/rename?x')).ok,false);
  assert.equal((await send('api/rename',body,'PATCH')).ok,false);
  await assert.rejects(send('https://elsewhere.invalid/api/rename'));
  values.set('tittleSavedDevices','[]');assert.equal((await send()).ok,false);
  values.set('tittleSavedDevices',saved);await send('api/probe',{ip:'10.77.0.92'});
  assert.equal((await send()).ok,false);
  assert.deepEqual(calls.map(c=>c.op),['probe','rename','probe']);
});

test('2.5 verified receipts pass through standalone, HTTPS and pinned HTTP without relabeling',async()=>{
  for(const base of [offline,'https://studio.home.arpa:81/nested/studio.html','https://lan-fixture.lumatess.invalid/studio.html']){
    const {send,calls}=fixture(base,'2.5');
    if(base===offline)await send('api/probe',{ip});
    const result=await (await send()).json();
    assert.deepEqual(result,{...verified,device:{...device,firmwareVersionLabel:'2.5'}});
    assert.equal(calls.length,base===offline?2:1);
  }
});

test('a physical report supersedes a legacy alias; local PATCH cannot rename',async()=>{
  const {send,values}=fixture();
  const cached=values.get('tittleSavedDevices');
  const initial=await (await send('api/saved-tittles',{},'GET')).json();
  const placeholder={...device,name:`Tittle @ ${ip}`};
  assert.deepEqual(initial.tittles,[placeholder]);
  assert.equal((await send('api/saved-tittles',{ipAddress:ip,name:'alias'},'PATCH')).ok,false);
  assert.equal(values.get('tittleSavedDevices'),cached);
  const migration={migration:true,device:{...device,name:'Another alias',customName:true}};
  assert.deepEqual((await (await send('api/saved-tittles',migration)).json()).tittles,[placeholder]);
  const result=await (await send('api/saved-tittles',device)).json();
  assert.deepEqual(result.tittles,[device]);
  assert.deepEqual((await (await send('api/saved-tittles',migration)).json()).tittles,[device]);
  assert.deepEqual(JSON.parse(values.get('tittleSavedDevices')),[device]);
});

for(const base of ['https://lan-fixture.lumatess.invalid/studio.html','https://studio.home.arpa:81/nested/studio.html'])
  test(`hosted ${base} confines a single physical rename to the confirmed server and prefix`,async()=>{
    const {send,calls}=fixture(base);
    assert.deepEqual(await (await send()).json(),verified);
    if(base.includes('lan-fixture'))assert.deepEqual(calls,[{method:'POST',route:'rename',raw:JSON.stringify(body),header:''}]);
    else {
      assert.equal(calls[0].url,new URL('api/rename',base).href);
      assert.equal(calls[0].opts.redirect,'error');assert.equal(calls[0].opts.mode,'same-origin');
      assert.equal(calls[0].opts.method,'POST');assert.equal(calls[0].opts.body,JSON.stringify(body));
    }
    await assert.rejects(send('https://other.invalid/api/rename'));
    for(const url of ['api/rename?x','api/rename#x','/elsewhere/api/rename'])assert.equal((await send(url)).ok,false);
    assert.equal((await send('api/rename',{...body,selection:'proof'})).ok,false);
    assert.equal((await send('api/rename',{...body,name:'bad '})).ok,false);
    assert.equal((await send('api/rename',body,'GET')).ok,false);
    assert.equal((await send('api/saved-tittles',{ipAddress:ip,name:'alias'},'PATCH')).ok,false);
    assert.equal(calls.length,1);
  });

test('standalone refuses malformed input and does not disclose native exceptions or retry',async()=>{
  const {send,rawPost,window}=fixture();
  await send('api/probe',{ip});
  let count=0;window.AndroidStudio.request=()=>{count++;throw Error('private detail');};
  for(const [response,word] of [[await rawPost('private detail'),'not sent'],[await send(),'unconfirmed']]){
    assert.equal(response.ok,false);
    const result=await response.json();assert.equal(result.ok,false);
    assert.equal(result.error.includes('private detail'),false);assert.ok(result.error.includes(word));
  }
  assert.equal(count,1);
});
