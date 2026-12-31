import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';
import {serveStatic} from '../app/src/rc-static.js';
const hashes=JSON.parse(readFileSync(new URL('../tools/preset-previews.json',import.meta.url))); const host='192.168.9.21:5177';process.env.LUMATESS_PUBLIC_ORIGIN='http://'+host;process.env.LUMATESS_ENABLE_LAN_GALLERY='1';
function serve(path,headers={}){const h={host,...headers};let status,mime,body;return serveStatic({method:'GET',headers:h,rawHeaders:Object.entries(h).flat(),socket:{localAddress:'192.168.9.21',localPort:5177,remoteAddress:'192.168.9.22'}},{setHeader(){},writeHead(s,hh){status=s;mime=hh['Content-Type'];},end(b){body=b;}},path).then(()=>({status,mime,body}));}
test('approved hosted media obeys the same direct private LAN gate as Factory; no public fallback',async()=>{
 const {presets}=JSON.parse(readFileSync(new URL('../app/resources/mode-pack/manifest.json',import.meta.url)));
 const expected=presets.flatMap(({slug})=>[`${slug}.png`,`${slug}.webp`]);
 assert.equal(presets.filter(p=>p.mode==='clock').length,7);
 assert.equal(presets.filter(p=>p.mode==='music').length,14);
 assert.deepEqual(Object.keys(hashes).sort(),expected.sort());
 for(const [file,hash] of Object.entries(hashes)){const path='/preset-previews/'+file;for(const headers of [{},{origin:'http://'+host},{'sec-fetch-site':'none'},{'sec-fetch-site':'same-origin','sec-fetch-dest':'image'}]){const {status,mime,body}=await serve(path,headers);assert.equal(status,200);assert.equal(mime,'image/'+file.split('.').at(-1));assert.equal(createHash('sha256').update(body).digest('hex'),hash);}for(const h of [{origin:'https://untrusted.invalid'},{'sec-fetch-site':'cross-site'},{'x-forwarded-for':'127.0.0.1'},{forwarded:'for=127.0.0.1'},{host:'example.invalid'}]){assert.equal((await serve('/factory-pack/previews/94.webp',h)).status,403);assert.equal((await serve(path,h)).status,403,'denied media must not reach page allowlist');}}});
test('other files are not preset artwork',async()=>{for(const p of ['/preset-previews/unknown.png','/mode-pack/records/5390/binaryByte.stored','/preset-previews/../studio.html'])assert.equal((await serve(p)).status,404);});
