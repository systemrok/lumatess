// First launch serves bundled resources, independent of user data and cloud catalog.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const data=await mkdtemp(path.join(tmpdir(),'lumatess-factory-'));
const server=spawn(process.execPath,['app/src/server.js'],{cwd:new URL('..',import.meta.url),env:{...process.env,TITTLE_DATA_DIR:data,PORT:'0',LUMATESS_HOST:'127.0.0.1'},stdio:['ignore','pipe','pipe']});
const ended=once(server,'exit');
try {
  const url=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('server startup timeout')),8000);server.stdout.on('data',b=>{const m=String(b).match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timer);resolve(m[0]);}});});
  const get=(p,init)=>fetch(`${url}/factory-pack/${p}`,init);
  const manifest=await (await get('manifest.json')).json();
  assert.equal(manifest.animations.length,138,'all factory originals available on first launch with empty user data');
  assert.equal((await get('listings.json')).status,404);
  const notice='Factory animations copyright 2016 SPIN-R Ltd.';
  assert.equal(manifest.copyright,notice);assert.equal((await (await get('NOTICE.txt')).text()).trimEnd(),notice);
  const virgo=manifest.animations.find(r=>r.id===94);
  assert.deepEqual(virgo.motionFrameDurationsMs,Array(64).fill(110));
  assert.equal(virgo.motionDurationMs,7040);
  assert.equal(virgo.motionSha256,'fbded3bcf4ef4a50941abad7eb67dbd8e6f632021ba27bbf5abdf92c5c01a115');
  for(const row of manifest.animations.filter(r=>r.motion)) {
    const b=Buffer.from(await (await get(row.motion)).arrayBuffer());
    let loops=[];for(let p=12;p+8<=b.length;){ const n=b.readUInt32LE(p+4);
      if(b.toString('ascii',p,p+4)==='ANIM'){assert.equal(n,6);loops.push(b.readUInt16LE(p+12));}
      p+=8+n+(n%2);
    }
    assert.deepEqual(loops,[0],`preview must loop indefinitely: ${row.id}`);
  }
  // Digest of the independently audited [catalog ID, ordered nominal holds] pairs.
  const timed=manifest.animations.filter(r=>r.timingRevision==='firmware-2.10-nominal-r1').sort((a,b)=>a.id-b.id);
  assert.equal(timed.length,115);
  assert.equal(createHash('sha256').update(JSON.stringify(timed.map(r=>[r.id,r.motionFrameDurationsMs]))).digest('hex'),'1e13e2cb52639a3ae76493d3dda35deb39a808486645369c1fb931f097be4ee8');
  const matrix=manifest.animations.find(r=>r.id===5305);
  assert.deepEqual(matrix.motionPages,Array.from({length:32},(_,i)=>i),'Matrix must play every presentation of the observed repeat in order');
  assert.equal(matrix.sha256,'efcfe5009224a1a6326ac072013ef4df7d98f6a09209cf7e10d3e24b63f7ad96');
  assert.match(matrix.basis,/display exposure/i);
  for (const entry of manifest.animations.filter(r=>r.id!==5305 && r.id!==4687)) {
    assert.equal(entry.previewRevision,'contiguous-v1',entry.name);
    const pages=entry.samplePages;assert.ok(pages.length>0 && pages.every((n,j)=>n===pages[0]+j),entry.name);
    if ([3229,3886,3887].includes(entry.id)) { assert.ok(!entry.motion,entry.name); continue; }
    const ms=entry.motionFrameDurationsMs;assert.equal(ms.length,entry.motionPages.length);
    assert.ok(entry.motionPages.includes(entry.posterPage),entry.name);assert.equal(ms.reduce((a,b)=>a+b,0),entry.motionDurationMs);
  }
  for (const id of [3886,3887]) assert.equal((await get(`previews/${id}-excerpt.webp`)).status,404);
  const row=manifest.animations.find(r=>r.id===2188);assert.ok(row);
  for(const [key,type] of [[row.original,'application/octet-stream'],[row.poster,'image/webp'],[row.motion,'image/webp'],['originals/94.frames.json','application/json']]){
    const r=await get(key);assert.equal(r.status,200,key);assert.equal(r.headers.get('content-type').split(';')[0],type);
    if(key===row.original)assert.equal(createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex'),row.sha256);
  }
  for(const key of ['private.json','originals/98.json','previews/97.svg','previews/97.webp%2f..%2fprivate.json','originals/404.bin'])assert.equal((await get(key)).status,404,key);
  assert.equal((await get('originals/97.bin',{method:'POST'})).status,405);
  assert.equal((await get('manifest.json',{headers:{Origin:'https://unrelated.invalid'}})).status,403);
  console.log('Factory pack: bundled originals and notice, preserved downloads, MIME, local read-only allowlist passed.');
} finally {server.kill();await ended;await rm(data,{recursive:true,force:true});}
