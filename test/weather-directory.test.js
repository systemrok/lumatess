// Independent reader: verify every page and searchable key against the RC8 input.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gunzipSync,inflateSync} from 'node:zlib';
const source=readFileSync(new URL('../app/resources/weather/cities.gz',import.meta.url));
assert.equal(createHash('sha256').update(source).digest('hex'),'c5867a1ba1da7bf7cf0525aa7a1d9ce455349f221da5e79529f3b8d36d6b9538');
const rows=JSON.parse(gunzipSync(source));
const fold=s=>s.normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/ß/g,'ss');
const asset=new URL('../app/resources/weather/cities.idx',import.meta.url);

test('paged directory reproduces every row, id and searchable field in original order',()=>{
  const b=readFileSync(asset);
  assert.equal(b.toString('ascii',0,4),'LCI1');
  assert.equal(b.readUInt32BE(4),209579);
  assert.ok(b.length<7_000_000);
  let pos=8;
  function block(){
    const size=b.readUInt32BE(pos);pos+=4;
    const bytes=inflateSync(b.subarray(pos,pos+size),{maxOutputLength:8*1024*1024});pos+=size;
    return bytes;
  }
  const keys=block();let at=0;
  for(let first=0;first<rows.length;first+=256){
    const page=JSON.parse(block());assert.deepEqual(page,rows.slice(first,first+256));
    for(const [id,name,state,country] of page){
      const n=keys[at++],key=keys.toString('utf8',at,at+n);at+=n;
      assert.equal(fold(key),fold(`${name}\0${state} ${country} ${id}`));
    }
  }
  assert.equal(at,keys.length);assert.equal(pos,b.length);
});

import {createHook} from 'node:async_hooks';
import {Worker} from 'node:worker_threads';
import {once} from 'node:events';
import {mkdtempSync,copyFileSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

test('Docker can resolve the worker and runtime index without shipping the gzip',()=>{
  const rules=readFileSync(new URL('../.dockerignore',import.meta.url),'utf8').split(/\r?\n/);
  assert.equal(rules.find(line=>line && !line.startsWith('#')),'**');
  for(const file of ['app/src/weather-directory.js','app/resources/weather/cities.idx'])assert.ok(rules.includes('!'+file));
  assert.ok(!rules.includes('!app/resources/weather/cities.gz'));
  const docker=readFileSync(new URL('../deploy/Dockerfile',import.meta.url),'utf8');
  for(const dir of ['app/src/','app/resources/weather/'])assert.ok(docker.includes(`COPY ${dir} ./${dir}`));
});

test('search runs off the host thread with no eager worker and exact RC8 ranking',async t=>{
  let workers=0;
  const hook=createHook({init(_id,type){if(type==='WORKER')workers++;}}).enable();
  t.after(()=>hook.disable());
  const {weatherCities}=await import('../app/src/studio-weather.js');
  await assert.rejects(weatherCities('start=-1'),{code:'invalid_request'});
  assert.equal(workers,0);
  const keys=rows.map(r=>fold(r.slice(0,4).join(' ')));
  function reference(q,start){
    const terms=fold(q).trim().split(/\s+/),phrase=terms.join(' '),ranks=[[],[],[]];
    for(let i=0;i<rows.length;i++){
      const r=rows[i];
      if(!phrase || (/^(0|[1-9]\d*)$/.test(phrase) ? String(r[0])===phrase : terms.every(t=>keys[i].includes(t)))){
        const name=fold(r[1]);ranks[!phrase||name===phrase?0:name.startsWith(phrase)?1:2].push(r);
      }
    }
    const all=ranks.flat();return {total:all.length,rows:all.slice(start,start+40)};
  }
  const cases=[['Seattle',0],['London',0],[' São  Paulo BR ',0],['5809844',1],['a',152040],['san',40],
    ['春',0],['straße',0],['BR São',0],['102908597',0],['000',0],['',209560],['new york',0],['Å',40],['zzz unknown',0]];
  const jobs=cases.map(([q,start])=>weatherCities(new URLSearchParams({q,start}).toString()));
  const results=await Promise.all(jobs);
  assert.equal(workers,1);
  cases.forEach(([q,start],i)=>assert.deepEqual(results[i],reference(q,start),q));
  const source=readFileSync(new URL('../app/src/studio-weather.js',import.meta.url),'utf8');
  assert.match(source,/new Worker\(/);
  assert.doesNotMatch(source,/gunzip|inflateSync|\.map\(r=>fold/);
});

test('a corrupted directory cannot authorize a city or poison retry',async t=>{
  const temp=mkdtempSync(join(tmpdir(),'city-test-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const file=join(temp,'resources','weather','cities.idx');
  mkdirSync(join(temp,'resources','weather'),{recursive:true});mkdirSync(join(temp,'src'));
  writeFileSync(join(temp,'package.json'),'{"type":"module"}');
  const url=pathToFileURL(join(temp,'src','weather-directory.js'));
  copyFileSync(new URL('../app/src/weather-directory.js',import.meta.url),url);
  const data=readFileSync(asset);data[data.length-1]^=1;writeFileSync(file,data);
  const worker=new Worker(url);t.after(()=>worker.terminate());
  worker.postMessage({id:1,terms:['5809844'],offset:0});
  assert.deepEqual(await once(worker,'message'),[{id:1,error:true}]);
  copyFileSync(asset,file);
  worker.postMessage({id:2,terms:['5809844'],offset:0});
  const [answer]=await once(worker,'message');
  assert.equal(answer.id,2);assert.equal(answer.result.rows[0][1],'Seattle');
});
