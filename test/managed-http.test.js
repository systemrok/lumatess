import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStudioServer} from '../app/src/server.js';
import {createHash} from 'node:crypto';
import {buildScene} from '../app/src/studio-build.js';
import {createPlayer} from '../app/src/studio-device-play.js';
import {createSlotManager} from '../app/src/studio-slots.js';
import {neighborMatches} from '../app/src/studio-neighbor.js';
const source='title Amber\nloop 1\ntick 20\npoint 0 0 0 255 128 0';
const ip='192.168.1.42',macAddress='02:00:00:00:00:42';
test('legacy exact bindings may not bypass conflicting managed slot authority',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'studio-managed-legacy-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const sha256=createHash('sha256').update(buildScene(source)).digest('hex'),id=123456, sceneId='0930a051-083e-4975-bb2a-19c70bc8838f',revision=createHash('sha256').update(source).digest('hex');
 const bindings=JSON.stringify([{ip,id,version:11,sha256}]);
 const slots=createSlotManager(dataDir,{pool:JSON.stringify([{ip,id,macAddress,version:11,label:'Existing',available:false}])});
 const library={get:async()=>({id:sceneId,source,title:'Amber',revision})};let sends=0;
 const play=createPlayer({bindings,slots,library,exchange:async()=>{sends++;throw Error('forbidden');}});
 for(const req of [{ip,source},{ip,sceneId,revision}])await assert.rejects(play(req),{code:'invalid_bindings'});
 assert.equal(sends,0);
 const empty=createPlayer({bindings:'',library,slots:createSlotManager(dataDir,{pool:'[]'}),exchange:async()=>{sends++;throw Error('forbidden');}});
 await assert.rejects(empty({ip,sceneId,revision}),{code:'replacement_required',choices:[]});assert.equal(sends,0);
});
test('neighbor check requires one exact complete local-link identity',()=>{
 const l=`${ip} 0x1 0x2 ${macAddress} * eth0`;
 for(const [p,s,yes] of [['linux',l,true],['linux',l.replace('0x2','0x0'),false],['linux',l+'\n'+l,false],['linux',l.replace(':42',':43'),false],['win32',`${ip} 02-00-00-00-00-42 dynamic`,true],['darwin',l,false]])assert.equal(neighborMatches(p,s,ip,macAddress),yes);
});
test('real HTTP library → explicit named takeover → restart/replay → edit, with no real cube', async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'studio-managed-e2e-'));let server,url;
 t.after(async()=>{if(server?.listening)await stop();await rm(dataDir,{recursive:true,force:true});});
 const stop=()=>new Promise(r=>server.close(r));
 let packets=[],cached=false;
 async function start(){server=createStudioServer({dataDir,managedPool:JSON.stringify([{ip,macAddress,id:123456,version:11,label:'Earlier piece',available:false}]),playbackOptions:{bindings:'',verifyNeighbor:async(target,mac)=>target===ip&&mac===macAddress, exchange:async(host,port,p)=>{
  assert.equal(host,ip);packets.push(p[0]);if(p[0]===0x60)return Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');
  if(p[0]===0x20)return Buffer.from(cached?'000020000d0a':'00002001010d0a','hex');return Buffer.from([p[3],p[4],p[0],0,13,10]);}}});server.listen(0,'127.0.0.1');await once(server,'listening');url='http://127.0.0.1:'+server.address().port;}
 const call=async(route,body,origin=url)=>{const r=await fetch(url+'/api/studio/'+route,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return [r.status,await r.json()];};
 await start();assert.equal((await call('scenes',{source},'https://invalid.test'))[0],403);const [s,v]=await call('scenes',{source});assert.equal(s,200);const a=v.scene;
 assert.equal((await call('scenes'))[1].scenes[0].id,a.id);const play={ip,sceneId:a.id,revision:a.revision};const [c,blocked]=await call('device/play',play);assert.equal(c,409);assert.equal(blocked.code,'replacement_required');assert.match(blocked.choices[0].label,/Earlier piece/);assert.deepEqual(packets,[]);
 const [p,first]=await call('device/play',{...play,replacement:blocked.choices[0].token});assert.equal(p,200,JSON.stringify(first));assert.equal(first.version,12);assert.equal(first.outcome,'uploaded');
 await stop();await start();cached=true;packets=[];assert.equal((await call('device/play',play))[1].outcome,'selected-cached');assert.deepEqual(packets,[0x60,0x20]);
 packets=[];const [up,updated]=await call('scenes',{id:a.id,revision:a.revision,source:source.replace('128','127')});assert.equal(up,200);assert.equal(updated.scene.id,a.id);assert.equal((await call('device/play',play))[0],409);assert.deepEqual(packets,[]);cached=false;
 const [,next]=await call('device/play',{...play,revision:updated.scene.revision});assert.equal(next.id,first.id);assert.equal(next.version,13);
});
