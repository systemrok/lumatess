import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as log from '../app/public/mode-log-fields.js';
import {modeTiles} from '../app/public/studio-control.js';
const pack=name=>JSON.parse(readFileSync(new URL(`../app/resources/${name}/manifest.json`,import.meta.url)));
test('decimal-only diagnostic identity matches every shipped card; user text is never a name',()=>{
  assert.equal(typeof log.playbackLabel,'function');
  assert.equal(log.operationTag(8),'#0008');assert.equal(log.operationTag(10001),'#10001');
  for(const {id,name,version} of pack('factory-pack').animations) {
    const info=log.playbackRequest('Animation',{id,title:'SECRET',token:'SECRET'});
    assert.deepEqual(info,{kind:'Animation',id,version});
    assert.equal(log.playbackLabel(info),`Animation | ${name} | ID: ${id} | v${version}`);
    assert.equal(log.playbackLabel({...info,probe:true}),log.playbackLabel(info));
  }
  for(const {id,slug,mode,version} of pack('mode-pack').presets){
    const label=modeTiles[mode].find(([s])=>s===slug)[1];
    const info=log.playbackRequest('Clock / Music',JSON.stringify({preset:slug,selection:'SECRET'}));
    assert.deepEqual(info,{kind:mode==='music'?'Music':'Clock',id,version});
    assert.equal(log.playbackLabel(info),`${info.kind} | ${label} | ID: ${id} | v${version}`);
  }
  for(const {slug,title} of pack('originals').animations){
    const info=log.playbackRequest('Animation',{originalSlug:slug});
    assert.deepEqual(info,{kind:'Animation',originalSlug:slug});
    assert.equal(log.playbackLabel(info),`Animation | ${title} | New`);
    assert.equal(log.playbackLabel({...info,id:4294967295,version:7}),`Animation | ${title} | ID: 4294967295 | v7`);
  }
  assert.equal(log.playbackLabel({kind:'Animation',id:2369,version:3,probe:true}),'Animation | Unknown animation | ID: 2369 | v3');
  assert.equal(log.playbackLabel({kind:'Animation',id:9008,version:2,probe:true}),'Animation | Unknown animation | ID: 9008 | v2');
  for(const [op,body] of [['Animation',{originalSlug:'SECRET'}],['Clock / Music',{preset:'constructor'}],['Animation',{id:94,originalSlug:'droplight'}],['Lamp',{id:94}],['Animation','bad json']])assert.equal(log.playbackRequest(op,body),undefined);
});

test('Original acknowledgements require the requested slug and a valid non-Factory allocation',()=>{
  const request=log.playbackRequest('Animation',{originalSlug:'droplight'});
  const allocated={...request,id:33100009,version:11};
  const title='Animation | Droplight | New';
  assert.equal(log.playbackDetail('Animation',null,request),title); // Desktop request before allocation.
  assert.equal(log.matchingPlayback('Animation',request,allocated),'Animation | Droplight | ID: 33100009 | v11');
  for(const reported of [
    {kind:'Animation',id:33100009,version:11}, {...allocated,originalSlug:'magnetic-sand'},
    {...allocated,originalSlug:''}, request, {...request,id:1}, {...request,version:1},
    ...[0,-1,1.5,'1',0x100000000].map(id=>({...allocated,id})),
    ...[0,-1,1.5,'1',256].map(version=>({...allocated,version})),
    {...allocated,id:2369,version:4}, {...allocated,id:2369,version:11}
  ]) {
    assert.equal(log.matchingPlayback('Animation',request,reported),'',JSON.stringify(reported));
    assert.equal(log.playbackDetail('Animation',request,reported),title);
  }
});

import {createStudioServer} from '../app/src/server.js';
import {traffic,modeReplyLog} from '../app/src/network-log.js';
const animation='studio/device/play', presets='studio/modes/start', ip='10.1.2.3';
async function app(t,desktop=false){
  const sent=[];
  const server=createStudioServer({...(desktop?{desktopModes:true,desktopPlatform:'win32',authorizeClient:()=>true,setupOptions:{}}:{}),
    deviceProtocol:{probeTittle:async()=>({ipAddress:ip,source:'device-info'}),readCurrentMode:async peer=>{
      modeReplyLog(peer)('Current mode: Animation',undefined,{presetId:2369,presetVersion:4,brightness:62});return 'Animation';}},
    playbackOptions:{exchange:async (peer,port,p)=>{
      const report=traffic('playback','TCP');sent.push(p[0]);report('send',peer,port,p.length);
      const reply=Buffer.from(p[0]===96?'60020a0001015370696e2d52000000000000000000000000000d0a':'000020000d0a','hex');
      report('receive',peer,port,reply.length);return reply;
    }}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  return {sent,post:(route,fields,headers={})=>fetch(origin+'/api/'+route,{method:'POST',headers:{origin,'content-type':'application/json',...headers},body:JSON.stringify({ip,...fields})}),
    events:async()=>(await (await fetch(origin+'/api/setup/network-log')).json()).events};
}
test('desktop: requested, every socket and result share identity; refused presets and mode readback are distinct operations',async t=>{
  const {sent,post,events}=await app(t,true);
  assert.equal((await post(animation,{id:2369,brightness:112})).status,200);
  assert.deepEqual(sent,[96,32]);
  const first=await events();assert.equal(first.length,6);
  for(const e of first){assert.equal(e.operationId,1);assert.equal(log.playbackLabel(e.playback),'Animation | New Year Fireworks | ID: 2369 | v4');}
  assert.equal(first.at(-1).playbackOutcome,'selected-cached');
  const result=await post(presets,{preset:'lifting',brightness:120,selection:'SECRET'});assert.ok(!result.ok);
  assert.equal((await post('probe',{includeCurrentMode:true})).status,200);
  const all=await events();assert.doesNotMatch(JSON.stringify(all),/SECRET|replyHex/);
  const refused=all.filter(e=>e.operationId===2);assert.equal(refused.length,2);
  for(const e of refused)assert.equal(log.playbackLabel(e.playback),'Clock | Lifting | ID: 5390 | v6');
  assert.equal(log.playbackLabel(all.find(e=>e.operationId===3 && e.modeFields)?.playback),'Animation | New Year Fireworks | ID: 2369 | v4');
});

test('Web trace only exposes bounded identity on authorized requests, even with capture disabled',async t=>{
  const {post}=await app(t);const trace={'X-Lumatess-Transport':'1'};
  const plain=await post(animation,{id:2369});assert.equal(plain.headers.get('X-Lumatess-Playback'),null);
  const web=await post(animation,{id:2369},trace);
  assert.deepEqual(await web.json(),await plain.json());
  assert.deepEqual(JSON.parse(web.headers.get('X-Lumatess-Playback')),{kind:'Animation',id:2369,version:4,outcome:'selected-cached'});
  const probe=await post('probe',{includeCurrentMode:true},trace);
  assert.deepEqual(JSON.parse(probe.headers.get('X-Lumatess-Playback')),{kind:'Animation',id:2369,version:4,probe:true});
  const denied=await post(animation,{id:2369},{...trace,origin:'https://untrusted.invalid'});assert.equal(denied.headers.get('X-Lumatess-Playback'),null);
});
import {runHostedAction} from '../app/src/hosted-log.js';
import {createPlayer} from '../app/src/studio-device-play.js';
test('primary LAN attaches the actual allocated key to request, upload, all replies and final receipt',async()=>{
  let calls=0;const player=createPlayer({verifyNeighbor:async()=>true,slots:{prepare:async()=>({id:33100009,version:11,begin:async()=>{},complete:async()=>{}})},
    exchange:async(peer,port,p)=>{
      calls++;const report=traffic('playback','TCP');report('send',peer,port,p.length);
      const reply=p[0]===96?Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex'):
        p[0]===32?Buffer.from('00002001010d0a','hex'):Buffer.from([p[3],p[4],p[0],0,13,10]);
      report('receive',peer,port,reply.length);return reply;
    }});
  const res={statusCode:200,end:s=>JSON.parse(s)};
  const body=await runHostedAction({method:'POST',url:'/api/'+animation,headers:{'x-lumatess-log':'events'}},res,()=>true,
    async()=>res.end(JSON.stringify(await player({ip,originalSlug:'droplight'}))));
  assert.equal(calls,4);assert.equal(body.outcome,'uploaded');
  const events=body.networkLog.events;assert.equal(events.length,10);
  for(const e of events)assert.equal(log.playbackLabel(e.playback),'Animation | Droplight | ID: 33100009 | v11');
  assert.equal(events.at(-1).playbackOutcome,'uploaded');
});

import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createSlotManager} from '../app/src/studio-slots.js';
test('Original readback requires a confirmed receipt on this exact Tittle, never a lane or the last selection',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'playback-log-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let mac='02:00:00:00:00:42', version=1;
  const player=createPlayer({slots:createSlotManager(dir,{pool:'[]',resolveMac:async()=>mac}),verifyNeighbor:async()=>true,
    exchange:async(peer,port,p)=>p[0]===96?Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex'):
      p[0]===32?Buffer.from('00002001010d0a','hex'):Buffer.from([p[3],p[4],p[0],0,13,10])});
  const {id}=await player({ip,originalSlug:'droplight'});
  const server=createStudioServer({dataDir:dir,deviceProtocol:{probeTittle:async()=>({ipAddress:ip,macAddress:mac,source:'device-info'}),
    readCurrentMode:async peer=>{modeReplyLog(peer)('Current mode: Animation',undefined,{presetId:id,presetVersion:version});return 'Animation';}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  async function read(){
    const r=await fetch(origin+'/api/probe',{method:'POST',headers:{origin,'content-type':'application/json','X-Lumatess-Transport':'1'},body:JSON.stringify({ip,includeCurrentMode:true})});
    assert.equal(r.status,200);return log.playbackLabel(JSON.parse(r.headers.get('X-Lumatess-Playback')));
  }
  assert.equal(await read(),`Animation | Droplight | ID: ${id} | v1`);
  version=2;assert.equal(await read(),`Animation | Unknown animation | ID: ${id} | v2`);
  version=1;mac='02:00:00:00:00:43';assert.equal(await read(),`Animation | Unknown animation | ID: ${id} | v1`);
  mac='';assert.equal(await read(),`Animation | Unknown animation | ID: ${id} | v1`);
});
