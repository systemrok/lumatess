import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,readFile,writeFile,utimes,mkdir,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createPlayer} from '../app/src/studio-device-play.js';
import {createSlotManager} from '../app/src/studio-slots.js';

const ip='10.1.2.97',mac='02:00:00:00:00:42',slug='spiral-comet';
const status=Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');
const cache=Buffer.from('000020000d0a','hex'),need=Buffer.from('00002001010d0a','hex');
const other={ip,originalSlug:'pocket-loom'}, first={ip,originalSlug:slug};
const stamp='2026-01-21T12:51:12.350';
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'new-cache-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const sent=[],ledger=join(dir,'studio-slots','ledger.json');
  const read=async()=>JSON.parse(await readFile(ledger));
  const player=(reply,identity=mac)=>createPlayer({bindings:'[]',
    slots:createSlotManager(dir,{pool:'[]',resolveMac:async()=>identity}),verifyNeighbor:async()=>true,
    exchange:async(a,port,p)=>{sent.push(p[0]);return p[0]===0x60?status:reply(p);}});
  return {dir,ledger,read,player,sent};
}

test('separate players sharing one profile cannot overlap a pending transfer',async t=>{
  const r=await fixture(t);
  let entered,release;
  const held=new Promise(resolve=>{entered=resolve;}),wait=new Promise(resolve=>{release=resolve;});
  const active=r.player(async()=>{entered();await wait;return cache;})(first);
  await held;
  try {
    await assert.rejects(r.player(()=>cache)(other),{status:409,code:'busy'});
    assert.deepEqual(r.sent,[0x60,0x20]);
  } finally {release();await active;}
  assert.equal((await r.player(()=>cache)(other)).outcome,'selected-cached');
});

test('a lost first Droplight ACK allows other titles, then a fresh same-key transfer on explicit Play',async t=>{
  const r=await fixture(t), drop={ip,originalSlug:'droplight'}, selections=[], chunks=[];
  const peer=p=>{
    if(p[0]===0x20){selections.push([p.readUInt32BE(4),p[8]]);return need;}
    chunks.push(p.readUInt16BE(3));
    if(chunks.length===1) throw Error('lost ACK');
    return Buffer.from([p[3],p[4],p[0],0,13,10]);
  };
  await assert.rejects(r.player(peer)(drop),{status:502});
  assert.deepEqual(r.sent,[0x60,0x20,0x24]);
  const [pending]=(await r.read()).entries;
  assert.equal(pending.state,'pending');
  await assert.rejects(r.player(peer)({...drop,cacheOnly:true}),{status:409});
  assert.deepEqual(r.sent,[0x60,0x20,0x24]);
  assert.equal((await r.player(peer)(other)).outcome,'uploaded');
  assert.deepEqual((await r.read()).entries.find(row=>row.id===pending.id),pending);
  const result=await r.player(peer)(drop);
  assert.equal(result.outcome,'uploaded');assert.equal(result.uploadBytes,992);
  assert.deepEqual(selections,[[1280245771,1],[1280245769,16],[1280245771,1]]);
  assert.deepEqual(chunks,[0,0,1,2,3,4,0,1]);
  assert.deepEqual((await r.read()).entries.map(row=>row.state),['confirmed','confirmed']);
});

test('a controller encountering multiple unknown cache hits never uploads or promotes those keys',async t=>{
  const r=await fixture(t);
  for(const item of [first,other]) {
    const hit=await r.player(()=>cache)(item);
    assert.equal(hit.outcome,'selected-cached');assert.equal(hit.cacheUnverified,true);
    await assert.rejects(r.player(()=>need)({...item,cacheOnly:true}),{code:'unverified_cache'});
  }
  assert.deepEqual(r.sent,[0x60,0x20,0x60,0x20]);
  assert.deepEqual((await r.read()).entries.map(row=>row.state),['unverified','unverified']);
  assert.equal((await r.player(()=>cache)({ip,id:2041})).outcome,'selected-cached');
});

test('ambiguous writes stop without replay; restart allows another tap, not an implicit resume',async t=>{
  for(const reply of [()=>Buffer.from('000020ff0d0a','hex'),()=>{throw Error('lost');},
    p=>p[0]===0x20?need:Buffer.from('000124000d0a','hex')]) {
    const r=await fixture(t);
    await assert.rejects(r.player(reply)(first),{status:502});
    assert.equal((await r.read()).entries[0].state,'pending');
    assert.equal(r.sent.filter(x=>x===0x20).length,1);
    r.sent.length=0;
    await assert.rejects(r.player(()=>cache)({...first,cacheOnly:true}),{code:'unverified_cache'});
    assert.deepEqual(r.sent,[]);
    for(const item of [other,first]){
      const hit=await r.player(()=>cache)(item);
      assert.equal(hit.cacheUnverified,true);assert.deepEqual(r.sent.splice(0),[0x60,0x20]);
    }
  }
});

test('failed cache receipt persistence never bypasses a live ledger lock',async t=>{
  const r=await fixture(t);
  await assert.rejects(r.player(async()=>{await mkdir(join(r.dir,'.studio-slots.lock'));return cache;})(first),{status:503,code:'receipt_failed'});
  assert.equal((await r.read()).entries[0].state,'pending');
  await assert.rejects(r.player(()=>cache)(other),{code:'slot_busy'});
  assert.deepEqual(r.sent,[0x60,0x20,0x60]);
});

test('an unverified key remains reserved across changes of controller identity and digest',async t=>{
  const r=await fixture(t);
  assert.equal((await r.player(()=>cache)(first)).cacheUnverified,true);
  const [row]=(await r.read()).entries;
  await assert.rejects(r.player(()=>need,'02:00:00:00:00:44')(other),{code:'authority_changed'});
  const m=createSlotManager(r.dir,{pool:'[]',resolveMac:async()=>mac});
  const sha256='a'.repeat(64);
  await assert.rejects(m.prepare({ip,sceneId:row.sceneId,title:row.title,sha256,revision:sha256},new Map(),undefined,slug,16),{code:'authority_changed'});
  assert.deepEqual(r.sent,[0x60,0x20]);
});

// Synthetic RC10 log. No real data or device calls; preserve the original write time.
function capture() {
  const row=' | #0004 | Animation | Spiral Comet | ID: 1280245762 | v1 | ';
  const tcp=` | playback | TCP | ${ip}:9999 | `;
  return ['12:50:00.123 | Startup | Lumatess 1.0.0-beta.3.rc.10 (build 64) | win32 10.0.19045 x64 | Node 24.23.0 | Electron 45.6.1',
    ...['LOCAL | requested',`SEND${tcp}5 B | write attempt`,`RECEIVE${tcp}29 B | received`,
      `SEND${tcp}18 B | write attempt`,`RECEIVE${tcp}6 B | received`,'LOCAL | HTTP result | 409']
      .map((event,i)=>`12:51:12.${i+1}00${row}${event}`)].join('\r\n');
}
async function legacy(t) {
  const r=await fixture(t);
  const play=r.player(p=>p[0]===0x20?need:Buffer.from([p[3],p[4],p[0],0,13,10]));
  await play(other);
  // Stop at begin(), the exact on-disk format left by the old player.
  const row=JSON.parse(await readFile(new URL('../app/resources/originals/manifest.json',import.meta.url))).animations.find(r=>r.slug===slug);
  const h=createHash('sha256').update('lumatess/originals/'+slug).digest('hex');
  const sceneId=`${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
  const m=createSlotManager(r.dir,{pool:'[]',resolveMac:async()=>mac});
  await (await m.prepare({ip,sceneId,title:row.title,sha256:row.sha256,revision:row.sha256},new Map(),undefined,slug,1)).begin();
  const log=join(r.dir,'log.txt');await writeFile(log,capture());
  await utimes(r.ledger,new Date(stamp),new Date(stamp));
  const run=(...args)=>spawnSync(process.execPath,[fileURLToPath(new URL('../tools/recover-original-cache.mjs',import.meta.url)),r.dir,log,stamp.slice(0,10),...args],
    {encoding:'utf8',timeout:10000,env:{...process.env,LUMATESS_STUDIO_SLOT_POOL:'',LUMATESS_STUDIO_SCENE_BINDINGS:''}});
  return {...r,run,log};
}

test('offline review is read-only; explicit quarantine backs up exact bytes and preserves other titles',async t=>{
  const r=await legacy(t),before=await readFile(r.ledger),files=await readdir(r.dir);
  const check=r.run();assert.equal(check.status,0,check.stderr);
  const {approval}=JSON.parse(check.stdout);assert.match(approval,/^[a-f0-9]{64}$/);
  assert.deepEqual(await readFile(r.ledger),before);assert.deepEqual(await readdir(r.dir),files);
  assert.notEqual(r.run('--apply-offline','0'.repeat(64)).status,0);
  const apply=r.run('--apply-offline',approval);assert.equal(apply.status,0,apply.stderr);
  assert.deepEqual(await readFile(JSON.parse(apply.stdout).backup),before);
  const old=JSON.parse(before),now=await r.read();
  old.entries[1].state='unverified';assert.deepEqual(now.entries,old.entries);
  assert.notEqual(r.run('--apply-offline',approval).status,0);
  r.sent.length=0;
  const hit=await r.player(()=>cache)(first);assert.equal(hit.cacheUnverified,true);assert.equal(hit.version,16);
  assert.deepEqual(r.sent,[0x60,0x20]);
  assert.equal((await r.player(()=>cache)(other)).outcome,'selected-cached');
});

test('ambiguous logs, writes after selection, stale time, locks and bad checksums never qualify',async t=>{
  const r=await legacy(t),before=await readFile(r.ledger),log=capture();
  for(const bad of [log.replace('6 B','7 B'),log.replace('409','502'),log.replace('v1','v2'),log.replace(ip,'10.1.2.22'),
      log.replace('12.400','12.301'),log.replace('6 B','5 B'),log+'\n'+log.split('\n')[2],log.replace('18 B','426 B')]) {
    await writeFile(r.log,bad);assert.equal(r.run().status,1);
  }
  await writeFile(r.log,log);const lock=join(r.dir,'.studio-slots.lock');await mkdir(lock);
  assert.equal(r.run().status,1);await rm(lock,{recursive:true});assert.deepEqual(await readFile(r.ledger),before);
  await utimes(r.ledger,1,1);assert.equal(r.run().status,1);
  await writeFile(r.ledger,before.toString().replace('Pocket Loom','Not Pocket Loom'));
  await utimes(r.ledger,new Date(stamp),new Date(stamp));assert.equal(r.run().status,1);
  r.sent.length=0;
  await assert.rejects(r.player(()=>cache)(first),{code:'invalid_ledger',message:/Do not clear app data/});
  assert.deepEqual(r.sent,[]);
});


test('brightness rechecks the playing Original without uploading, resuming or promoting the slot',async t=>{
  const r=await fixture(t), drop={ip,originalSlug:'droplight',brightness:12};
  const active=Buffer.from('7005200001ff4c4f000b010c00ffffffffff0d0a','hex');
  let mode=active,ack=cache;const levels=[];
  const play=r.player(p=>{
    if(p[0]===0x70){assert.equal(p.toString('hex'),'70050d0a');return mode;}
    assert.equal(p[0],0x20);levels.push(p[9]);return ack;
  });
  const hit=await play(drop),before=await r.read();
  assert.equal(hit.cacheUnverified,true);assert.equal(typeof hit.brightnessKey,'string');
  const adjust={...drop,brightness:255,cacheOnly:true,brightnessKey:hit.brightnessKey};
  r.sent.length=0;
  await assert.rejects(play({...adjust,cacheOnly:false}),{code:'invalid_request'});
  await assert.rejects(play({...adjust,brightnessKey:'00000000-0000-4000-8000-000000000000'}),{code:'unverified_cache'});
  assert.deepEqual(r.sent,[]);
  for(const brightness of [255,12]){
    const response=await play({...adjust,brightness});
    assert.equal(response.activeVerified,true);assert.equal(response.cacheUnverified,true);
    assert.equal(response.uploadBytes,0);assert.equal(response.outcome,'selected-cached');
    assert.deepEqual(r.sent.splice(0),[0x60,0x70,0x20]);
  }
  assert.deepEqual(levels,[12,255,12]);
  for(const index of [2,9,10,17]){
    mode=Buffer.from(active);mode[index]^=1;
    await assert.rejects(play(adjust),{code:'animation_unverified'});
    assert.deepEqual(r.sent.splice(0),[0x60,0x70]);
  }
  mode=active;ack=need;await assert.rejects(play(adjust),{code:'data_required'});
  assert.deepEqual(r.sent.splice(0),[0x60,0x70,0x20]);assert.deepEqual(await r.read(),before);
  await assert.rejects(play({...drop,cacheOnly:true}),{code:'unverified_cache'});
  ack=cache;await play(drop);r.sent.length=0;
  await assert.rejects(play(adjust),{code:'unverified_cache'});assert.deepEqual(r.sent,[]);
});


test('checked Droplight adjustment uses one live connection and stops on cancellation or stale readback',async t=>{
  const net=(await import('node:net')).default;
  const {EventEmitter}=await import('node:events');
  const r=await fixture(t),drop={ip,originalSlug:'droplight',brightness:12};
  const hit=await r.player(()=>cache)(drop);
  const play=createPlayer({bindings:'[]',slots:createSlotManager(r.dir,{pool:'[]',resolveMac:async()=>mac}),verifyNeighbor:async()=>true});
  const request={...drop,cacheOnly:true,brightness:255,brightnessKey:hit.brightnessKey};
  let now=0,live=true,fault;const sessions=[];
  t.mock.method(performance,'now',()=>now);
  t.mock.method(net,'createConnection',({host,port})=>{
    assert.equal(host,ip);assert.equal(port,9999);
    const frames=[];sessions.push(frames);
    const socket=new EventEmitter();socket.connecting=true;
    socket.destroy=()=>{socket.destroyed=true;};
    socket.write=(p,cb)=>{
      frames.push(p[0]);cb?.();
      if(p[0]===0x70){
        if(fault==='cancel')live=false;
        if(fault==='delay')now+=3500;
        const reply=Buffer.from('7005200d0aff4c4f000b010c00ffffffffff0d0a','hex');
        socket.emit('data',reply.subarray(0,5));socket.emit('data',reply.subarray(5));
      }else if(p[0]===0x60)socket.emit('data',status);
      else {assert.equal(p[9],255);socket.emit('data',fault==='miss'?need:cache);}
    };
    queueMicrotask(()=>{socket.connecting=false;socket.emit('connect');});return socket;
  });
  for(fault of ['hit','miss','cancel','delay']){
    live=true;const attempt=play(request,()=>live);
    if(fault==='hit')assert.equal((await attempt).activeVerified,true);
    else await assert.rejects(attempt,{code:({miss:'data_required',cancel:'selection_changed',delay:'timeout'})[fault]});
    assert.deepEqual(sessions.splice(0),[fault==='hit' || fault==='miss'?[0x60,0x70,0x20]:[0x60,0x70]]);
  }
});

test('explicit On needs a fresh checked ticket and exact dark Lamp; never promotes or uploads',async t=>{
  const r=await fixture(t),drop={ip,originalSlug:'droplight',brightness:12};
  const active=Buffer.from('7005200001ff4c4f000b010c00ffffffffff0d0a','hex');
  const dark=Buffer.from('70051000000000ffffffffff0d0a','hex');
  let mode=active,ack=cache;
  const play=r.player(p=>p[0]===0x70?mode:ack),hit=await play(drop),before=await r.read();
  assert.equal(hit.resumeTicket,undefined);
  const adjust={...drop,brightness:255,cacheOnly:true,brightnessKey:hit.brightnessKey};
  const arm=async()=>{mode=active;ack=cache;const res=await play(adjust);r.sent.length=0;
    assert.equal(typeof res.resumeTicket,'string');assert.notEqual(res.resumeTicket,hit.brightnessKey);
    return {...drop,brightness:255,cacheOnly:true,resumeTicket:res.resumeTicket};};
  let on=await arm();mode=dark;
  for(const bad of [{...on,cacheOnly:false},{...on,brightnessKey:hit.brightnessKey},{...on,brightness:0},{...on,resumeTicket:17}])
    await assert.rejects(play(bad),{code:'invalid_request'});
  await assert.rejects(play({...on,resumeTicket:hit.brightnessKey}),{code:'unverified_cache'});
  assert.deepEqual(r.sent,[]);
  const result=await play(on);assert.equal(result.darkVerified,true);assert.equal(result.activeVerified,undefined);
  assert.equal(result.cacheUnverified,true);assert.equal(result.uploadPackets,0);assert.notEqual(result.resumeTicket,on.resumeTicket);
  assert.deepEqual(r.sent.splice(0),[0x60,0x70,0x20]);
  await assert.rejects(play(on),{code:'unverified_cache'});assert.deepEqual(r.sent,[]);
  for(const invalid of [active,Buffer.from('70051000ff6a00ffffffffff0d0a','hex'),dark.subarray(1),Buffer.concat([dark,Buffer.of(0)])]){
    on=await arm();mode=invalid;await assert.rejects(play(on),{code:'animation_unverified'});
    assert.deepEqual(r.sent.splice(0),[0x60,0x70]);mode=dark;
    await assert.rejects(play(on),{code:'unverified_cache'});assert.deepEqual(r.sent,[]);
  }
  on=await arm();mode=dark;ack=need;await assert.rejects(play(on),{code:'data_required'});
  assert.deepEqual(r.sent.splice(0),[0x60,0x70,0x20]);assert.deepEqual(await r.read(),before);
  on=await arm();mode=dark;await r.player(()=>cache)(drop);r.sent.length=0;
  await assert.rejects(play(on),{code:'unverified_cache'});assert.deepEqual(r.sent,[]);
});
