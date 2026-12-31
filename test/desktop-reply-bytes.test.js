// Offline native HTTP dispatch, not provisioning. Only an ephemeral loopback peer.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once,EventEmitter} from 'node:events';
import {createStudioServer} from '../app/src/server.js';
import {createSetupNetworkLog,captureReceivedBytes} from '../app/src/network-log.js';
import * as protocol from '../app/src/tittle-protocol.js';

const loop='127.0.0.1',ip='10.0.0.8';
const ack=Buffer.from('000010000d0a','hex');
const status=Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');
const replies=log=>log.events.filter(e=>e.replyHex).map(e=>[e.operationId,e.operation,e.replyHex]);
for(const platform of ['win32','darwin'])test(`B5-026 ${platform}: actual status and Lamp reads before Logs opens`,async t=>{
  const writes=[];
  const peer=net.createServer(s=>s.once('data',packet=>{writes.push(packet);s.end(packet[0]===0x60?status:ack);}));
  peer.listen(0,loop);await once(peer,'listening');t.after(()=>peer.close());
  const dial=net.createConnection.bind(net);
  t.mock.method(net,'createConnection',options=>{
    assert.equal(options.host,ip);assert.equal(options.port,9999);
    return dial({host:loop,port:peer.address().port});
  });
  const app=createStudioServer({desktopModes:true,desktopPlatform:platform,authorizeClient:req=>req.headers['x-native']==='yes',setupOptions:{},
    deviceProtocol:{sendLightCommand:protocol.sendLightCommand,probeTittle:async host=>{
      const result=await protocol.queryDeviceStatus(host);assert.ok(result);
      return {...result,source:'device-status',ipAddress:host};
    }},modeOptions:{bundled:true,neighbor:async()=>null}});
  app.listen(0,loop);await once(app,'listening');t.after(()=>{app.closeAllConnections();app.close();});
  const base='http://'+loop+':'+app.address().port;
  async function post(route,body,auth='yes'){
    const r=await fetch(base+'/api/'+route,{method:'POST',headers:{origin:base,'content-type':'application/json','x-native':auth},body:JSON.stringify(body)});
    assert.equal(r.status,auth==='yes'?200:403);const result=await r.json();assert.equal(result.receivedReplies,undefined);return result;
  }
  await post('off',{ip},'no');await post('probe',{ip});
  assert.equal((await post('light',{ip,red:2,green:3,blue:4})).lightOutcome,'acknowledged');
  const snapshot=async()=>await (await fetch(base+'/api/setup/network-log',{headers:{'x-native':'yes'}})).json();
  const snap=await snapshot();assert.equal(snap.replyDiagnostics,false);
  assert.deepEqual(replies(snap),[]);
  assert.deepEqual(replies(await snapshot()),replies(snap));assert.equal(writes.length,2);
});

function begin(log,route='/api/light'){
  const res=new EventEmitter();
  const read=log.run(route,()=>{log.beginAction(route,res);return captureReceivedBytes('TCP',null);});
  return {res,read};
}

test('B5-026: request ownership, no late data, no outbound, provisioning or disabled collection',()=>{
  const log=createSetupNetworkLog('win32',()=>({}));
  for(const route of ['/api/setup/start','/api/setup/ap-find','/api/setup/ap-choose','/api/interfaces']){
    assert.equal(begin(log,route).read,null);
  }
  assert.equal(begin(createSetupNetworkLog('darwin',()=>({}),{replyDiagnostics:false})).read,null);
  const a=begin(log),b=begin(log,'/api/off');
  if(!log.snapshot().replyDiagnostics){assert.equal(a.read,null);return;}
  b.read(Buffer.from([0xbb]));a.read(Buffer.from([0xaa]));
  a.res.emit('close');b.res.emit('finish');
  a.read(Buffer.from([1]));b.read(Buffer.from([2]));
  assert.deepEqual(replies(log.snapshot()),[[2,'Off','bb'],[1,'Lamp','aa']]);
});

test('B5-026: per-request truncation and bounded history do not erase ordinary events',()=>{
  const log=createSetupNetworkLog('win32',()=>({}));if(!log.snapshot().replyDiagnostics)return;
  for(let i=0;i<5;i++){
    const {read,res}=begin(log);read(Buffer.alloc(65541,i));read(Buffer.alloc(17));res.emit('finish');
  }
  const snap=log.snapshot();
  assert.deepEqual(snap.events.filter(e=>e.step==='Capture truncated').map(e=>e.bytes),Array(5).fill(22));
  assert.equal(snap.events.filter(e=>e.outcome==='requested').length,5);
  assert.deepEqual(replies(snap).map(([id,,hex])=>[id,hex.length]),[2,3,4,5].map(i=>[i,131072]));
  assert.equal(snap.omittedReplyBytes,65536);
  const {read}=begin(log,'/api/scan');for(let i=0;i<513;i++)read(Buffer.from([i%256]));
  assert.equal(replies(log.snapshot()).filter(([id])=>id===6).length,512);
  assert.equal(log.snapshot().events.at(-1).bytes,1);
});

// Static wiring only: no provisioning, setup or handoff execution. The guarded
// selection uses its own TCP reader, not the ordinary device-protocol socket.
test('B5-026: only post-verification status and Lamp chunks reach the native sink',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=readFileSync(new URL('../app/src/setup-handoff.js',import.meta.url),'utf8');
  const at=source.indexOf("captureTittleReads('TCP')");
  assert.ok(at>0 && at<source.indexOf("socket.on('data'"));
  assert.match(source,/pending\.parts\?\.push\(part\)/);
  assert.match(source,/if\(!matchingStatus[^]*?await checkLink\(true\);live\(\);\s*statusParts\?\.forEach\(receive\);/);
  assert.match(source,/if\(reply.equals\(short\)\)await checkLink\(true\);\s*live\(\);\s*const result=lampAck\(reply,device,true\);\s*if\(result\)lampParts\?\.forEach\(receive\);/);
  assert.equal(source.match(/\.forEach\(receive\)/g).length,2);
});

test('B5-026: desktop verified probe keeps one parsed mode row, never malformed payloads',async()=>{
  const log=createSetupNetworkLog('darwin',()=>({}));
  const frame=Buffer.from('70051000000000ffffffffff0d0a','hex');
  for(const input of [frame,Buffer.from('private-service-banner')]){
    const socket=Object.assign(new EventEmitter(),{write(){},destroy(){}}),res=new EventEmitter();
    const running=log.run('/api/probe',()=>{
      log.beginAction('/api/probe',res);
      return protocol.readCurrentMode(ip,500,()=>socket,true);
    });
    socket.emit('connect');socket.emit('data',input.subarray(0,4));socket.emit('data',input.subarray(4));
    await running;res.emit('finish');
  }
  const snap=log.snapshot();
  assert.deepEqual(replies(snap),snap.replyDiagnostics?[[1,'Probe',frame.toString('hex')]]:[]);
  assert.ok(snap.events.some(e=>e.outcome==='Current mode: Lamp (off)'));
});

test('B5-026: no protocol confusion or routing by the last active request',()=>{
  const log=createSetupNetworkLog('win32',()=>({}));
  const sinks=[];
  for(const path of ['scan','rename','studio/device/play','studio/modes/start','studio/weather/start']){
    const route='/api/'+path;
    log.run(route,()=>{
      log.beginAction(route,new EventEmitter());
      assert.equal(captureReceivedBytes('HTTP',null),null);
      sinks.push(captureReceivedBytes(path==='scan'?'UDP':'TCP',null));
    });
  }
  if(!log.snapshot().replyDiagnostics){assert.ok(sinks.every(s=>s===null));return;}
  for(let i=sinks.length-1;i>=0;i--)sinks[i](Buffer.from([i]));
  assert.deepEqual(replies(log.snapshot()),[[5,'Weather','04'],[4,'Clock / Music','03'],[3,'Animation','02'],[2,'Rename','01'],[1,'Discover','00']]);
});
