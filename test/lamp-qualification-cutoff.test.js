import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import net from 'node:net';

// The qualifying host supplies one absolute process.hrtime.bigint() cutoff for the run.
// Mock only the transport and monotonic clock. No IP traffic or hardware action.
const mode='LUMATESS_QA_LAMP_RUN', end='LUMATESS_QA_LAMP_DEADLINE_NS';
for(const [label,marker,deadline,connectAt,expectedWrites,expectedConnects] of [
  ['before cutoff','1','100',99n,1,1], ['exactly at cutoff','1','100',100n,0,1],
  ['late connection','1','100',101n,0,1], ['already expired','1','50',51n,0,0],
  ['missing deadline','1',undefined,51n,0,0], ['invalid deadline','1','100ms',51n,0,0],
  ['missing marker',undefined,'100',51n,0,0], ['bad marker','0','100',51n,0,0],
  ['ordinary app',undefined,undefined,120n,1,1],
]) test(`Lamp qualification: ${label}`,async t=>{
  let now=50n, connections=0, writes=0;
  t.mock.method(process.hrtime,'bigint',()=>now);
  const old=[process.env[mode],process.env[end]];
  function set(k,v){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  t.after(()=>{set(mode,old[0]);set(end,old[1]);});set(mode,marker);set(end,deadline);
  const {sendLightCommand}=await import(`../app/src/tittle-protocol.js?fixture=${encodeURIComponent(label)}`);
  // A launcher/observer changing the environment later must not extend a running sender.
  set(end,'999999');set(mode,'1');
  t.mock.method(net,'createConnection',()=>{
    connections++;const s=new EventEmitter();s.setTimeout=s.destroy=()=>{};
    s.write=(packet,done)=>{writes++;done?.();queueMicrotask(()=>s.emit('data',Buffer.from([0,0,16,0,13,10])));};
    queueMicrotask(()=>{now=connectAt;s.emit('connect');});return s;
  });
  const result=await sendLightCommand('127.0.0.1',{red:0,green:8,blue:0,intensity:8}).catch(e=>e);
  assert.equal(writes,expectedWrites);assert.equal(connections,expectedConnects);
  if(expectedWrites)assert.equal(result.ok,true);else {assert.equal(result.code,'LAMP_QA_CUTOFF');assert.equal(result.lightOutcome,'not-sent');}
});
