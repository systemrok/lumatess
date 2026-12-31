import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { buildScene } from '../app/src/studio-build.js';

const source = 'title Amber\nloop 1\ntick 20\npoint 0 0 0 255 128 0';
const ip = '192.168.1.42'; // Never contacted: valid targets only with an injected peer.
const hash = b => createHash('sha256').update(b).digest('hex');
const resource = p => readFile(new URL('../app/resources/factory-pack/'+p,import.meta.url));

test('real server route rejects unauthorized origins, methods, bodies and targets before transport', async t => {
  const child = spawn(process.execPath,['app/src/server.js'],{cwd:new URL('..',import.meta.url),env:{...process.env,
    PORT:'0', LUMATESS_HOST:'127.0.0.1', LUMATESS_PUBLIC_ORIGIN:'http://remote.invalid', LUMATESS_STUDIO_SCENE_BINDINGS:''},stdio:['ignore','pipe','pipe']});
  const ended = once(child,'exit'); t.after(async()=>{child.kill();await ended;});
  const root = await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('server startup timed out')),6000);
    child.stdout.on('data',b=>{const m=String(b).match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timer);resolve(m[0]);}});
  });
  const url=root+'/api/studio/device/play';
  const post=(body,headers={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Origin:root,...headers},body});
  const json=b=>JSON.stringify(b);
  assert.equal((await fetch(url)).status,405);
  assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
  assert.equal((await post('{}',{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await post('{}',{Origin:'http://remote.invalid'})).status,403);
  assert.equal((await post('{}',{'X-Forwarded-For':ip})).status,403);
  assert.equal((await post('{}',{'Content-Type':'text/plain'})).status,415);
  assert.equal((await post('x'.repeat(100000))).status,413);
  assert.equal((await post('!')).status,400);
  for (const body of [null,{ip,id:'94'},{ip,id:94,port:9999},{ip,id:94,source},{ip,bytes:'00'},{ip,path:'originals/94.bin'},
    ...['127.0.0.1','::1','8.8.8.8','172.32.0.1','169.254.1.2','010.1.2.3','localhost','192.168.1.1:9999'].map(ip=>({ip,id:94}))]) {
    assert.equal((await post(json(body))).status,400,JSON.stringify(body));
  }
  assert.equal((await post(json({ip,id:999999}))).status,404);
  assert.equal((await post(json({ip,source:'not a scene'}))).status,422);
  const r=await post(json({ip,source})); assert.equal(r.status,409); const body=await r.json(); assert.equal(body.code,'scene_unbound'); assert.match(body.error,/this device/);
});
test('proxied playback needs explicit opt-in and an exact configured Host and Origin', async t => {
  const {createStudioServer} = await import('../app/src/server.js');
  const {request} = await import('node:http');
  const origin='http://fixture.home.arpa', host='fixture.home.arpa';

  const saved = [process.env.LUMATESS_PUBLIC_ORIGIN,process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK];
  t.after(()=>{for(const [i,k] of ['LUMATESS_PUBLIC_ORIGIN','LUMATESS_ENABLE_ORIGIN_PLAYBACK'].entries()) {
    if(saved[i]===undefined) delete process.env[k]; else process.env[k]=saved[i];
  }});
  process.env.LUMATESS_PUBLIC_ORIGIN=origin; delete process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK;
  const server=createStudioServer(); server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const send=(headers,path='/api/studio/device/play')=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:server.address().port,path,method:'POST',headers:{'Content-Type':'application/json',...headers}},res=>{
      let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve([res.statusCode,JSON.parse(body)]));
    });req.on('error',reject);req.end('{}'); // No target, no device I/O possible.
  });
  const good={Host:host,Origin:origin,'X-Forwarded-For':'192.168.1.2'};
  assert.equal((await send(good))[0],403);
  process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK='1';
  const [code,result]=await send(good); assert.equal(code,400); assert.equal(result.code,'invalid_request');
  for(const headers of [{Host:host},{...good,Origin:'https://fixture.home.arpa'},{...good,Host:'other.invalid'},
    {...good,'Sec-Fetch-Site':'cross-site'},{Host:'other.invalid',Origin:origin,'X-Forwarded-Host':host}])
    assert.equal((await send(headers))[0],403);
  assert.equal((await send(good,'/api/studio/settings'))[0],403);
});
const { createPlayer } = await import('../app/src/studio-device-play.js');
const status = Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');
const needData = Buffer.from('00002001010d0a','hex'), cached = Buffer.from('000020000d0a','hex');
function fixture(respond, options={}) {
  const sent=[];
  const exchange=async (host,port,p,ms)=>{
    assert.equal(host,ip);assert.equal(port,9999);assert.ok(ms>0 && ms<=15000);sent.push(Buffer.from(p));
    const reply=await respond?.(p,sent);if(reply) return reply;
    return p[0]===0x60 ? status : p[0]===0x20 ? needData : Buffer.from([p[3],p[4],p[0],0,13,10]);
  };
  return {sent,play:createPlayer({...options,exchange})};
}
function uploaded(sent,opcode,version,id,frames,interval) {
  assert.equal(sent[0].toString('hex'),'6001000d0a');
  assert.equal(sent[1].toString('hex'),`20${frames.toString(16).padStart(4,'0')}${interval.toString(16).padStart(2,'0')}${id.toString(16).padStart(8,'0')}${version.toString(16).padStart(2,'0')}b40000000000000d0a`);
  const uploads=sent.slice(2);
  for (const [i,p] of uploads.entries()) {
    assert.equal(p[0],opcode);assert.equal(p.readUInt16BE(1),uploads.length);assert.equal(p.readUInt16BE(3),i);
    assert.equal(p.readUInt16BE(5),p.length-10);assert.equal(p.subarray(-2).toString('hex'),'0d0a');
    if(i!==uploads.length-1) assert.equal(p.length,522);
  }
  const data=Buffer.concat(uploads.map(p=>p.subarray(7,-3)));
  const sum=b=>b.reduce((a,v)=>(a+v)&255,0);
  for (const p of uploads) assert.equal(p.at(-3),sum(opcode===0x25?data:p.subarray(7,-3)));
  return data;
}
test('Factory brightness is the selection byte; invalid levels cannot reach transport',async()=>{
  const {play,sent}=fixture(p=>p[0]===0x20?cached:null);
  for(const brightness of [0,67,255]){
    const receipt=await play({ip,id:5972,brightness,cacheOnly:true});
    assert.equal(receipt.id,5972);assert.equal(sent.at(-1)[9],brightness);
  }
  sent.length=0;
  for(const brightness of [null,-1,256,'70',0.5])await assert.rejects(play({ip,id:5972,brightness}),{code:'invalid_request'});
  assert.deepEqual(sent,[]);
});
test('cache-only animation resume sends selection once and never uploads',async()=>{
  for(const ack of [cached,needData]){
    const {play,sent}=fixture(p=>p[0]===0x20?ack:null);
    const resume=play({ip,id:5972,cacheOnly:true});
    if(ack===cached)assert.equal((await resume).outcome,'selected-cached');
    else await assert.rejects(resume,{code:'data_required'});
    assert.deepEqual(sent.map(p=>p[0]),[0x60,0x20]);
  }
});
test('Factory binary: ordered verified original, not a preview, no post-upload restart',async()=>{
  const {play,sent}=fixture();const result=await play({ip,id:5972});
  const data=uploaded(sent,0x24,5,5972,1,255);
  assert.deepEqual(data,await resource('originals/5972.bin'));
  assert.deepEqual(result,{ok:true,kind:'factory-binary',outcome:'uploaded',id:5972,version:5,firmware:'2.10',
    sha256:hash(data),uploadBytes:data.length,uploadPackets:sent.length-2});
});
test('all 12 official constellations round-trip every sparse frame using Android compressed-frame format',async()=>{
  const rows=JSON.parse(await resource('manifest.json')).animations.filter(r=>r.groupId===3);
  assert.equal(rows.length,12);
  for(const row of rows) {
    const {play,sent}=fixture();const result=await play({ip,id:row.id});
    assert.equal(result.kind,'factory-frames');assert.equal(result.sha256,row.sha256);
    const data=uploaded(sent,0x25,row.version,row.id,row.frameCount,row.timeInterval);
    let at=0;
    for(const frame of JSON.parse(await resource(row.original))) {
      const page=[]; const marker=data[at++];
      while(page.length<1536) {
        assert.ok(at<data.length);const value=data[at++];
        if(value!==marker) {page.push(value);continue;}
        let run=data[at++];
        if(run<3) {page.push(...Array(run+1).fill(marker));continue;}
        if(run&128) run=((run&127)<<8)|data[at++];
        page.push(...Array(run+1).fill(data[at++]));
      }
      assert.equal(data.readUInt32BE(at),0xffffffff);at+=4;
      const expected=Buffer.alloc(1536);for(const {index,red,green,blue} of frame.pixels) expected.set([red,green,blue],3*index);
      assert.deepEqual(Buffer.from(page),expected,`${row.name} frame ${frame.order}`);
    }
    assert.equal(at,data.length);assert.equal(result.uploadBytes,data.length);
  }
});
test('authored scenes compile to native bytes only for a target- and digest-bound slot/version',async()=>{
  // Simulated owner-provisioned slot on a synthetic peer, NOT a real default or recommendation.
  const b={ip,sha256:hash(buildScene(source)),id:123456,version:72};
  const f=fixture(undefined,{bindings:JSON.stringify([b])});
  const r=await f.play({ip,source}); assert.equal(r.kind,'scene');assert.equal(r.sha256,b.sha256);
  assert.deepEqual(uploaded(f.sent,0x24,b.version,b.id,1,255),buildScene(source));
  for(const [bindings,code] of [[[{...b,ip:'10.0.0.3'}],'scene_unbound'],[[{...b,sha256:'0'.repeat(64)}],'scene_unbound'],
    [[{...b,id:5972}],'invalid_bindings'],[[b,{...b,sha256:'0'.repeat(64)}],'invalid_bindings'],[[{...b,version:'2'}],'invalid_bindings']]) {
    const testPeer=fixture(undefined,{bindings:JSON.stringify(bindings)});
    await assert.rejects(testPeer.play({ip,source}),{code});assert.equal(testPeer.sent.length,0);
  }
});

test('no re-upload on cache hit: acknowledge only cached Factory selection, reject unknown authored bytes',async()=>{
  const peer=fixture(p=>p[0]===0x20?cached:null);
  const res=await peer.play({ip,id:5305});assert.equal(res.outcome,'selected-cached');assert.equal(res.uploadPackets,0);assert.equal(res.uploadBytes,0);
  assert.deepEqual(peer.sent.map(p=>p[0]),[0x60,0x20]);
  const bindings=JSON.stringify([{ip,id:123456,version:1,sha256:hash(buildScene(source))}]);
  let select=cached;
  const other=fixture(p=>p[0]===0x20?select:null,{bindings});
  await assert.rejects(other.play({ip,source}),{code:'unverified_cache'});
  select=needData;await other.play({ip,source});select=cached;
  assert.equal((await other.play({ip,source})).outcome,'selected-cached');
});

test('playback reports the actual firmware and relies on protocol replies, not a version list',async()=>{
  for(const [major,minor] of [[2,1],[2,5],[2,10],[3,17]]) {
    const actual=Buffer.from(status); actual[1]=major; actual[2]=minor;
    const f=fixture(p=>p[0]===0x60?actual:null);
    const result=await f.play({ip,id:5972});assert.equal(result.firmware,`${major}.${minor}`);
    assert.equal(result.outcome,'uploaded');assert.equal(f.sent.length,2+result.uploadPackets);
  }
});
test('malformed status, command, packet index and NACK all stop without retry',async()=>{
  const other=Buffer.from(status); other[0]=0x61;
  const badName=Buffer.from(status); badName[6]=0xff;
  for(const [stage,bytes,code] of [[1,other,'invalid_reply'],[1,badName,'invalid_reply'],[1,Buffer.from('60020a00010141000d0a','hex'),'invalid_reply'],
    [1,Buffer.alloc(0),'invalid_reply'],[2,Buffer.from('00002000000d0a','hex'),'invalid_reply'],[2,needData.subarray(0,4),'invalid_reply'],
    [3,Buffer.from('000025000d0a','hex'),'invalid_reply'],[3,Buffer.from('000124000d0a','hex'),'invalid_reply'],
    [4,Buffer.from('000124010d0a','hex'),'invalid_reply']]) {
    const f=fixture((_p,sent)=>sent.length===stage?bytes:null);
    await assert.rejects(f.play({ip,id:5972}),{code}); assert.equal(f.sent.length,stage);
  }
});
test('overlapping play is refused, lock released after failure',async()=>{
  let release, notify; const started=new Promise(r=>{notify=r;});let gate=new Promise(r=>{release=r;});
  const f=fixture(async (p)=>{if(p[0]===0x60 && gate){notify(); await gate;gate=null;return Buffer.alloc(0);}});
  const first=f.play({ip,id:5972});await started;
  await assert.rejects(f.play({ip,id:94}),{code:'busy'});release();await assert.rejects(first,{code:'invalid_reply'});
  assert.equal((await f.play({ip,id:5972})).outcome,'uploaded');
});
test('isolated loopback TCP fixture: fragmented replies, exact native upload; no real target connection',async t=>{
  const net=await import('node:net');const {tcpExchange}=await import('../app/src/studio-device-play.js');
  const seen=[];
  const server=net.createServer(s=>{
    s.on('error',()=>{});let request=Buffer.alloc(0);
    s.on('data',chunk=>{
      request=Buffer.concat([request,chunk]);const cmd=request[0];
      const length=cmd===0x60?5:cmd===0x20?18:request.length>=7?request.readUInt16BE(5)+10:Infinity;
      if(request.length<length) return;
      seen.push(request);
      const response=cmd===0x60?status:cmd===0x20?needData:Buffer.from([request[3],request[4],cmd,0,13,10]);
      s.write(response.subarray(0,3));setTimeout(()=>s.end(response.subarray(3)),3);
    });
  });
  await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r)); t.after(()=>new Promise(r=>server.close(r)));
  const exchange=(...args)=>tcpExchange(...args,options=>{assert.deepEqual(options,{host:ip,port:9999,family:4});
    return net.createConnection({host:'127.0.0.1',port:server.address().port});});
  const play=createPlayer({exchange});const r=await play({ip,id:5972});
  assert.equal(r.uploadPackets,7);assert.deepEqual(uploaded(seen,0x24,5,5972,1,255),await resource('originals/5972.bin'));
});

test('altered metadata, path, digest or original bytes fail before any status query',async t=>{
  const fs=await import('node:fs/promises'), {tmpdir}=await import('node:os'), {join,sep}=await import('node:path'), {pathToFileURL}=await import('node:url');
  const root=await fs.mkdtemp(join(tmpdir(),'studio-play-test-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(join(root,'originals'));const pack=pathToFileURL(root+sep);
  const manifest=JSON.parse(await resource('manifest.json'));const row=manifest.animations.find(r=>r.id===5972);
  const mfile=join(root,'manifest.json'), original=await resource(row.original), file=join(root,row.original);
  await fs.writeFile(mfile,JSON.stringify(manifest));
  const f=fixture(undefined,{pack}),reject=()=>assert.rejects(f.play({ip,id:row.id}),{code:'factory_integrity'});
  for(const data of [original.subarray(1),Buffer.alloc(original.length)]) {await fs.writeFile(file,data);await reject();}
  await fs.writeFile(file,original);
  for(const changes of [{version:row.version+1},{original:'../anything.bin'},{sha256:'0'.repeat(64)},{groupId:3}]) {
    await fs.writeFile(mfile,JSON.stringify({...manifest,animations:manifest.animations.map(r=>r===row?{...r,...changes}:r)}));await reject();
  }
  assert.equal(f.sent.length,0);
});
test('all 126 native Factory records reconstruct to the bundled hash and catalog wire metadata',async()=>{
  const rows=JSON.parse(await resource('manifest.json')).animations.filter(r=>r.groupId!==3);
  assert.equal(rows.length,126);
  for(const row of rows) {
    const f=fixture();const r=await f.play({ip,id:row.id});
    const data=uploaded(f.sent,0x24,row.version,row.id,row.frameCount,Math.min(255,row.timeInterval));
    assert.equal(hash(data),row.sha256);assert.equal(r.uploadBytes,row.bytes);assert.equal(r.sha256,row.sha256);
  }
});

test('bounded TCP exchange rejects an oversized or silent peer',async t=>{
  const {tcpExchange}=await import('../app/src/studio-device-play.js');const net=await import('node:net');
  let silent=false;const sockets=new Set();const server=net.createServer(s=>{
    sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));s.on('data',()=>{if(!silent)s.end(Buffer.alloc(8));});
  });
  await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));
  t.after(()=>{for(const s of sockets)s.destroy();return new Promise(r=>server.close(r));});
  const connect=()=>net.createConnection({host:'127.0.0.1',port:server.address().port});
  await assert.rejects(tcpExchange(ip,9999,Buffer.from([0x20]),500,connect),{code:'invalid_reply'});
  silent=true;await assert.rejects(tcpExchange(ip,9999,Buffer.from([0x20]),50,connect),{code:'timeout'});
});







test('late connect callbacks cannot write selections or chunks, even before the timer fires', async t=>{
  const {tcpExchange}=await import('../app/src/studio-device-play.js');
  const {EventEmitter}=await import('node:events');
  let now=0;
  t.mock.method(performance,'now',()=>now);
  for(const command of [0x20,0x24,0x25,0x60]) for(const delay of [3499,3500,3501]) {
    let writes=0;
    const socket=Object.assign(new EventEmitter(),{
      destroy(){this.destroyed=true;},write(){writes++;this.emit('end');}
    });
    const result=tcpExchange(ip,9999,Buffer.from([command]),3500,()=>{
      now+=delay;queueMicrotask(()=>socket.emit('connect'));return socket;
    });
    if(delay<3500)await result;else await assert.rejects(result,{code:'timeout'});
    assert.equal(writes,delay<3500?1:0);assert.equal(socket.destroyed,true);
  }
});
