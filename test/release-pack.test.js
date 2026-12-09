import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const pack=new URL('../app/resources/factory-pack/',import.meta.url);
test('release includes every original and every approved preview with the expected bytes and no other pack files', async()=>{
 const manifest=JSON.parse(await readFile(new URL('manifest.json',pack),'utf8'));
 const notice='Factory animations copyright 2016 SPIN-R Ltd.';
 assert.equal(manifest.copyright,notice);assert.equal((await readFile(new URL('NOTICE.txt',pack),'utf8')).trimEnd(),notice);
 assert.equal(new Set(manifest.animations.map(r=>r.id)).size,138);assert.equal(manifest.animations.length,138);
 const expected=['manifest.json','NOTICE.txt'];const counts={original:0,poster:0,motion:0};
 for(const row of manifest.animations){for(const [field,digest] of [['original','sha256'],['poster','posterSha256'],['motion','motionSha256']]){
  const p=row[field];if(!p){assert.notEqual(field,'original');continue;}counts[field]++;const valid=field==='original'?[`originals/${row.id}.bin`,`originals/${row.id}.frames.json`]:[field==='motion'?`previews/${row.id}-excerpt.webp`:`previews/${row.id}.webp`];assert.ok(valid.includes(p));
  const bytes=await readFile(new URL(p,pack));assert.equal(createHash('sha256').update(bytes).digest('hex'),row[digest],p);expected.push(p);
 }}
 assert.deepEqual(counts,{original:138,poster:137,motion:134});
 const files=await readdir(pack,{recursive:true,withFileTypes:true});
 const {relative,join}=await import('node:path');const {fileURLToPath}=await import('node:url');
 assert.deepEqual(files.filter(f=>!f.isDirectory()).map(f=>relative(fileURLToPath(pack),join(f.parentPath,f.name)).replaceAll('\\','/')).sort(),expected.sort());
});
