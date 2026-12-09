import test from 'node:test';
import {existsSync} from 'node:fs';
// The source checkout includes this pack. An installation missing it must not send a preset.
const packPresent=existsSync(new URL('../app/resources/mode-pack/',import.meta.url));
const withPack=packPresent?test:test.skip;
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createStudioServer} from '../app/src/server.js';

const presets='lifting motion sand-min sand analog digital rotation glow illusion block ripple soundtrack sparks color-spectrum spectrum column heartbeat seesaw box'.split(' ');
const ip='192.168.9.21';
async function listen(t,server){
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));return server.address().port;
}
for(const desktopModes of [false,true])test(`private ${desktopModes?'desktop':'standalone'} default catalog is bundled and never serves record bytes`,async t=>{
  const api=createStudioServer({desktopModes,authorizeClient:desktopModes?()=>true:undefined});
  const origin='http://127.0.0.1:'+await listen(t,api);
  const catalog=await (await fetch(origin+'/api/studio/modes')).json();
  assert.deepEqual(catalog.presets,packPresent?presets:[]);assert.equal(catalog.policy,'bundled');
  for(const prefix of ['/mode-pack/','/resources/mode-pack/','/app/resources/mode-pack/'])
    assert.equal((await fetch(origin+prefix+'records/5684/binaryByte.stored')).status,404);
});

const local={year:2028,month:2,day:29,hour:23,minute:58,second:59};
const clock={ip,preset:'motion',brightness:44,local},music={ip,preset:'glow',intensity:44,sensitivity:53};
const status=Buffer.alloc(27);status.set([0x60,2,10]);status.write('SimCube',6);status.set([13,10],25);
const ack=p=>Buffer.from([p[3],p[4],0x24,0,13,10]);
// Redirect only the production connector to an ephemeral loopback port. The HTTP client
// cannot select a port, a path, an opcode, test transport, or replacement record bytes.
async function simulate(t,{body=music,desktop=false,selection='00004101010d0a',onChunk,statusReply=status}={}){
  let sessions=0;const frames=[],targets=[];
  const cube=net.createServer(socket=>{
    sessions++;socket.on('error',()=>{});let acc=Buffer.alloc(0);
    socket.on('data',part=>{
      acc=Buffer.concat([acc,part]);
      while(acc.length){
        const op=acc[0];if(op===0x24 && acc.length<7)return;
        const length=op===0x60?5:op===0x34?20:op===0x41?15:op===0x24?10+acc.readUInt16BE(5):0;
        assert.ok(length,'unexpected opcode');if(acc.length<length)return;
        const frame=acc.subarray(0,length);frames.push(frame);acc=acc.subarray(length);
        if(op===0x60)socket.write(statusReply);
        else if(op!==0x24)socket.write(Buffer.from(selection,'hex'));
        else if(onChunk)onChunk(socket,frame,post);else socket.write(ack(frame));
      }
    });
  });
  const port=await listen(t,cube);
  const api=createStudioServer({desktopModes:desktop,authorizeClient:desktop?()=>true:undefined,
    modeOptions:{bundled:true,neighbor:async()=>null,connect:options=>{
      targets.push(options);return net.createConnection({host:'127.0.0.1',port});
    }},deviceProtocol:{probeTittle:async address=>({ipAddress:address,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:10})}});
  const origin='http://127.0.0.1:'+await listen(t,api);
  async function post(route,data){
    const res=await fetch(origin+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
    return {code:res.status,result:await res.json()};
  }
  const start='/api/studio/modes/start';
  assert.equal((await post(start,body)).result.code,'selection_required');
  const token=(await post('/api/probe',{ip})).result.device.modeSelection;assert.ok(token);
  assert.equal((await post(start,{...body,ip:'192.168.9.22',selection:token})).result.code,'selection_required');
  assert.equal((await post(start,{...body,bytes:'00',selection:token})).result.code,'invalid_request');assert.equal(targets.length,0);
  const outcome=await post(start,{...body,selection:token});
  if(!packPresent){
    assert.equal(outcome.code,503);assert.equal(outcome.result.code,'asset_unverified');
    assert.equal(sessions,0);assert.deepEqual(targets,[]);assert.deepEqual(frames,[]);
    return {...outcome,frames};
  }
  assert.equal(sessions,1);assert.deepEqual(targets,[{host:ip,port:9999,family:4}]);
  return {...outcome,frames};
}
test('public source: even a verified selection cannot start an absent preset or open a device socket',
  {skip:packPresent && 'Optional pack installed'},async t=>{
    for(const body of [clock,music]) for(const desktop of [false,true])await simulate(t,{body,desktop});
  });
for(const [body,desktop,id,size,wire,op] of [
  [clock,false,4864,2668,'34173a3b000013002c041c021d00000000000d0a',0x34],
  [music,true,5684,2308,'41000016342c350600000000000d0a',0x41]
]){
  for(const selection of [`0000${op.toString(16)}01010d0a`,'00002001010d0a'])withPack(`${body.preset}: exact ${selection} delivers the pinned record on the selecting connection`,async t=>{
    const {code,result,frames}=await simulate(t,{body,desktop,selection});
    assert.equal(code,200,JSON.stringify(result));const total=Math.ceil(size/512);
    assert.deepEqual(result,{ok:true,preset:body.preset,modeAckVerified:false,uploadAckVerified:true,uploadPackets:total,uploadBytes:size});
    assert.deepEqual(frames.slice(0,2).map(p=>p.toString('hex')),['6001000d0a',wire]);
    const chunks=frames.slice(2);assert.equal(chunks.length,total);
    for(const [i,p] of chunks.entries()){
      const n=Math.min(512,size-512*i),payload=p.subarray(7,-3);
      assert.equal(p[0],0x24);assert.equal(p.readUInt16BE(1),total);assert.equal(p.readUInt16BE(3),i);
      assert.equal(p.readUInt16BE(5),n);assert.equal(payload.length,n);
      assert.equal(p.at(-3),payload.reduce((sum,b)=>(sum+b)&255,0));assert.equal(p.readUInt16BE(p.length-2),0x0d0a);
    }
    const original=await readFile(new URL(`../app/resources/mode-pack/records/${id}/binaryByte.stored`,import.meta.url));
    assert.ok(Buffer.concat(chunks.map(p=>p.subarray(7,-3))).equals(original),'reassembled record differs');
  });
  for(const selection of ['00000d0a',`0000${op.toString(16)}000d0a`])withPack(`${body.preset}: cache hit ${selection} sends no data`,async t=>{
    const {result,frames}=await simulate(t,{body,desktop,selection});
    assert.deepEqual(result,{ok:true,preset:body.preset,modeAckVerified:true});assert.deepEqual(frames.map(p=>p[0]),[0x60,op]);
  });
}
withPack('resume stops at a cache miss without any data packet',async t=>{
  for(const body of [clock,music]){
    const {result,frames}=await simulate(t,{body:{...body,cacheOnly:true},selection:'00002001010d0a'});
    assert.equal(result.code,'data_required');assert.deepEqual(frames.map(p=>p[0]),[0x60,body===clock?0x34:0x41]);
  }
});
withPack('Music rejects ambiguous and crossed selection replies; no upload or replay',async t=>{
  for(const selection of ['0000010d0a','00003401010d0a','00004100010d0a','00004101010d0a00']){
    const {result,frames}=await simulate(t,{selection});
    assert.equal(result.code,'mode_ack_unverified');assert.deepEqual(frames.map(p=>p[0]),[0x60,0x41]);
  }
});
withPack('wrong indexed Music ACK stops immediately without retry',async t=>{
  const {result,frames}=await simulate(t,{onChunk:(socket,p)=>{const a=ack(p);if(p.readUInt16BE(3)===1)a[1]=0;socket.write(a);}});
  assert.equal(result.code,'upload_ack_unverified');assert.deepEqual(frames.slice(2).map(p=>p.readUInt16BE(3)),[0,1]);
});
withPack('changing selection while a chunk is pending revokes the remaining transfer',async t=>{
  const {result,frames}=await simulate(t,{onChunk:async(socket,p,post)=>{
    if(!p.readUInt16BE(3))await post('/api/probe',{ip:'192.168.9.22'});
    socket.write(ack(p));
  }});
  assert.equal(result.code,'selection_changed');assert.deepEqual(frames.map(p=>p[0]),[0x60,0x41,0x24]);
});

