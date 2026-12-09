// Real local HTTP boundary. No device, paid provider or production data used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const data=await mkdtemp(path.join(tmpdir(),'lumatess-studio-http-'));
const env = {...process.env,TITTLE_DATA_DIR:data,PORT:'0',LUMATESS_HOST:'127.0.0.1',LUMATESS_PUBLIC_ORIGIN:'',LUMATESS_MODEL_URL:'',LUMATESS_MODEL:'',LUMATESS_MODEL_KEY:''};
const child=spawn(process.execPath,['app/src/server.js'],{cwd:new URL('..',import.meta.url),env,stdio:['ignore','pipe','pipe']});
const ended=once(child,'exit');
try {
  const url=await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('server did not report bound port')),6000);child.stdout.on('data',b=>{const m=String(b).match(/http:\/\/[^:]+:(\d+)/);if(m){clearTimeout(t);resolve('http://127.0.0.1:'+m[1]);}});child.once('exit',()=>{clearTimeout(t);reject(Error('server exited'));});});
  const status=await fetch(url+'/api/studio/model');assert.equal(status.status,200,'model status should exist without a provider');assert.equal((await status.json()).configured,false);
  const home=await fetch(url+'/');assert.equal(home.status,200);assert.match(await home.text(),/studio\.js/i);
  for(const route of ['/classic.html','/app.js','/styles.css','/studio-library.js','/api/emulation-coverage','/api/downloaded-animations','/api/studio/pairing','/data/studio-settings.json','/.git/config']) assert.equal((await fetch(url+route)).status,404,route);
  const post=(p,b,headers={})=>fetch(url+p,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(b)});
  assert.equal((await post('/api/studio/revise',{prompt:'x',source:'x'},{Origin:'https://unrelated.invalid'})).status,403);
  assert.equal((await post('/api/studio/build',{}, {'Content-Type':'text/plain'})).status,415);
  assert.equal((await post('/api/studio/build',{source:'??'})).status,400);
  const source='# stationary amber light\ntitle Amber\nloop 1\ntick 200\npoint 3 1 2 224 97 10';
  const build=await post('/api/studio/build',{source});assert.equal(build.status,200,build.statusText);assert.equal(build.headers.get('content-type'),'application/octet-stream');assert.ok((await build.arrayBuffer()).byteLength>0);
  assert.equal((await post('/api/studio/revise',{source,prompt:'cooler window'})).status,503);
  console.log('Lumatess HTTP: real home, unconfigured model, read-only build export and request guards passed.');
} finally {child.kill();await ended;await rm(data,{recursive:true,force:true});}
