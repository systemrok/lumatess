import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPlayer} from '../app/src/studio-device-play.js';
import {buildScene} from '../app/src/studio-build.js';
const ip='192.168.1.42', sceneId='0930a051-083e-4975-bb2a-19c70bc8838f';
const source='title Amber\nloop 1\ntick 20\npoint 0 0 0 255 128 0';
const digest=data=>createHash('sha256').update(data).digest('hex');
const revision=digest(source), req={ip,sceneId,revision};
const status=Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');
function fixture({known=false,cached=false,unbound=false,wrongStatus=false,drift=false,failAck=false,wrongCube=false}={}) {
  const events=[];let reads=0;
  const play=createPlayer({bindings:'', verifyNeighbor:async(ip,mac)=>!wrongCube && mac==='02:00:00:00:00:42',library:{async get(id){assert.equal(id,sceneId);reads++;return {id,title:'Amber',source,revision:drift&&reads>1?'0'.repeat(64):revision};}},
    slots:{async prepare(input,rows){assert.equal(input.sha256,digest(buildScene(source)));assert.ok(rows.has(5972));events.push('plan');
      if(unbound)throw Object.assign(Error('Choose replacement.'),{code:'replacement_required',status:409,choices:[]});
      return {macAddress:'02:00:00:00:00:42',id:234567,version:3,known,async begin(){events.push('pending');},async complete(){events.push('receipt');}};}},
    async exchange(host,port,p){assert.equal(host,ip);assert.equal(port,9999);events.push(p[0]);
      if(p[0]===0x60)return wrongStatus?Buffer.alloc(0):status;
      if(p[0]===0x20){assert.equal(p.readUInt32BE(4),234567);return Buffer.from(cached?'000020000d0a':'00002001010d0a','hex');}
      return failAck?Buffer.alloc(0):Buffer.from([p[3],p[4],p[0],0,13,10]);}});
  return {play,events};
}
test('managed play journals before selection and acknowledges only after the final upload ACK',async()=>{
 const f=fixture();const r=await f.play(req);assert.equal(r.outcome,'uploaded');assert.deepEqual(f.events,['plan',0x60,'pending',0x20,...Array(r.uploadPackets).fill(0x24),'receipt']);
});
test('managed play rejects stale revisions, forged slot fields and unbound requests without packets',async()=>{
 for(const body of [{...req,revision:'0'.repeat(64)},{...req,id:1},{...req,source}]) {const f=fixture();await assert.rejects(f.play(body));assert.deepEqual(f.events,[]);}
 const f=fixture({unbound:true});await assert.rejects(f.play(req),{code:'replacement_required',choices:[]});assert.deepEqual(f.events,['plan']);
});
test('firmware status and rechecked library revision precede pending; ambiguity never grants receipt',async()=>{
 for(const flags of [{wrongStatus:true},{drift:true},{wrongCube:true}]){const f=fixture(flags);await assert.rejects(f.play(req));assert.deepEqual(f.events,['plan',0x60]);}
 for(const flags of [{cached:true},{failAck:true}]){const f=fixture(flags);await assert.rejects(f.play(req));assert.ok(f.events.includes('pending'));assert.ok(!f.events.includes('receipt'));}
 const f=fixture({known:true,cached:true});assert.equal((await f.play(req)).outcome,'selected-cached');assert.deepEqual(f.events,['plan',0x60,'pending',0x20,'receipt']);
});
