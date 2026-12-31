import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir, mkdtemp, cp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createStudioServer} from '../app/src/server.js';
import {createPlayer} from '../app/src/studio-device-play.js';
import {buildScene} from '../app/src/studio-build.js';
const slugs=['magnetic-sand','spiral-comet','prism-tide','neon-relay','snow-globe-at-midnight','pocket-loom','lighthouse-keeper','droplight'];
const root=new URL('../app/resources/originals/',import.meta.url),hash=b=>createHash('sha256').update(b).digest('hex');
const manifest=async()=>JSON.parse(await readFile(new URL('manifest.json',root)));
test('Spiral Comet ships the approved v7 animation under the existing title',async()=>{
 const row=(await manifest()).animations.find(r=>r.slug==='spiral-comet');
 assert.equal(row?.title,'Spiral Comet');
 assert.equal(row.bytes,3040);
 assert.equal(row.sha256,'378b11ed5cd51edb8076f2389bc0a365aa5f115fc429099bb0978e19058fd9d0');
});
test('Droplight is the approved eight-pattern binary, not the single-layout prototype',async()=>{
 const row=(await manifest()).animations.find(r=>r.slug==='droplight');
 assert.equal(row?.title,'Droplight');
 assert.equal(row.bytes,992);
 assert.equal(row.sha256,'b8ea7ca86a62f674f344a3de400a80e2e617f866a318fae6c6e8e9e1effd734c');
});
test('eight curated Originals ship with verified binaries, stills and loops; the editable Pocket Loom scene rebuilds exactly',async()=>{
 const {animations}=await manifest();assert.deepEqual(animations.map(r=>r.slug),slugs);assert.deepEqual((await readdir(root)).sort(),[...slugs,'manifest.json'].sort());assert.equal(new Set(animations.map(r=>r.sha256)).size,slugs.length);
 for(const r of animations){
  assert.ok(r.title && r.description);const dir=new URL(r.slug+'/',root);const bin=await readFile(new URL('animation.bin',dir));assert.equal(hash(bin),r.sha256);assert.equal(bin.length,r.bytes);assert.ok(bin.length<=4096);
  const names=['animation.bin','motion.webp','poster.webp'];if(r.slug==='pocket-loom'){names.push('source.scene');const source=await readFile(new URL('source.scene',dir),'utf8');assert.deepEqual(buildScene(source,{allowProgram:false}),bin);}
  assert.deepEqual((await readdir(dir)).sort(),names.sort());
  for(const [file,digest] of [['poster.webp',r.posterSha256],['motion.webp',r.motionSha256]]){const b=await readFile(new URL(file,dir));assert.equal(hash(b),digest);assert.equal(b.toString('ascii',8,12),'WEBP');assert.equal(b.includes('ANIM','ascii'),file==='motion.webp');}
 }
});
test('short Original titles keep their existing playback slugs',async()=>{
 const titles=new Map((await manifest()).animations.map(r=>[r.slug,r.title]));
 assert.equal(titles.get('snow-globe-at-midnight'),'Snow Globe');
 assert.equal(titles.get('lighthouse-keeper'),'Lighthouse');
});
test('Lighthouse projects the approved centered 96-phase loop in Dark-room bloom without changing its native revision',async()=>{
 const r=(await manifest()).animations.find(r=>r.slug==='lighthouse-keeper');
 assert.equal(r.motionSha256,'4ac3f09329aa61e1fc1c418450dda0c3c875d927a699a99545f5d13e31d78c75');
 assert.equal(r.sha256,'c2cc07d7f942739a87673bc6da0b841014fbf4e4bc58b465a98f83e574670ba9');
});
test('real server serves only gallery data and previews; browsing leaves the user library alone',async t=>{
 const server=createStudioServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base=`http://127.0.0.1:${server.address().port}/`;let res=await fetch(base+'originals/manifest.json');assert.equal(res.status,200);assert.equal((await res.json()).animations.length,slugs.length);
 for(const row of (await manifest()).animations){for(const type of ['motion','poster']){res=await fetch(`${base}originals/${row.slug}/${type}.webp`);assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),'image/webp');assert.equal(hash(Buffer.from(await res.arrayBuffer())),row[type+'Sha256']);}}
 for(const key of ['missing/poster.webp','droplight/animation.bin','pocket-loom/animation.bin','pocket-loom/source.scene','pocket-loom/evidence.json',...['stained-glass-star','sonar-garden','night-train'].flatMap(s=>[s+'/poster.webp',s+'/motion.webp'])])assert.equal((await fetch(base+'originals/'+key)).status,404);
});
test('Originals use only canonical, integrity-checked server bytes and the server-assigned slot, never archive IDs',async()=>{
 const {animations}=await manifest();const ip='192.168.1.42';let plans=[],sent=[];
 const f=createPlayer({bindings:'',verifyNeighbor:async()=>true,slots:{async prepare(q){plans.push(q);return {id:77001,version:2,known:false,macAddress:'02:00:00:00:00:42',async begin(){},async complete(){}};}},exchange:async(host,port,p)=>{sent.push(p);if(p[0]===0x60)return Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');if(p[0]===0x20){assert.equal(p.readUInt32BE(4),77001);return Buffer.from('00002001010d0a','hex');}return Buffer.from([p[3],p[4],p[0],0,13,10]);}});
 for(const a of animations){const r=await f({ip,originalSlug:a.slug});assert.equal(r.sha256,a.sha256);assert.equal(r.uploadBytes,a.bytes);assert.equal(plans.at(-1).title,a.title);assert.equal(plans.at(-1).revision,a.sha256);assert.match(plans.at(-1).sceneId,/^[0-9a-f-]{14}8[0-9a-f-]{21}$/);}
 assert.equal(new Set(plans.map(p=>p.sceneId)).size,slugs.length);const n=sent.length;
 for(const slug of ['night-train','sonar-garden','stained-glass-star']) await assert.rejects(f({ip,originalSlug:slug}),{code:'not_found'});
 for(const body of [{originalSlug:'unknown'},{originalSlug:'../pocket-loom'},{originalSlug:'pocket-loom',id:9001},{originalSlug:'pocket-loom',source:'x'}])await assert.rejects(f({ip,...body}));assert.equal(sent.length,n);
 const blocked=createPlayer({bindings:'',slots:{prepare(){throw Object.assign(Error(),{code:'original_id_conflict',status:409});}},exchange:()=>assert.fail('conflicting hardware command')});await assert.rejects(blocked({ip,originalSlug:'pocket-loom'}),{code:'original_id_conflict'});
});
test('edited manifest+payload cannot authorize an alternate Original',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'originals-pack-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));await cp(root,dir,{recursive:true});const m=await manifest(),a=m.animations[0],bad=Buffer.alloc(a.bytes,1);a.sha256=hash(bad);await writeFile(join(dir,a.slug,'animation.bin'),bad);await writeFile(join(dir,'manifest.json'),JSON.stringify(m));const f=createPlayer({originals:pathToFileURL(dir+'/'),slots:{prepare(){assert.fail('untrusted content');}},exchange:()=>assert.fail('device call')});await assert.rejects(f({ip:'192.168.1.42',originalSlug:a.slug}),{code:'originals_integrity'});
});
