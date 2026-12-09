import test from 'node:test';
import assert from 'node:assert/strict';
import {serveStatic} from '../app/src/rc-static.js';

const host='192.168.12.10:5177', base=`http://${host}`;
async function get(key,headers={},remoteAddress='192.168.12.90',method='GET') {
  headers={host,...headers};
  const req={method,headers,rawHeaders:Object.entries(headers).flat(),socket:{remoteAddress,localAddress:'192.168.12.10',localPort:5177}};
  const res={setHeader(){},writeHead(code){this.code=code;},end(data){this.data=data;}};
  await serveStatic(req,res,'/factory-pack/'+key);return res;
}
test('opted-in direct LAN clients can render the Factory gallery, not download device payloads',async t=>{
  const keys=['LUMATESS_PUBLIC_ORIGIN','LUMATESS_ENABLE_LAN_GALLERY'];const before=keys.map(k=>process.env[k]);
  t.after(()=>keys.forEach((k,i)=>{if(before[i]===undefined)delete process.env[k];else process.env[k]=before[i];}));
  process.env.LUMATESS_PUBLIC_ORIGIN=base;delete process.env.LUMATESS_ENABLE_LAN_GALLERY;
  assert.equal((await get('manifest.json')).code,403);process.env.LUMATESS_ENABLE_LAN_GALLERY='1';
  const manifest=await get('manifest.json');assert.equal(manifest.code,200);const row=JSON.parse(manifest.data).animations.find(r=>r.poster&&r.motion&&r.original);
  for(const key of [row.poster,row.motion])assert.equal((await get(key,{origin:base})).code,200);
  assert.equal((await get(row.original)).code,403);assert.equal((await get('previews/not-catalogued.webp')).code,404);
  for(const headers of [{host:'other:5177'},{origin:'http://other'},{'sec-fetch-site':'cross-site'},{forwarded:'for=elsewhere'}])assert.equal((await get('manifest.json',headers)).code,403);
  assert.equal((await get('manifest.json',{},'203.0.113.9')).code,403);assert.equal((await get('manifest.json',{},undefined,'POST')).code,405);
});
