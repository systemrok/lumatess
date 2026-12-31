import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const adapter=readFileSync(new URL('../studio/android.js',import.meta.url),'utf8');
for(const savedMac of ['', '02:00:00:00:00:91'])test(`mode selection ignores ${savedMac?'stale':'missing'} discovery MAC`,async()=>{
  const ip='10.77.0.91', requests=[];
  const rows=[{ipAddress:ip,macAddress:savedMac}];
  const window={addEventListener(){},fetch:()=>assert.fail('unexpected static fetch')};
  window.AndroidStudio={request(id,op,raw){const body=JSON.parse(raw);requests.push({op,body});window.androidReply(id,op==='probe'?{ok:true,device:{ipAddress:ip},controlSelection:'native-proof'}:{ok:true});}};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:key=>key==='tittleSavedDevices'?JSON.stringify(rows):'1'}});
  const send=(op,body)=>window.fetch('api/'+op,{method:'POST',body:JSON.stringify(body)});
  const probe={ip,timeoutMs:3000};await send('probe',probe);
  const clock={ip,selection:'current',preset:'digital',brightness:50,local:{year:2026,month:12,day:5,hour:1,minute:2,second:3}};
  const music={ip,selection:'current',preset:'glow',intensity:100,sensitivity:50};
  await send('studio/modes/start',clock);await send('studio/modes/start',music);
  assert.deepEqual(requests,[{op:'probe',body:probe},{op:'studio/modes/start',body:clock},{op:'studio/modes/start',body:music}]);
  await send('off',{ip});assert.deepEqual(requests.at(-1).body,savedMac?{ip,selection:'native-proof',expectedMac:savedMac}:{ip,selection:'native-proof'});
  const body={ip,originalSlug:'prism-tide',brightness:100};
  await send('studio/device/play',body);
  assert.deepEqual(requests.at(-1),{op:'studio/device/play',body:{...body,selection:'native-proof',...(savedMac?{expectedMac:savedMac}:{})}});
});

test('standalone saved API appends devices and updates a known identity in its original slot',async()=>{
  const values=new Map([['android.prefsImported.v1','1']]);
  const window={addEventListener(){},fetch:()=>assert.fail('unexpected static request')};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}});
  const post=async d=>(await (await window.fetch('api/saved-tittles',{method:'POST',body:JSON.stringify(d)})).json()).tittles;
  const devices=['aa','bb','cc'].map((mac,i)=>({ipAddress:'192.0.2.'+(11+i),macAddress:'02:00:00:00:00:'+mac}));
  for(const d of devices)await post(d);
  for(const d of [devices[2],devices[1]]){
    const rows=await post({...d,firmwareVersionLabel:'2.10'});
    assert.deepEqual(rows.map(x=>x.ipAddress),devices.map(x=>x.ipAddress));
    assert.equal(rows.find(x=>x.ipAddress===d.ipAddress).firmwareVersionLabel,'2.10');
    assert.deepEqual(JSON.parse(values.get('tittleSavedDevices')),rows);
  }
  const moved=await post({...devices[1],ipAddress:'192.0.2.24'});
  assert.deepEqual(moved.map(x=>x.ipAddress),[devices[0].ipAddress,'192.0.2.24',devices[2].ipAddress]);
});

test('only a current probe grants ordinary controls; scan, stale reply and forgetting grant none',async()=>{
  const ip='10.77.0.91',calls=[],pending=[],rows=new Map([['android.prefsImported.v1','1']]);
  const window={addEventListener(){},fetch(){throw Error('unexpected static request');},AndroidStudio:{forget(){},request(id,op,raw){
    calls.push(op);const reply=()=>window.androidReply(id,op==='probe'?{device:{ipAddress:ip},controlSelection:'ephemeral'}:{devices:[{ipAddress:ip,firmwareVersionLabel:'2.10'}]});
    if(op==='probe')pending.push(reply);else reply();
  }}};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,localStorage:{getItem:k=>rows.get(k),setItem:(k,v)=>rows.set(k,v)}});
  const send=(op,body,method='POST')=>window.fetch('api/'+op,{method,body:JSON.stringify(body)});
  await send('scan',{});const refused=await send('off',{ip});assert.equal(refused.ok,false);assert.equal((await refused.json()).lightOutcome,'not-sent');
  const probe=send('probe',{ip});await new Promise(setImmediate);
  await send('saved-tittles',{ipAddress:ip},'DELETE');pending.shift()();await probe;
  assert.equal((await send('off',{ip})).ok,false);
  assert.deepEqual(calls,['scan','probe']);assert.ok(![...rows.values()].some(x=>x.includes('ephemeral')));
});

test('standalone bridge forwards only the supplied probe flags and preserves nullable mode',async()=>{
  const ip='10.77.0.91', requests=[];
  const window={addEventListener(){},fetch:()=>assert.fail('unexpected static fetch')};
  window.AndroidStudio={request(id,op,raw){const body=JSON.parse(raw);requests.push({op,body});
    window.androidReply(id,{device:{ipAddress:ip,currentMode:body.includeCurrentMode===true?'Clock':null}});
  }};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:()=> '1'}});
  for(const body of [{ip},{ip,includeCurrentMode:true}]){
    const res=await window.fetch('api/probe',{method:'POST',body:JSON.stringify(body)});
    assert.equal((await res.json()).device.currentMode,body.includeCurrentMode?'Clock':null);
  }
  assert.deepEqual(requests,[{op:'probe',body:{ip}},{op:'probe',body:{ip,includeCurrentMode:true}}]);
});

test('idle diagnostics only expose fixed labels on unsent standalone mode refusals',async()=>{
  const window={addEventListener(){},fetch:()=>assert.fail('unexpected static request')};
  let reply;
  window.AndroidStudio={request(id){window.androidReply(id,reply);}};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:key=>key==='tittleSavedDevices'?'[]':'1'}});
  const send=async(reason,outcome='not-sent',op='studio/modes/start')=>{
    reply={ok:false,code:'idle_unverified',modeOutcome:outcome,idleReason:reason,error:'private detail'};
    const r=await window.fetch('api/'+op,{method:'POST',body:JSON.stringify({ip:'192.0.2.1'})});
    assert.equal(r.status,409);const data=await r.json();assert.equal(data.code,'idle_unverified');
    assert.equal('idleReason' in data,false);return r.localLogOutcome;
  };
  for(const [reason,label] of Object.entries({STATUS_TIMEOUT:'Status check timed out',STATUS_UNVERIFIED:'Status not verified',
    MISSING_PIN:'No verified identity at selection',IDENTITY_UNAVAILABLE:'Identity unavailable',IDENTITY_MISMATCH:'Identity mismatch'})){
    assert.equal(await send(reason),'idle_unverified | '+label);
  }
  for(const unsafe of [undefined,null,'private detail','__proto__','constructor',['STATUS_TIMEOUT'],{code:'STATUS_TIMEOUT'}])
    assert.equal(await send(unsafe),'idle_unverified');
  assert.equal(await send('STATUS_TIMEOUT','unknown'),'idle_unverified');
  assert.equal(await send('STATUS_TIMEOUT','not-sent','scan'),'idle_unverified');
});

test('late idle refusal cannot revoke a newer control proof for the same address',async()=>{
  const ip='192.0.2.1',off=[],window={addEventListener(){},fetch:()=>assert.fail('unexpected static request')};
  let proof=0,held;
  window.AndroidStudio={request(id,op,raw){
    if(op==='probe')window.androidReply(id,{ok:true,controlSelection:'control-'+(++proof),device:{ipAddress:ip,modeSelection:'mode-'+proof}});
    else if(op==='studio/modes/start')held=id;
    else if(op==='off'){off.push(JSON.parse(raw));window.androidReply(id,{ok:true});}
    else assert.fail(op);
  }};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:key=>key==='tittleSavedDevices'?'[]':'1'}});
  const send=(op,b)=>window.fetch('api/'+op,{method:'POST',body:JSON.stringify(b)});
  await send('probe',{ip});
  const old=send('studio/modes/start',{ip,preset:'glow',selection:'mode-1',intensity:122,sensitivity:50,reverifyOnExpiry:true});
  await send('probe',{ip});window.androidReply(held,{ok:false,code:'idle_unverified'});
  assert.equal((await old).ok,false);assert.equal((await send('off',{ip})).ok,true);
  assert.deepEqual(off,[{ip,selection:'control-2'}]);
});

test('standalone inventory waits for a busy startup read; only latest waiting probe runs',async()=>{
  const requests=[],pending=[],window={addEventListener(){},fetch(){throw Error('unexpected static request');}};
  window.AndroidStudio={request(id,op,raw){
    requests.push([op,JSON.parse(raw)]);
    if(pending.length)return window.androidReply(id,{ok:false,error:'busy'});
    pending.push(()=>window.androidReply(id,{ok:true}));
  }};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:()=> '1'}});
  const probe=ip=>window.fetch('api/probe',{method:'POST',body:JSON.stringify({ip})});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const first=probe('10.77.0.11');await tick();
  const nic=window.fetch('api/interfaces');const skipped=probe('10.77.0.12');const last=probe('10.77.0.13');
  await tick();assert.deepEqual(requests,[['probe',{ip:'10.77.0.11'}]]);
  pending.shift()();assert.equal((await first).ok,false);await tick();pending.shift()();assert.equal((await nic).ok,true);
  assert.equal((await skipped).ok,false);await tick();pending.shift()();assert.equal((await last).ok,true);
  assert.deepEqual(requests,[['probe',{ip:'10.77.0.11'}],['interfaces',{}],['probe',{ip:'10.77.0.13'}]]);
});

test('standalone New passes through an unverified selection receipt without accepting that flag as input',async()=>{
  const ip='10.77.0.91',originalSlug='spiral-comet',calls=[];
  const receipt={ok:true,kind:'scene',originalSlug,outcome:'selected-cached',uploadPackets:0,uploadBytes:0,cacheUnverified:true};
  const window={addEventListener(){},fetch:()=>assert.fail('unexpected static fetch'),AndroidStudio:{request(id,op,raw){
    calls.push([op,JSON.parse(raw)]);
    window.androidReply(id,op==='probe'?{ok:true,controlSelection:'proof',device:{ipAddress:ip}}:receipt);
  }}};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:key=>key==='tittleSavedDevices'?'[]':'1'}});
  const send=(op,b)=>window.fetch('api/'+op,{method:'POST',body:JSON.stringify(b)});
  assert.ok((await send('probe',{ip})).ok);
  const body={ip,originalSlug,brightness:193};
  const response=await send('studio/device/play',body);
  assert.ok(response.ok);assert.deepEqual(await response.json(),receipt);
  assert.equal((await send('studio/device/play',{...body,cacheUnverified:true})).ok,false);
  const brightnessKey='00000000-0000-4000-8000-000000000001';
  const adjust={...body,cacheOnly:true,brightnessKey};
  for(const invalid of [{...body,brightnessKey},{...adjust,brightnessKey:42},{ip,originalSlug,cacheOnly:true,brightnessKey},
      {ip,id:123,brightness:1,cacheOnly:true,brightnessKey}])
    assert.equal((await send('studio/device/play',invalid)).ok,false);
  const resume={...body,brightness:31,cacheOnly:true,resumeTicket:brightnessKey};
  for(const invalid of [{...resume,brightnessKey},{...resume,cacheOnly:false},{...resume,brightness:0},{...resume,resumeTicket:null}])
    assert.equal((await send('studio/device/play',invalid)).ok,false);
  assert.ok((await send('studio/device/play',adjust)).ok);
  assert.ok((await send('studio/device/play',resume)).ok);
  assert.deepEqual(calls,[['probe',{ip}],['studio/device/play',{...body,selection:'proof'}],
    ['studio/device/play',{...adjust,selection:'proof'}],['studio/device/play',{...resume,selection:'proof'}]]);
});

test('New logs only typed identity reasons, preserve phase and never return the reason as control data',async()=>{
  const ip='192.0.2.1',window={addEventListener(){},fetch:()=>assert.fail('unexpected static request')};
  let reply;
  window.AndroidStudio={request(id,op){window.androidReply(id,op==='probe'?{ok:true,controlSelection:'proof',device:{ipAddress:ip}}:reply);}};
  vm.runInNewContext(adapter,{window,document:{documentElement:{dataset:{}}},location:new URL('https://offline.lumatess.invalid/studio.html'),URL,Response,
    localStorage:{getItem:key=>key==='tittleSavedDevices'?'[]':'1'}});
  const send=(op,body)=>window.fetch('api/'+op,{method:'POST',body:JSON.stringify({ip,...body})});
  assert.equal((await send('probe',{})).ok,true);
  const play=async(originalReason,extra={},item={originalSlug:'spiral-comet'})=>{
    reply={ok:false,code:'cube_identity',status:409,factoryOutcome:'not-sent',originalReason,error:'private detail',...extra};
    const r=await send('studio/device/play',{...item,brightness:32});
    assert.equal(r.status,409);assert.equal(r.localNativeStatus,reply.status);
    const body=await r.json();assert.equal(body.code,reply.code);assert.equal('originalReason' in body,false);
    return r.localLogOutcome;
  };
  for(const [key,label] of Object.entries({MISSING_PIN:'No verified identity at selection',IDENTITY_UNAVAILABLE:'Identity unavailable',IDENTITY_MISMATCH:'Identity mismatch'}))
    assert.equal(await play(key),'Not sent | '+label);
  for(const unsafe of [undefined,null,'private detail','STATUS_TIMEOUT','__proto__','constructor',['MISSING_PIN'],{code:'MISSING_PIN'}])
    assert.equal(await play(unsafe),'Not sent');
  assert.equal(await play('IDENTITY_MISMATCH',{factoryOutcome:'sent-unverified'}),'Sent; reply unverified | Identity mismatch');
  assert.equal(await play('IDENTITY_MISMATCH',{factoryOutcome:'unknown'}),'Send status unknown | Identity mismatch');
  assert.equal(await play('MISSING_PIN',{factoryOutcome:'private detail'}),'Native operation failed');
  assert.equal(await play('MISSING_PIN',{code:'unverified_cache'}),'Not sent');
  assert.equal(await play('MISSING_PIN',{status:503}),'Not sent');
  assert.equal(await play('MISSING_PIN',{},{id:4555}),'Not sent');
});
