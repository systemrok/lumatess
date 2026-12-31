import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import * as network from '../app/src/network-log.js';
import * as tittle from '../app/src/tittle-protocol.js';
import {createDeviceOperations} from '../app/src/rc-device.js';

function checkReceived(records,expected){
  assert.deepEqual(records,[]);
}
const loop='127.0.0.1', ip='10.0.0.8'; // Fixed product target is remapped only inside this fixture.
const status=Buffer.from('60020a0001015370696e2d52000000000000000000000000000d0a','hex');
const info=Buffer.from('700443756265000211223344550a0000080d0a','hex');
const ack=Buffer.from('000010000d0a','hex');
const rec=(part,protocol='TCP')=>({protocol,hex:part.toString('hex')});
async function capture(action){
  const collector=network.createReceivedCollector();
  const result=await collector.run(action);
  const {records,omittedBytes}=collector.finish();assert.equal(omittedBytes,0);
  return {result,records};
}
async function peer(t,onSocket){
  const server=net.createServer(onSocket);server.listen(0,loop);await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const dial=net.createConnection.bind(net); // Never contact a product port, even on fixture failure.
  t.mock.method(net,'createConnection',options=>{
    assert.equal(options.host,ip);assert.equal(options.port,9999);
    return dial({host:loop,port:server.address().port});
  });
}

test('Probe: validate status before releasing original reads; never capture a private service banner',async t=>{
  let index=0;
  const split=[status.subarray(0,7),status.subarray(7)];
  await peer(t,s=>s.once('data',p=>{
    assert.deepEqual(p,tittle.createDeviceStatusPacket());
    if(index++===0){s.write(split[0]);setTimeout(()=>s.end(split[1]),25);}
    else s.end('unrelated service');
  }));
  const valid=await capture(()=>tittle.queryDeviceStatus(ip));
  assert.equal(valid.result.firmwareVersionLabel,'2.10');checkReceived(valid.records,split.map(p=>rec(p)));
  const invalid=await capture(()=>tittle.queryDeviceStatus(ip));
  assert.equal(invalid.result,null);assert.deepEqual(invalid.records,[]);
});

test('a verified identity protects the next status read without a log collector',async t=>{
  let at,elapsed,opens=0;
  await peer(t,s=>{
    if(++opens===1){at=performance.now();s.end(info);return;}
    s.once('data',packet=>{
      elapsed=performance.now()-at;
      assert.deepEqual(packet,tittle.createDeviceStatusPacket());s.end(status);
    });
  });
  await tittle.probeTcpDeviceInfo(ip,9999);
  assert.equal((await tittle.queryDeviceStatus(ip)).firmwareVersionLabel,'2.10');
  assert.equal(opens,2);assert.ok(elapsed>=250,`status sent after ${elapsed} ms`);
});

test('playback status preflights respect recent identity across sockets',async t=>{
  const {openModeSession}=await import('../app/src/studio-clock-session.js');
  const {tcpExchange}=await import('../app/src/studio-device-play.js');
  const sent=[];
  await peer(t,s=>s.once('data',packet=>{
    sent.push(performance.now());assert.deepEqual(packet,tittle.createDeviceStatusPacket());s.end(status);
  }));
  const start=performance.now();tittle.noteIdentityReply(ip);
  const session=openModeSession(ip,start+1500);
  try {
    const replies=await Promise.all([session.exchange(tittle.createDeviceStatusPacket()),
      tcpExchange(ip,9999,tittle.createDeviceStatusPacket(),1500)]);
    assert.deepEqual(replies,[status,status]);
    assert.equal(sent.length,2);assert.ok(sent.every(at=>at-start>=250),'preflight skipped the quiet interval');
  } finally {session.close();}
});

test('quiet time belongs to one peer, uses elapsed time and never overrides abort or expiry',async()=>{
  const other='10.0.0.111';tittle.noteIdentityReply(ip);
  assert.equal(tittle.statusDelayMs(other),0);
  await assert.rejects(tittle.waitForStatus(ip,performance.now()+10),/deadline/);
  const c=new AbortController();const pending=tittle.waitForStatus(ip,performance.now()+500,c.signal);
  c.abort();await assert.rejects(pending,{name:'AbortError'});
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(tittle.statusDelayMs(ip)<=155);
  await tittle.waitForStatus(ip,performance.now()+1000);
  assert.equal(tittle.statusDelayMs(ip),0);
});

test('Probe: info accepts only exact peer-bound frames for diagnostics',async t=>{
  const replies=[info,Buffer.concat([info,Buffer.from('private trailer')]),Buffer.from(info)];replies[2][info.length-3]++;
  await peer(t,s=>s.end(replies.shift()));
  for(const expected of [[rec(info)],[],[]]){
    const {result,records}=await capture(()=>tittle.probeTcpDeviceInfo(ip,9999));
    assert.equal(result.name,'Cube');checkReceived(records,expected);
  }
});
test('Probe: current-mode error bytes after a verified status',async t=>{
  const bad=Buffer.from([0xfe,1,0,10]);
  await peer(t,s=>s.once('data',p=>s.end(p[0]===0x60?status:bad)));
  const ops=createDeviceOperations(tittle,undefined,async()=>null);
  const {result,records}=await capture(()=>ops('/api/probe',{ip,includeCurrentMode:true}));
  assert.equal(result.device.currentMode,null);checkReceived(records,[rec(status),rec(bad)]);
});
test('Lamp/Off: collect replies, never writes or another peer’s private banner',async t=>{
  const bad=Buffer.from('unconfirmed');let response=ack,mac='02:00:00:00:00:03';
  await peer(t,s=>s.once('data',p=>s.end(p[0]===0x60?status:response)));
  const ops=createDeviceOperations(tittle,undefined,async()=>mac);
  for(const [route,body] of [['/api/light',{ip,red:1,green:2,blue:3}],['/api/off',{ip}]]){
    const {result,records}=await capture(()=>ops(route,body));
    assert.equal(result.lightOutcome,'acknowledged');checkReceived(records,[rec(ack)]);
  }
  response=bad;const failed=()=>capture(()=>assert.rejects(ops('/api/off',{ip}),{status:502}));
  assert.deepEqual((await failed()).records,[]);
  await ops('/api/probe',{ip});checkReceived((await failed()).records,[rec(bad)]);
  mac='02:00:00:00:00:04';assert.deepEqual((await failed()).records,[]);
});

test('Disabled capture does not recheck the neighbor for a malformed Lamp reply',async t=>{
  let lookups=0;
  await peer(t,s=>s.once('data',p=>s.end(p[0]===0x60?status:Buffer.from([0xee]))));
  const ops=createDeviceOperations(tittle,undefined,async()=>{lookups++;return '02:00:00:00:00:03';});
  await ops('/api/probe',{ip});assert.equal(lookups,1);
  await assert.rejects(ops('/api/off',{ip}),{status:502});assert.equal(lookups,1);
});

test('Clock/Music and Weather: record established stream reads including uploads and malformed replies',async t=>{
  const {openModeSession}=await import('../app/src/studio-clock-session.js');
  const bad=Buffer.alloc(10,0xfa), upload=Buffer.from([0,1,0x24,0,13,10]);
  await peer(t,s=>s.on('data',p=>{
    if(p[0]===0x60)s.write(status);
    else if(p[0]===0x24)s.write(upload);
    else if(p[0]===0xb0)s.write(bad);
    else s.write(Buffer.from([0,0,p[0],0,13,10]));
  }));
  for(const opcode of [0x34,0x41,0xb0]){
    const {records}=await capture(async()=>{
      const session=openModeSession(ip,performance.now()+1500);
      try {
        assert.deepEqual(await session.exchange(tittle.createDeviceStatusPacket()),status);
        if(opcode===0xb0)await assert.rejects(session.exchange(Buffer.from([opcode])));
        else {await session.exchange(Buffer.from([opcode]));await session.exchange(Buffer.from([0x24]));}
      } finally {session.close();}
    });
    checkReceived(records,[rec(status),...(opcode===0xb0?[rec(bad)]:[rec(Buffer.from([0,0,opcode,0,13,10])),rec(upload)])]);
  }
});
test('Animation: status, selection and each indexed data ACK on separate real sockets',async t=>{
  const {createPlayer}=await import('../app/src/studio-device-play.js');
  const replies=[];let rejectStatus=false;
  await peer(t,s=>s.once('data',p=>{
    const reply=p[0]===0x60?(rejectStatus?Buffer.from('private service'):status):p[0]===0x20?
      Buffer.from('00002001010d0a','hex'):Buffer.from([p[3],p[4],p[0],0,13,10]);
    replies.push(reply);s.end(reply);
  }));
  const player=createPlayer(),play=()=>player({ip,id:5972});
  const {result,records}=await capture(play);assert.ok(result.uploadPackets>0);
  checkReceived(records,replies.map(p=>rec(p)));
  rejectStatus=true;assert.deepEqual((await capture(()=>assert.rejects(play(),{code:'invalid_reply'}))).records,[]);
});

test('Discover: both live UDP listeners and split TCP callback; withhold unrelated data',async t=>{
  const {default:dgram}=await import('node:dgram');
  const nativeUDP=dgram.createSocket.bind(dgram), nativeServer=net.createServer.bind(net), dial=net.createConnection.bind(net);
  const broadcaster=nativeUDP('udp4');broadcaster.bind(0,loop);await once(broadcaster,'listening');
  t.after(()=>broadcaster.close());
  const frame=name=>Buffer.concat([Buffer.from([0x70,4]),Buffer.from(name),Buffer.from('000211223344557f0000010d0a','hex')]);
  const a=frame('UDP-A'),b=frame('UDP-B'),c=frame('TCP'),split=[c.subarray(0,5),c.subarray(5)];
  let replyPort,callbackPort;
  // Only address translation differs: keep the product's message/data handlers,
  // the two distinct UDP sockets, their binding order and the real TCP streams.
  t.mock.method(dgram,'createSocket',(...args)=>{
    const socket=nativeUDP(...args),bind=socket.bind.bind(socket),send=socket.send.bind(socket);
    socket.bind=(...fields)=>bind(0,loop,()=>{
      if(fields[0]===12345)replyPort=socket.address().port;
      fields.at(-1)();
    });
    socket.send=(packet,port,addr)=>{assert.equal(port,10000);assert.equal(addr,loop);send(packet,broadcaster.address().port,loop);};
    return socket;
  });
  t.mock.method(net,'createServer',handle=>{
    const server=nativeServer(handle),listen=server.listen.bind(server);
    server.listen=(port,_addr,done)=>{assert.equal(port,9999);return listen(0,loop,()=>{callbackPort=server.address().port;done();});};
    return server;
  });
  const statusTimes=[];
  const enrichment=nativeServer(s=>s.once('data',()=>{statusTimes.push(performance.now());s.end(status);}));
  enrichment.listen(0,loop);await once(enrichment,'listening');t.after(()=>new Promise(done=>enrichment.close(done)));
  t.mock.method(net,'createConnection',opts=>{
    assert.equal(opts.host,loop);assert.equal(opts.port,9999);return dial(enrichment.address().port,loop);
  });
  broadcaster.once('message',(packet,from)=>{
    assert.deepEqual(packet,tittle.createScanBroadcastPacket(loop));
    broadcaster.send(a,from.port,loop);broadcaster.send(b,replyPort,loop);
    broadcaster.send(Buffer.concat([a,Buffer.from('private')]),replyPort,loop);
    const unrelated=dial(callbackPort,loop,()=>unrelated.end(Buffer.concat([c,Buffer.from('private')])));
    const s=dial(callbackPort,loop,()=>{s.write(split[0]);setTimeout(()=>s.end(split[1]),25);});
  });
  const {result,records}=await capture(()=>tittle.scanForTittles({localIp:loop,targetIp:loop,timeoutMs:300}));
  assert.equal(result.devices.length,1);
  const sorted=rows=>rows.map(r=>r.protocol+':'+r.hex).sort();
  checkReceived(sorted(records),sorted([rec(a,'UDP'),rec(b,'UDP'),...split.map(p=>rec(p)),rec(status)]));
  // A short collection window must still protect a late reply with logging off.
  let announced;
  broadcaster.once('message',(_packet,from)=>{
    announced=performance.now();broadcaster.send(a,from.port,loop);
  });
  const short=await tittle.scanForTittles({localIp:loop,targetIp:loop,timeoutMs:75});
  assert.equal(short.devices[0].firmwareVersionLabel,'2.10');
  assert.equal(statusTimes.length,2);
  assert.ok(statusTimes[1]-announced>=250,'late discovery must delay firmware query');
});

test('Cached Clock/Music starts and Weather start use the verified peer without capturing vendor data',async t=>{
  const {createDesktopModes}=await import('../app/src/studio-mode-trial.js');
  const {createWeather}=await import('../app/src/studio-weather.js');
  const replies=[];
  await peer(t,s=>s.on('data',p=>{
    const reply=p[0]===0x60?status:Buffer.from([0,0,p[0],0,13,10]);replies.push(reply);s.write(reply);
  }));
  const modes=createDesktopModes(), ops=createDeviceOperations(tittle,undefined,async()=>null);
  const {device}=await modes.probe(ip,()=>ops('/api/probe',{ip}));
  const common={ip,selection:device.modeSelection,brightness:40};
  const cityId=2643743, observation={city_id:cityId,city_name:'London',weather_description:'clouds',temp:97,
    humidity:82,updated_at:1796540042,weather_icon:258};
  const weather=createWeather({fetchImpl:async()=>Response.json(observation)});
  for(const start of [()=>modes.start({...common,preset:'motion',local:{year:2026,month:4,day:3,hour:10,minute:10,second:10}}),
    ()=>modes.start({...common,preset:'glow',sensitivity:30}),()=>weather.start({...common,cityId,unit:'C'},modes,()=>true)]){
    replies.length=0;const {result,records}=await capture(start);
    assert.equal(result.ok,true);assert.equal(replies.length,2);checkReceived(records,replies.map(p=>rec(p)));
  }
});

test('A generic command cannot collect arbitrary bytes even inside a receive scope',async t=>{
  await peer(t,s=>s.once('data',()=>s.end('private reply')));
  const {records}=await capture(()=>tittle.sendCommandPacket(ip,Buffer.from([0x70,9,13,10])));
  assert.deepEqual(records,[]);
});

test('Overlapping probes own separate socket read sinks; an ordinary read is never backfilled',async t=>{
  let n=0, first;const entered=Promise.withResolvers();
  await peer(t,s=>s.once('data',()=>{
    const frame=Buffer.from(status);frame[2]=++n;
    if(n===1){first=()=>s.end(frame);entered.resolve();}else s.end(frame);
  }));
  const one=capture(()=>tittle.queryDeviceStatus(ip));await entered.promise;
  const two=await capture(()=>tittle.queryDeviceStatus(ip));
  const ordinary=await tittle.queryDeviceStatus(ip);assert.equal(ordinary.firmwareVersionLow,3);
  first();const firstResult=await one;
  for(const [value,low] of [[firstResult,1],[two,2]]){
    assert.equal(value.result.firmwareVersionLow,low);
    const expected=Buffer.from(status);expected[2]=low;checkReceived(value.records,[rec(expected)]);
  }
});
