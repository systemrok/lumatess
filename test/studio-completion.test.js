import test from 'node:test';
import assert from 'node:assert/strict';
import * as devices from '../app/public/studio-device.js';
import * as studio from '../app/public/studio.js';
import * as policy from '../app/public/studio-completion.js';

test('only the main native desktop and offline Android documents qualify', () => {
  assert.equal(typeof studio.completionHost,'function');
  const desktop={edition:'windows', origin:'http://127.0.0.1:45177', path:'/', main:true, preload:true};
  const android={edition:'android',origin:'https://offline.lumatess.invalid',path:'/studio.html',main:true,standalone:true,bridge:true};
  assert.equal(studio.completionHost(desktop),'desktop');
  assert.equal(studio.completionHost({...desktop,edition:'macos'}),'desktop');
  assert.equal(studio.completionHost(android),'android');
  for(const changes of [{main:false},{edition:'web'},{edition:'ios'},{origin:'https://host.invalid'},
    {origin:'https://lan-1.lumatess.invalid'},{path:'/other'},{pinned:true}]) {
    for(const host of [desktop,android]) assert.equal(studio.completionHost({...host,...changes}),null);
  }
  assert.equal(studio.completionHost({...desktop,preload:false}),null);
  assert.equal(studio.completionHost({...android,standalone:false}),null);
  assert.equal(studio.completionHost({...android,bridge:false}),null);
});

// Pure policy only: no Studio mount, wizard, native handler, storage or transport.
const device = Object.freeze({name:'Den', ipAddress:'192.168.2.11', macAddress:'02:00:00:00:00:ab',
  firmwareVersionLabel:'2.10', port:9999, source:'device-info'});

test('the handoff is a frozen six-field identity, not a discovery row or arbitrary payload', () => {
  assert.equal(typeof devices.completionDevice, 'function');
  const value = {...device, macAddress:device.macAddress.toUpperCase()};
  const result = devices.completionDevice(value);
  value.name = 'Other';
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(result, device);
  assert.deepEqual(devices.completionDevice(device),device);
  assert.equal(devices.completionDevice({...device,name:'光',firmwareVersionLabel:'2.5'}).name,'光');
  for (const changes of [{ipAddress:'192.168.1.1'}, {ipAddress:'127.0.0.1'}, {ipAddress:'10.0.2.256'},
    {ipAddress:'172.32.0.1'}, {ipAddress:'10.1.01.1'}, {ipAddress:['10.0.0.1']}, {port:'9999'},
    {macAddress:'00:00:00:00:00:00'}, {macAddress:'02:00:00:00:00:00'}, {macAddress:'01:00:00:00:00:aa'},
    {macAddress:''}, {name:' '}, {name:'\n'}, {name:'光'.repeat(7)}, {source:'device-status'},
    {firmwareVersionLabel:'2.1'}, {firmwareVersionLabel:2.5}, {other:'x'}, {[Symbol()]:false}]) {
    assert.equal(devices.completionDevice({...device,...changes}), null);
  }
  let reads=0;
  const hidden=Object.defineProperty({...device},'other',{value:1});
  for(const bad of [null, [], hidden, Object.create(device), {...device,get name(){reads++;return 'Den';}},
    new Proxy(device,{ownKeys(){throw Error();}})]) assert.equal(devices.completionDevice(bad), null);
  assert.equal(reads,0);
});

const changed = [{name:'Other'}, {firmwareVersionLabel:'2.5'}, {ipAddress:'192.168.2.12'},
  {macAddress:'02:00:00:00:00:cd'}, {macAddress:''}, {port:9998}];

test('an inventory body with an ambiguous success envelope cannot advance selection', () => {
  const rows = {tittles:[device]};
  assert.deepEqual(policy.savedSnapshot({ok:true,...rows},'desktop'),[device]);
  assert.deepEqual(policy.savedSnapshot(rows,'android'),[device]);
  assert.equal(policy.savedSnapshot(rows,'desktop'),null);
  for(const changes of [{ok:'true'},{ok:false},{ok:true,error:'failed'},{ok:true,tittles:{}},{ok:true,code:'failed'}]) {
    for(const host of ['desktop','android']) assert.equal(policy.savedSnapshot({...rows,...changes},host),null);
  }
});

test('inventory distinguishes missing, partially saved, exact and conflicting identities before merging', () => {
  assert.equal(typeof policy.inventoryState,'function');
  const other={...device,ipAddress:'192.168.2.12',macAddress:'02:00:00:00:00:cd'};
  assert.equal(policy.inventoryState(device,[other]),'absent');
  assert.equal(policy.inventoryState(device,[{...device,firmwareVersionLabel:'unknown'}]),'partial');
  assert.equal(policy.inventoryState(device,[device,other]),'saved');
  for(const rows of [null,[null],[device,device],...changed.map(c=>[{...device,...c}]),
    [device,{...device,ipAddress:other.ipAddress}],[device,{...device,macAddress:other.macAddress}]])
    assert.equal(policy.inventoryState(device,rows),'conflict');
});

test('Both native hosts may fill one missing MAC from the proven handoff, never accept it as saved', () => {
  for(const host of ['android','desktop']) {
    const spare={name:'Spare',ipAddress:'10.1.2.3'};
    const exact=policy.inventoryRecord(device);
    const blank={...exact,macAddress:''};
    const absent={...blank};delete absent.macAddress;
    for(const row of [blank,absent,{...blank,firmwareVersion:''}]) {
      const rows=Object.freeze([spare,Object.freeze(row)]);
      assert.equal(policy.inventoryState(device,rows,host),'partial');
      assert.equal(policy.inventoryState(device,rows),'conflict');
      assert.equal(policy.cacheUpdate(device,rows),null);
      const updated=policy.cacheUpdate(device,rows,host);
      assert.deepEqual(updated,[spare,exact]);
      assert.equal(policy.inventoryState(device,updated),'saved');
      assert.equal(policy.inventoryState(device,rows,host),'partial');
    }
    const full=[...Array.from({length:511},(_,i)=>({ipAddress:`10.0.${i>>8}.${i&255}`})),blank];
    assert.equal(policy.cacheUpdate(device,full,host).length,512);
    for(const patch of [{macAddress:'02:00:00:00:00:cd'},{macAddress:null},{macAddress:123},
      {macAddress:' '},{macAddress:'invalid'},{macAddress:'02:00:00:00:00:00'},
      {name:'Other'},{name:''},{name:`Tittle @ ${device.ipAddress}`},{firmwareVersionLabel:'unknown'},
      {firmwareVersionLabel:'2.5'},{port:1234},{ambiguous:true},{customName:true}]) {
      assert.equal(policy.cacheUpdate(device,[{...blank,...patch}],host),null,JSON.stringify(patch));
    }
    for(const rows of [[blank,blank],[blank,exact],[exact,blank],[blank,{...exact,ipAddress:spare.ipAddress}]])
      assert.equal(policy.cacheUpdate(device,rows,host),null);
    for(const patch of [{source:'device-status'},{port:8888},{macAddress:''},{macAddress:'02:00:00:00:00:00'}])
      assert.equal(policy.cacheUpdate({...device,...patch},[blank],host),null);
  }
});

test('a cache update touches one row, never imports probe fields and cannot evict another device', () => {
  const other = {name:'Spare',ipAddress:'10.0.0.7'};
  const row = {name:device.name,ipAddress:device.ipAddress,macAddress:device.macAddress,firmwareVersionLabel:'2.10'};
  const partial = {...row,firmwareVersionLabel:'unknown',modeSelection:'expired'};
  const cache = Object.freeze([partial,other]);
  assert.deepEqual(policy.cacheUpdate(device,cache),[row,other]);
  assert.deepEqual(policy.cacheUpdate(device,[other]),[other,row]);
  assert.equal(policy.cacheUpdate(device,Array(512).fill(other)),null);
  assert.equal(policy.cacheUpdate(device,[partial,row]),null);
});

test('an explicit ambiguity vetoes otherwise matching records, selection and Lamp receipts', () => {
  const status = {...device, source:'device-status', modeSelection:'fresh'};
  assert.equal(policy.inventoryState(device,[{...device,ambiguous:true}]),'conflict');
  for (const host of ['android','desktop']) {
    const result = {ok:true, setupVerified:true, device:status, controlSelection:'active'};
    assert.equal(policy.savedSnapshot({ok:true, tittles:[device], ambiguous:true},host),null);
    assert.equal(policy.freshSelection(device,{...result,ambiguous:true},host),null);
    assert.equal(policy.freshSelection(device,{...result,device:{...status,ambiguous:true}},host),null);
  }
  const ack = {ok:true,responseHex:'00 00 10 00 0d 0a',lightOutcome:'acknowledged'};
  assert.equal(policy.lightResult(true,{...ack,ambiguous:true}),'lamp-unconfirmed');
});

test('only a fresh native proof of the exact peer supplies control authority', () => {
  const status = {...device, source:'device-status', modeSelection:'fresh', ignored:{}};
  const result = {ok:true, setupVerified:true, device:status};
  const target = {...device, source:'device-status', ip:device.ipAddress, modeSelection:'fresh', verifiedMac:device.macAddress};
  assert.deepEqual(policy.freshSelection(device,result,'desktop'),target);
  assert.deepEqual(policy.freshSelection(device,{setupVerified:true, device:status, controlSelection:'active'},'android'),target);
  for (const data of [{ok:false}, {ok:undefined}, {setupVerified:undefined}, {error:'failed'},
    ...[...changed,{modeSelection:null},{source:'manual-probe'},{firmwareVersionLow:5}].map(c=>({device:{...status,...c}}))])
    assert.equal(policy.freshSelection(device,{...result,...data},'desktop'),null);
  assert.equal(policy.freshSelection(device,result,'android'),null);
});

test('soft green is fixed; only a matching acknowledgement can arm Lamp', () => {
  assert.deepEqual(policy.green,{red:0,green:255,blue:0,intensity:32});
  assert.ok(Object.isFrozen(policy.green));
  const ack={ok:true,responseHex:'00 00 10 00 0d 0a',lightOutcome:'acknowledged'};
  const short={...ack,responseHex:'00 00 0d 0a'};
  assert.equal(policy.lightResult(true,ack),'ok');
  assert.equal(policy.lightResult(true,{...short,lightAckVerified:true}),'ok');
  for(const data of [null,{},short,{...ack,error:'failed'},{...ack,code:'failure'},
    {...ack,lightOutcome:'sent-unverified'},{...ack,responseHex:ack.responseHex+' 00'}])
    assert.equal(policy.lightResult(true,data),'lamp-unconfirmed');
  assert.equal(policy.lightResult(false,ack),'lamp-unconfirmed');
  assert.equal(policy.lightResult(false,{ok:false,lightOutcome:'not-sent'}),'lamp-not-sent');
  assert.equal(policy.lightResult(false,{ok:false,lightOutcome:'unknown'}),'lamp-unconfirmed');
});

test('completion logs the first invalidation only; hiding or changing commands cannot rearm it',()=>{
  for(const [reason,change] of [
    ['handoff-hidden',p=>p.revoke('handoff-hidden')],
    ['handoff-selection',p=>p.claim(3,true,5,'first')],
    ['handoff-command',p=>p.claim(2,true,5,'second')],
    ['handoff-view',p=>p.claim(2,false,5,'first')],
    ['handoff-expired',p=>{p.claim(2,true,5,'first');p.live(2,true,20005);}],
    ['handoff-used',p=>{p.claim(2,true,5,'first');p.claim(2,true,6,'first');}]
  ]){
    const notes=[],p=devices.completionPermit(2,'first',key=>notes.push(key));
    change(p);
    assert.equal(p.claim(2,true,7,'first'),false);
    assert.deepEqual(notes,[reason]);
  }
  const p=devices.completionPermit(2,'first',()=>{throw Error('log unavailable');});
  assert.equal(p.claim(2,true,5,'other'),false);
});

test('a command issued after Connect invalidates the original claim even on the same selection', () => {
  const first=devices.completionPermit(2,'first');
  assert.equal(first.claim(2,true,5,'newer'),false);
  assert.equal(first.signal.aborted,true);
  assert.equal(first.claim(2,true,6,'first'),false);
  assert.equal(devices.completionPermit(2,'first').claim(2,true,5,'first'),true);
});

test('a capability is single-use, epoch-bound and permanently revoked on a failed check', () => {
  const permit=()=>devices.completionPermit(2);
  const once=permit();
  assert.equal(once.claim(2,true,5),true);
  assert.equal(once.live(2,true,6),true);
  assert.equal(once.claim(2,true,7),false);
  assert.equal(once.signal.aborted,true);
  for(const invalid of [[3,true,6],[2,false,6],[2,true,NaN],[2,true,4],[2,true,20005]]) {
    const check=permit();
    assert.equal(check.claim(2,true,5),true);
    assert.equal(check.live(...invalid),false);
    assert.equal(check.live(2,true,7),false);
  }
  const invalid=permit();
  assert.equal(invalid.claim(2,false,5),false);
  assert.equal(invalid.claim(2,true,6),false);
  const old=permit();old.revoke();
  assert.equal(old.claim(2,true,5),false);
});
