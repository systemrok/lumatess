import test from 'node:test';
import assert from 'node:assert/strict';
import {createDesktopModes} from '../app/src/studio-mode-trial.js';
import {fixture,ip,mac} from './fixtures/desktop-modes.mjs';
const catalog='/api/studio/modes', start=catalog+'/start',probe='/api/probe';
const music={ip,preset:'glow',intensity:44,sensitivity:53};
const clock={ip,preset:'digital',brightness:44,local:{year:2028,month:2,day:29,hour:23,minute:58,second:59}};
test('authenticated desktop offers public cached selections without a private file or implicit device I/O',async()=>{
  const f=fixture();const [s,list]=await f.request(catalog);assert.equal(s,200);
  assert.deepEqual(list,{policy:'desktop-cached',presets:'lifting motion sand-min sand analog digital rotation glow illusion block ripple soundtrack sparks color-spectrum spectrum column heartbeat seesaw box sound-terrain shockwave'.split(' ')});
  assert.deepEqual(f.wire,[]);
  assert.equal((await f.request(start,music))[0],403);
  const [,proof]=await f.request(probe,{ip});assert.ok(proof.device.modeSelection);
  assert.deepEqual(await f.request(start,{...music,selection:proof.device.modeSelection}),[200,{ok:true,preset:'glow',modeAckVerified:true}]);
  assert.deepEqual(f.wire,[[ip,9999,'6001000d0a'],[ip,9999,'41000016342c350600000000000d0a']]);
});

test('a probe proof belongs to one peer and generation, not a saved IP or caller-selected record',async()=>{
  const f=fixture(), proof=async address=>(await f.request(probe,{ip:address}))[1].device.modeSelection;
  const first=await proof(ip),other=ip.replace('31','32'),second=await proof(other);
  for(const [body,headers,code] of [
    [{...clock,ip:'127.0.0.1',selection:second},{},403],[{...music,ip:'8.8.8.8',selection:second},{},403],
    [{...music,ip:other,port:9998,selection:second},{},400],[{...music,selection:first},{},403],[{...music,selection:second},{},403],
    [{...music,ip:other,selection:second,version:6},{},400],
    [{...music,ip:other,selection:second},{'x-lumatess-session':'wrong'},403],
    [{...music,ip:other,selection:second},{origin:'https://outside.invalid'},403],
    [{...music,ip:other,selection:second},{'x-forwarded-for':'127.0.0.1'},403]]){
    assert.equal((await f.request(start,body,headers))[0],code);assert.deepEqual(f.wire,[]);
  }
  f.state.probeMajor=3;assert.equal(await proof(other),null);assert.equal((await f.request(start,{...music,ip:other,selection:second}))[0],403);
  assert.deepEqual(f.wire,[]);
});
test('both modes address each explicitly probed private cube without a MAC; a changed MAC is not a refusal',async()=>{
  const f=fixture();
  for(const host of [ip,'10.23.45.67','172.16.8.9']){
    f.state.mac=null;
    const [code,{device}]=await f.request(probe,{ip:host});assert.equal(code,200);
    assert.ok(!device.macAddress);assert.ok(device.modeSelection);
    for(const body of [clock,music]){
      f.state.mac=body===music?'02:00:00:00:42:99':null;
      assert.deepEqual(await f.request(start,{...body,ip:host,selection:device.modeSelection}),[200,{ok:true,preset:body.preset,modeAckVerified:true}]);
      assert.deepEqual(f.wire.splice(0),[[host,9999,'6001000d0a'],[host,9999,body===clock?'34173a3b00000ecd2c041c021d00000000000d0a':'41000016342c350600000000000d0a']]);
    }
  }
});
test('probe rejects invalid addresses before the device operation; only a recognized matching 2.x status selects',async()=>{
  const s=createDesktopModes({exchange:()=>assert.fail('Unexpected transport')});
  let probes=0;
  for(const addr of ['203.0.113.31','127.0.0.1','::1','192.168.042.31','cube.local','172.32.0.1',null]){
    await assert.rejects(s.probe(addr,async()=>{probes++;return {device:{}};}),{status:400});
  }
  assert.equal(probes,0);
  const d={ipAddress:ip,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:7};
  for(const change of [{source:'device-info'},{ipAddress:'192.168.42.30'},{port:80},{firmwareVersionHigh:3},{firmwareVersionLow:null}]){
    assert.equal((await s.probe(ip,async()=>({ok:true,device:{...d,...change}}))).device.modeSelection,null);
  }
  for(const ok of [false,null,0,'true'])assert.equal((await s.probe(ip,async()=>({ok,device:d}))).device.modeSelection,null);
});
test('unsupported, malformed or changed firmware status revokes proof; no command or retry',async()=>{
  for(const state of [{status:'unsupported'},{status:'malformed'},{fw:9}])for(const body of [clock,music]){
    const f=fixture();const selection=(await f.request(probe,{ip}))[1].device.modeSelection;
    Object.assign(f.state,state);
    assert.equal((await f.request(start,{...body,selection}))[1].code,'status_unverified');
    assert.equal((await f.request(start,{...body,selection}))[1].code,'selection_required');
    assert.deepEqual(f.wire,[[ip,9999,'6001000d0a']]);
  }
});
test('late probe completion cannot restore the superseded selection',async()=>{
  const s=createDesktopModes(),pending=Promise.withResolvers();
  const d={ipAddress:ip,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:7};
  const first=s.probe(ip,()=>pending.promise),other='10.2.3.4';
  const second=await s.probe(other,async()=>({ok:true,device:{...d,ipAddress:other}}));
  pending.resolve({ok:true,device:d});assert.equal((await first).device.modeSelection,null);
  assert.ok(second.device.modeSelection);
  await assert.rejects(s.start({...clock,selection:second.device.modeSelection}),{code:'selection_required'});
});
test('reselection during status preflight blocks the write; after the write it blocks confirmation',async()=>{
  for(const waitOp of [0x60,0x41]){
    const at=Promise.withResolvers(), resume=Promise.withResolvers(),ops=[];
    const peer={ipAddress:ip,source:'device-status',macAddress:mac,firmwareVersionHigh:2,firmwareVersionLow:7};
    const service=createDesktopModes({exchange:async(_ip,_port,p)=>{
      ops.push(p[0]);if(p[0]===waitOp){at.resolve();await resume.promise;}
      if(p[0]===0x60){const s=Buffer.alloc(27);s.set([0x60,2,7]);s.write('fixture',6);s.set([13,10],25);return s;}
      return Buffer.from('00000d0a','hex');
    }});
    const select=()=>service.probe(ip,async()=>({device:peer}));
    const {device}=await select(), attempt=service.start({...music,selection:device.modeSelection});await at.promise;
    const next=await select();assert.notEqual(next.device.modeSelection,device.modeSelection);
    await assert.rejects(service.start({...music,selection:next.device.modeSelection}),{code:'trial_busy'});
    resume.resolve();await assert.rejects(attempt,{code:'selection_changed'});assert.deepEqual(ops,waitOp===0x60?[0x60]:[0x60,0x41]);
  }
});
test('scan MAC changes never revoke or issue a token; forgetting the selected IP revokes it',async()=>{
  const ops=[];const service=createDesktopModes({exchange:async(host,port,p)=>{
    ops.push([host,port,p[0]]);if(p[0]!==0x60)return Buffer.from('00000d0a','hex');
    const s=Buffer.alloc(27);s.set([0x60,2,5]);s[6]=84;s.set([13,10],25);return s;
  }});
  const d={ipAddress:ip,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:5,macAddress:mac};
  const rows=[{...d,ipAddress:'192.168.42.33'},{...d,macAddress:'02:00:00:00:42:33'}];
  service.scanned(rows);await assert.rejects(service.start(music),{code:'selection_required'});
  const {device:{modeSelection:selection}}=await service.probe(ip,async()=>({ok:true,device:d}));
  service.scanned(rows);assert.equal((await service.start({...music,selection})).modeAckVerified,true);
  service.forget(ip);await assert.rejects(service.start({...music,selection}),{code:'selection_required'});
  assert.deepEqual(ops,[[ip,9999,0x60],[ip,9999,0x41]]);
});

