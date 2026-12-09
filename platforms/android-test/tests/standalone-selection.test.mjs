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
