import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {request as httpRequest} from 'node:http';
import {createStudioServer} from '../app/src/server.js';
import {before,after} from 'node:test';
const server=createStudioServer();
before(()=>new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)));
after(()=>new Promise(resolve=>server.close(resolve)));

const approval = JSON.parse(await readFile(new URL('../tools/preset-previews.json',import.meta.url)));
async function request(file,method='GET') {
  return new Promise((resolve,reject)=>{
    httpRequest({host:'127.0.0.1',port:server.address().port,path:'/preset-previews/'+file,method},res=>{
      const parts=[];res.on('data',b=>parts.push(b));res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,data:Buffer.concat(parts)}));
    }).on('error',reject).end();
  });
}
test('all 42 gallery assets are served byte-exact with image MIME, and are the only Docker directory exceptions',async()=>{
  assert.equal(Object.keys(approval).length,42);
  for (const name of ['sound-terrain.png','sound-terrain.webp','shockwave.png','shockwave.webp']) assert.ok(approval[name],name);
  const prefix='!app/public/preset-previews/';
  const rules=(await readFile(new URL('../.dockerignore',import.meta.url),'utf8')).split(/\r?\n/);
  assert.deepEqual(rules.filter(r=>r.startsWith(prefix)&&r!==prefix).map(r=>r.slice(prefix.length)).sort(),Object.keys(approval).sort());
  for(const [file,hash] of Object.entries(approval)) {
    const {status,headers,data}=await request(file);assert.equal(status,200,file);
    assert.equal(headers['content-type'],'image/'+file.split('.').pop());
    assert.equal(createHash('sha256').update(data).digest('hex'),hash,file);
  }
});
test('preview URL is read-only and never an arbitrary file mount',async()=>{
  for(const key of ['unapproved.webp','lifting.jpg','lifting.png/extra','../studio.html','%2e%2e/studio.html','manifest.json','binaryByte.stored']) assert.equal((await request(key)).status,404,key);
  assert.equal((await request('lifting.png','POST')).status,405);
});
