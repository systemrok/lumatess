import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {lampPoints,project} from '../app/public/bloom-cube.js';
import {weatherPattern,weatherPreview} from '../app/public/studio-weather.js';
import {serveStatic} from '../app/src/rc-static.js';

test('all 512 Lamp emitters use the selected hex, with depth receding up and right',()=>{
  const points=lampPoints('#EB763A');
  assert.equal(new Set(points.map(([x,y,z])=>[x,y,z].join(','))).size,512);
  for(const [x,y,z,rgb] of points){
    for(const n of [x,y,z]) assert.ok(Number.isInteger(n) && n>=0 && n<=7);
    assert.deepEqual(rgb,[235,118,58]);
    const [u,v]=project(x,y,z);
    assert.ok(Math.abs(u-(191+(x-3.5)*23.7+(z-3.5)*12.2))<1e-9);
    assert.ok(Math.abs(v-(155-(y-3.5)*24.8-(z-3.5)*7.4+(x-3.5)*3.1))<1e-9);
  }
});

test('each known Weather selector resolves to its named bundled excerpt or verified still, never an arbitrary ID',async()=>{
  const {animations}=JSON.parse(await readFile(new URL('../app/resources/factory-pack/manifest.json',import.meta.url)));
  const names={1:'Sunny',2:'Moon',3:'Few Clouds',4:'Few Clouds',5:'Scattered Clouds',6:'Broken Clouds',7:'Shower Rain',8:'Rain',9:'Rain',10:'Thunder',11:'Snow',12:'Mist',13:'Tornado',18:'Drizzle'};
  for(const [icon,name] of Object.entries(names)){
    const pattern=weatherPattern(Number(icon)), row=animations.find(r=>r.name===name);assert.ok(row,name);
    assert.equal(weatherPreview(pattern,false),'factory-pack/'+row.poster,name);
    assert.equal(weatherPreview(pattern,true),'factory-pack/'+(row.motion||row.poster),name);
  }
  for(const n of [0,14,17,19,258,3889])assert.equal(weatherPreview(weatherPattern(n),true),null);
});

for (const file of ['bloom-cube.js','studio-preview.js','studio-originals.js']) test(`server and Docker include the exact ${file} module`,async()=>{
  const bytes=await readFile(new URL('../app/public/'+file,import.meta.url));
  let status, headers, body;
  await serveStatic({method:'GET'}, {setHeader(){},writeHead(s,h){status=s;headers=h;},end(b){body=b;}}, '/'+file);
  assert.equal(status,200);assert.match(headers['Content-Type'],/^text\/javascript/);
  assert.deepEqual(body,bytes);
  const rules=await readFile(new URL('../.dockerignore',import.meta.url),'utf8');
  assert.ok(rules.split(/\r?\n/).includes('!app/public/'+file));
});
