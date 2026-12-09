import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const ip='10.255.255.241'; // synthetic, never contacted
const A={ip,sceneId:randomUUID(),title:'Paper moon',sha256:'a'.repeat(64),revision:1};
const B={...A,sceneId:randomUUID(),title:'Other scene'};
const macAddress='02:00:00:00:AA:11';
const slot={ip,macAddress,id:0xf0000001,version:0,label:'Test slot',available:true};
const factory=new Map([[1,{id:1}]]);
async function fixture(t, pool=[slot]) {
  const {createSlotManager}=await import('../app/src/studio-slots.js');
  const dir=await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(),'managed-slot-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const manager=(rows=pool)=>createSlotManager(dir,{pool:JSON.stringify(rows)});
  const prepare=(m=manager(),req=A,legacy=undefined)=>m.prepare(req,factory,legacy);
  return {dir,manager,prepare,createSlotManager};
}
const summary=p=>[p.id,p.version,p.known];
const install=async p=>{await p.begin();await p.complete();};
test('planning is read-only; confirmed bytes survive restart; edits keep the slot',async t=>{
  const {dir,prepare}=await fixture(t);
  const first=await prepare();
  assert.deepEqual(summary(first),[slot.id,1,false]);
  assert.deepEqual(await fs.readdir(dir),[]);
  await install(first);
  const same=await prepare(undefined,{...A,revision:2});
  assert.deepEqual(summary(same),[slot.id,1,true]);
  await install(same);
  const edit=await prepare(undefined,{...A,sha256:'b'.repeat(64),revision:3});
  assert.deepEqual(summary(edit),[slot.id,2,false]);
});

const error=(status,code)=>e=>typeof e.message==='string' && e.status===status && (!code || e.code===code);
test('pool authority requires one pinned unicast MAC per IP and survives no identity drift',async t=>{
  const {prepare,manager}=await fixture(t);
  const first=await prepare();
  assert.equal(first.macAddress,macAddress);
  for(const invalid of [undefined,'02:00:00:00:aa:11','00:00:00:00:00:00','FF:FF:FF:FF:FF:FF','01:00:00:00:00:01','unknown'])
    await assert.rejects(prepare(manager([{...slot,macAddress:invalid}])),error(503));
  const otherMac='02:00:00:00:AA:22';
  await assert.rejects(prepare(manager([slot,{...slot,id:slot.id+1,macAddress:otherMac}])),error(503));
  await install(first);
  for(const rows of [[],[{...slot,macAddress:otherMac}],[{...slot,version:9}]])
    await assert.rejects(prepare(manager(rows)),e=>Number.isInteger(e.status));
});

test('only explicit well-formed admin rows can allocate; reject factory, legacy and duplicates',async t=>{
  const {dir,manager,prepare,createSlotManager}=await fixture(t);
  for(const rows of [null,{},[null],[slot,slot],[{...slot,ip:'127.0.0.1'}],[{...slot,id:1}],
    [{...slot,id:'9'}],[{...slot,id:2**32}],[{...slot,version:-1}],[{...slot,version:256}],
    [{...slot,available:false}],[{...slot,available:1}],[{...slot,label:' '}],[{...slot,extra:true}],
    [slot,{...slot,ip:'10.255.255.242'}]])
    await assert.rejects(prepare(manager(rows)),error(503,'invalid_pool'));
  for(const raw of ['','garbage','null']) await assert.rejects(prepare(createSlotManager(dir,{pool:raw})),error(503,'invalid_pool'));
  const legacy={ip,id:slot.id,version:7,sha256:A.sha256};
  for(const raw of ['','{}','{',JSON.stringify([legacy]),JSON.stringify([{...legacy,id:1}]),
    JSON.stringify([{...legacy,id:2},{...legacy,id:3}]),JSON.stringify([{...legacy,id:2,version:0}])])
    await assert.rejects(prepare(manager(),A,raw),error(503,'invalid_bindings'));
  await assert.rejects(prepare(manager([]),A,JSON.stringify([legacy])),{status:409,code:'scene_unbound',message:'No approved slot is available on this device.'});
  for(const change of [{ip:'localhost'},{sceneId:'not-a-uuid'},{sha256:'bad'},{title:''},{revision:null}])
    await assert.rejects(prepare(manager(),{...A,...change}),error(400));
  assert.deepEqual(await fs.readdir(dir),[]);
});

async function choices(promise) {
  let choices;
  await assert.rejects(promise,e=>{choices=e.choices;return error(409,'replacement_required')(e);});
  assert.ok(Array.isArray(choices) && choices.length);
  for(const choice of choices) assert.deepEqual(Object.keys(choice).sort(),['label','token']);
  return choices;
}
test('separate scene uses a free slot; managed or reserved occupancy needs named consent',async t=>{
  const second={...slot,id:slot.id+1,label:'Second'}, reserved={...slot,id:slot.id+2,version:7,label:'Reserved',available:false};
  const {manager,prepare}=await fixture(t,[slot,second,reserved]);const m=manager();
  const a=await prepare(m);await install(a);
  const b=await prepare(m,B);assert.deepEqual(summary(b),[second.id,1,false]);await install(b);
  const c={...B,sceneId:randomUUID()};
  const options=await choices(prepare(m,c));
  assert.deepEqual(options.map(o=>o.label),[A.title,B.title,reserved.label]);
  const replacement=options[0].token;
  for(const delta of [{sceneId:A.sceneId},{revision:2},{sha256:'c'.repeat(64)},{ip:'10.255.255.242'},
    {replacement:String(slot.id)},{replacement:''}])
    await assert.rejects(prepare(m,{...c,replacement,...delta}),error(409,'stale_replacement'));
  await assert.rejects(prepare(manager(),{...c,replacement}),error(409,'stale_replacement'));
  const take=await prepare(m,{...c,replacement});assert.deepEqual(summary(take),[slot.id,2,false]);await install(take);
  await assert.rejects(prepare(m,{...c,replacement}),error(409,'stale_replacement'));
  const next=await choices(prepare(m,A));
  const named=await prepare(m,{...A,replacement:next.find(o=>o.label==='Reserved').token});
  assert.deepEqual(summary(named),[reserved.id,8,false]);
});
test('expired consent is not an authority and versions never wrap',async t=>{
  const {manager,prepare}=await fixture(t,[{...slot,available:false,version:254}]); const m=manager();
  const [{token}]=await choices(prepare(m));
  const target={...A,replacement:token};
  const now=Date.now();t.mock.method(Date,'now',()=>now+24*3600*1000);
  await assert.rejects(prepare(m,target),error(409,'stale_replacement'));
  t.mock.restoreAll();const last=await prepare(m,target);assert.equal(last.version,255);await install(last);
  assert.equal((await prepare(m)).known,true);
  await assert.rejects(prepare(m,{...A,sha256:'f'.repeat(64)}),error(409));
  await assert.rejects(prepare(m,B),e=>e.status===409 && !e.choices?.length);
});

test('only one competing plan may begin; failed selects stay pending across restarts',async t=>{
  const {prepare}=await fixture(t);const a=await prepare(),b=await prepare(undefined,B);
  await assert.rejects(a.complete(),error(409));
  const results=await Promise.allSettled([a.begin(),b.begin()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  const [winner,loser,request]=results[0].status==='fulfilled'?[a,b,A]:[b,a,B];
  await assert.rejects(loser.complete(),error(409));
  await assert.rejects(winner.begin(),error(409));
  for(const req of [A,B]) await assert.rejects(prepare(undefined,req),error(409,'slot_pending'));
  await winner.complete();await assert.rejects(winner.complete(),error(409));
  await assert.rejects(loser.begin(),error(409));
  const cached=await prepare(undefined,request);assert.equal(cached.known,true);
  await cached.begin();await assert.rejects(prepare(undefined,request),error(409,'slot_pending'));
});
test('parseable drift, corrupted or missing initialized ledger, and abandoned locks fail closed',async t=>{
  const {dir,prepare}=await fixture(t);await install(await prepare());
  const file=path.join(dir,'studio-slots','ledger.json'), raw=await fs.readFile(file,'utf8');
  const p=await prepare();await fs.writeFile(file,raw+' ');await assert.rejects(p.begin(),error(409));
  for(const bad of ['{}','garbage','[]']) { await fs.writeFile(file,bad);await assert.rejects(prepare(),error(503)); }
  await fs.unlink(file);await assert.rejects(prepare(),error(503));
  await fs.writeFile(file,raw);
  const next=await prepare();await fs.mkdir(path.join(dir,'.studio-slots.lock'));
  await assert.rejects(next.begin(),error(409));
  assert.equal(await fs.readFile(file,'utf8'),raw);
});
test('a prepared plan rechecks mutable authority, MAC and token expiry before begin',async t=>{
  const {dir,createSlotManager}=await fixture(t);
  const opts={pool:JSON.stringify([{...slot,version:2,available:false}])};
  const m=createSlotManager(dir,opts),prep=req=>m.prepare(req,factory);
  const [{token}]=await choices(prep(A));const withToken={...A,replacement:token};
  const plan=await prep(withToken);
  const original=opts.pool;opts.pool=JSON.stringify([{...slot,version:2,available:false,macAddress:'02:00:00:00:AA:22'}]);
  await assert.rejects(plan.begin(),error(409));await assert.rejects(prep(withToken),error(409));
  opts.pool=original;const fresh=await prep(withToken);const now=Date.now();
  t.mock.method(Date,'now',()=>now+3600000);await assert.rejects(fresh.begin(),error(409));
});

test('removing a pool row does not convert its receipt into legacy authority',async t=>{
  const other={...slot,id:slot.id+1,label:'Fresh'};
  const {prepare,manager}=await fixture(t);await install(await prepare());
  const stolen=JSON.stringify([{ip,id:slot.id,version:1,sha256:B.sha256}]);
  await assert.rejects(prepare(manager([other]),B,stolen),error(503,'invalid_bindings'));
});
test('two different cubes may use the same numeric slot; pending completion preserves both',async t=>{
  const other={...slot,ip:'10.255.255.242',macAddress:'02:00:00:00:AA:22'};
  const {prepare}=await fixture(t,[slot,other]);const b={...A,ip:other.ip};
  const aPlan=await prepare();await aPlan.begin();const bPlan=await prepare(undefined,b);
  assert.equal(bPlan.macAddress,other.macAddress);await install(bPlan);await aPlan.complete();
  for(const req of [A,b]) assert.deepEqual(summary(await prepare(undefined,req)),[slot.id,1,true]);
});
test('a named takeover cannot rely on indistinguishable display labels',async t=>{
  const other={...slot,id:slot.id+1,label:'Alternative'};
  const {prepare,manager}=await fixture(t,[slot,other]);const m=manager();
  await install(await prepare(m));await install(await prepare(m,{...B,title:A.title}));
  const opts=await choices(prepare(m,{...A,sceneId:randomUUID()}));
  assert.equal(new Set(opts.map(o=>o.label)).size,2);
  assert.ok(opts.some(o=>o.label.includes(slot.label)) && opts.some(o=>o.label.includes(other.label)));
});

test('never ignore a caller-supplied native identity or malformed factory key',async t=>{
  const {manager}=await fixture(t);const m=manager();
  for(const extra of [{id:9},{version:2},{macAddress},{known:true}])
    await assert.rejects(m.prepare({...A,...extra},factory),error(400));
  for(const malformed of [null,new Map([[String(slot.id),{id:slot.id}]]),new Map([[1,{id:slot.id}]])])
    await assert.rejects(m.prepare(A,malformed),error(503,'factory_integrity'));
});
