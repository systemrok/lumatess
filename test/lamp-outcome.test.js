import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {EventEmitter} from 'node:events';
import {sendLightCommand} from '../app/src/tittle-protocol.js';
import {createStudioServer} from '../app/src/server.js';

// Drive the actual sender's connect/write callback/read boundary without a LAN socket.
for(const [scenario,expected,writes] of [
  ['connect failure','not-sent',0], ['write failure','unknown',1],
  ['timeout after write','sent-unverified',1], ['unrecognized reply','sent-unverified',1],
])test(`Lamp sender: ${scenario}`,async t=>{
  const socket=new EventEmitter();let attempts=0;
  socket.setTimeout=socket.destroy=()=>{};
  socket.write=(packet,done)=>{attempts++;assert.equal(packet.toString('hex'),'10000000000d0a');
    if(scenario==='write failure')socket.emit('error',new Error('partial write?'));
    else {done?.();if(scenario==='timeout after write')socket.emit('timeout');else socket.emit('data',Buffer.from([1,0,13,10]));}
  };
  t.mock.method(net,'createConnection',()=>{queueMicrotask(()=>scenario==='connect failure'?socket.emit('error',new Error('refused')):socket.emit('connect'));return socket;});
  const result=await sendLightCommand('127.0.0.1',{red:0,green:0,blue:0,intensity:0}).catch(e=>e);
  assert.equal(attempts,writes);assert.equal(result.lightOutcome,expected);
});

test('desktop Off API separates preflight, write evidence, ACK and unknown adapter errors',async t=>{
  let calls=0, authorized=false, result;
  const server=createStudioServer({desktopModes:true,desktopPlatform:'win32',authorizeClient:()=>authorized,
    deviceProtocol:{sendLightCommand:async()=>{calls++;if(result instanceof Error)throw result;return result;}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}`;
  const post=async(body,headers={})=>(await fetch(base+'/api/off',{method:'POST',headers:{'Content-Type':'application/json',origin:base,...headers},body:JSON.stringify(body)})).json();
  const target={ip:'10.88.254.17'};
  assert.equal((await post(target)).lightOutcome,'not-sent');authorized=true;
  assert.equal((await post(target,{origin:'http://wrong.invalid'})).lightOutcome,'not-sent');
  assert.equal((await post({...target,extra:true})).lightOutcome,'not-sent');assert.equal(calls,0);
  for(const [fixture,outcome] of [
    [Object.assign(Error(),{lightOutcome:'not-sent'}),'not-sent'], [Error(),'unknown'],
    [Object.assign(Error(),{lightOutcome:'sent-unverified'}),'sent-unverified'],
    [{ok:true,responseHex:'00 00 0d 0a',lightOutcome:'sent-unverified'},'sent-unverified'], // no same-neighbor proof
    [{ok:true,responseHex:'00 00 10 00 0d 0a',lightOutcome:'sent-unverified'},'acknowledged'],
  ]){result=fixture;const before=calls; const reply=await post(target);assert.equal(reply.lightOutcome,outcome);assert.equal(reply.ok,outcome==='acknowledged');assert.equal(calls,before+1);}
});
