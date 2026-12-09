import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createPlayer} from '../app/src/studio-device-play.js';import {createSlotManager} from '../app/src/studio-slots.js';
const ip='10.1.2.3',mac='02:00:00:00:00:42',base=0x4c4f0001;
const rows=JSON.parse(await readFile(new URL('../app/resources/originals/manifest.json',import.meta.url))).animations;
const factory=new Set(JSON.parse(await readFile(new URL('../app/resources/factory-pack/manifest.json',import.meta.url))).animations.map(r=>r.id));
async function rig(t){const dir=await mkdtemp(join(tmpdir(),'original-ids-'));t.after(()=>rm(dir,{recursive:true,force:true}));const cached=new Set(),sent=[],levels=[];return {dir,cached,sent,levels,player({pool='[]',bindings='[]',resolveMac=async()=>mac}={}){let key;return createPlayer({bindings,slots:createSlotManager(dir,{pool,resolveMac}),verifyNeighbor:async(addr,m)=>addr===ip && m===mac,exchange:async(addr,port,p)=>{sent.push(p[0]);if(p[0]===0x60)return Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');if(p[0]===0x20){levels.push(p[9]);key=p.readUInt32BE(4)+':'+p[8];return Buffer.from(cached.has(key)?'000020000d0a':'00002001010d0a','hex');}cached.add(key);return Buffer.from([p[3],p[4],p[0],0,13,10]);}});}};}
test('active Originals allocate automatically without a pool; retained receipts replay the same keys after restart',async t=>{const r=await rig(t),map=new Map();for(const row of rows){const result=await r.player()({ip,originalSlug:row.slug});assert.equal(result.outcome,'uploaded');assert.ok(!factory.has(result.id));map.set(row.slug,result.id);}assert.equal(new Set(map.values()).size,7);assert.equal(map.get('pocket-loom'),base+8);assert.equal(map.get('lighthouse-keeper'),base+9);for(const [slug,id] of map){const result=await r.player()({ip,originalSlug:slug});assert.equal(result.id,id);assert.equal(result.outcome,'selected-cached');assert.equal(result.uploadBytes,0);}});
test('resume is selection-only and leaves the managed upload ledger intact on a miss',async t=>{
 const r=await rig(t), play=r.player(), item={ip,originalSlug:'magnetic-sand'},resume={...item,cacheOnly:true};
 await assert.rejects(play(resume),{code:'unverified_cache'});assert.deepEqual(r.sent,[]);
 const first=await play({...item,brightness:0});const next=await play({...resume,brightness:236});
 assert.equal(next.outcome,'selected-cached');assert.equal(next.originalSlug,item.originalSlug);assert.deepEqual(r.levels,[0,236]);
 r.cached.clear();r.sent.length=0;await assert.rejects(play(resume),{code:'data_required'});
 assert.deepEqual(r.sent,[0x60,0x20]);r.cached.add(`${first.id}:${first.version}`);
 assert.equal((await play(resume)).outcome,'selected-cached');
});
test('known legacy and managed claims are skipped, not replaced; unknown cached bytes are never uploaded',async t=>{const r=await rig(t),bindings=JSON.stringify([{ip,id:base,version:2,sha256:'3'.repeat(64)}]),pool=JSON.stringify([{ip,macAddress:mac,id:base+256,version:1,available:false,label:'Keep me'}]);const f=r.player({pool,bindings});r.cached.add(`${base+512}:1`);await assert.rejects(f({ip,originalSlug:'magnetic-sand'}),{code:'unverified_cache',message:/Cached scene selected; contents unverified\. No upload sent\./});assert.deepEqual(r.sent,[0x60,0x20]);await assert.rejects(f({ip,originalSlug:'magnetic-sand'}),{code:'slot_pending'});assert.equal(r.sent.length,2);});
test('automatic allocation is Originals-only and refuses missing identity or client replacement',async t=>{const r=await rig(t);await assert.rejects(r.player({resolveMac:async()=>null})({ip,originalSlug:'magnetic-sand'}),{code:'cube_identity',message:/Nothing sent\. Open Settings .* Probe and select/});await assert.rejects(r.player()({ip,originalSlug:'magnetic-sand',replacement:'forged'}));assert.deepEqual(r.sent,[]);});
test('a future Factory ID in the Originals range is skipped on first install',async t=>{const r=await rig(t),manager=createSlotManager(r.dir,{pool:'[]',resolveMac:async()=>mac});const plan=await manager.prepare({ip,sceneId:'01234567-abcd-8000-8000-000000000001',title:'Magnetic Sand',sha256:'a'.repeat(64),revision:'a'.repeat(64)},new Map([[base,{id:base}]]),undefined,'magnetic-sand');assert.equal(plan.id,base+256);});
test('Mac neighbor parsing accepts one resolved unicast address, not incomplete or conflicting entries',async()=>{const {neighborMac}=await import('../app/src/studio-neighbor.js');const line=`? (${ip}) at 2:0:0:0:0:42 on en0 ifscope [ethernet]`;assert.equal(neighborMac('darwin',line,ip),mac);for(const s of [line+'\n'+line,line.replace('2:0:0:0:0:42','(incomplete)'),line.replace('2:0:0:0:0:42','3:0:0:0:0:42')])assert.equal(neighborMac('darwin',s,ip),null);});
const FIRST_EDITIONS=[["pocket-loom", "6225c9f7d82256c7aace735b5b697d839770c0c08e0e8315f25cd82e574622e3", 8], ["lighthouse-keeper", "8fb0b6fa48608de16ceef1f915940acaa50b393958873f6aa2b834b7bdd443fa", 9]];

test('the two revised Originals upgrade a confirmed first edition in place, then replay without upload',async t=>{
 const r=await rig(t), slots=createSlotManager(r.dir,{pool:'[]',resolveMac:async()=>mac}), factoryMap=new Map([...factory].map(id=>[id,{id}]));
 for(const [slug,firstDigest,lane] of FIRST_EDITIONS){
  const row=rows.find(o=>o.slug===slug);assert.notEqual(row.sha256,firstDigest);
  const h=createHash('sha256').update(`lumatess/originals/${slug}`).digest('hex');const sceneId=`${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
  const first=await slots.prepare({ip,title:row.title,sceneId,sha256:firstDigest,revision:firstDigest},factoryMap,undefined,slug);
  await first.begin();await first.complete();const next=await r.player()({ip,originalSlug:slug});assert.equal(next.id,base+lane);assert.equal(next.id,first.id);assert.equal(next.version,first.version+1);assert.equal(next.sha256,row.sha256);assert.equal(next.outcome,'uploaded');
  const replay=await r.player()({ip,originalSlug:slug});assert.equal(replay.version,next.version);assert.equal(replay.uploadBytes,0);assert.equal(replay.outcome,'selected-cached');
 }
});
