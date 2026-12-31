import test from 'node:test';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import * as completion from '../app/src/setup-smart-completion.js';

const ip='127.0.0.1', localIp='127.0.0.2', mac='02:03:0d:0a:00:05';
const candidate={ip,localIp,mac,interface:'Fixture NIC'};
const header=`Interface: ${localIp} --- 0x10`;
const labels='  Internet Address      Physical Address      Type';
const row=`  ${ip}            02-03-0D-0A-00-05     dynamic`;
const table=(...lines)=>[header,labels,...lines].join('\r\n');

test('only a unique resolved Windows ARP row scoped to the selected source qualifies',()=>{
  const parse=text=>completion.scopedNeighborMac(text,ip,localIp);
  assert.equal(parse(table(row)),mac);
  for(const text of [row, table(), table(row,row), table(row).replace('Interface:', 'Unrelated:'), table(row).replace(localIp,'127.0.0.3'),
    [header,row,row].join('\n'),[header,header,row].join('\n'),table(row.replaceAll('-',':')),
    table(row,header,labels),table(row.replace('dynamic','static')),table(row.replace('02-03','01-03')),
    table(row.replace('02-03-0D-0A-00-05','00-00-00-00-00-00')),table(row+' extra'),table(row.replace(ip,ip+'1'))]) {
    assert.equal(parse(text),null,text);
  }
});

test('Windows lookup checks unique interface ownership around the scoped native read',async()=>{
  const sender={interface:candidate.interface,address:localIp};
  const signal=new AbortController().signal;
  const options={...candidate,signal};
  const good=[sender], wrong=[{...sender,interface:'other'}], ambiguous=[sender,...wrong];
  for(const [before,after,nativeReads,wanted] of [[good,good,1,mac],[wrong,good,0,null],
    [ambiguous,good,0,null],[good,ambiguous,1,null],[good,[],1,null]]) {
    let reads=0, listings=0;
    const actual=await completion.readWindowsNeighbor(options,{root:'C:\\Windows',list:()=>listings++===0?before:after,
      run:async(exe,args,opts)=>{
        reads++; assert.equal(exe,'C:\\Windows\\System32\\arp.exe');assert.deepEqual(args,['-a',ip,'-N',localIp]);
        assert.deepEqual(opts.env,{SystemRoot:'C:\\Windows'});assert.equal(opts.signal,signal);assert.ok(opts.maxBuffer<=16384 && opts.timeout>0);
        return {stdout:table(row)};
      }});
    assert.equal(actual,wanted);assert.equal(reads,nativeReads);
  }
});

const query=Buffer.from('6001000d0a','hex');
const stop=Buffer.from('70037f0000020d0a','hex');
const name=Buffer.from('Prism-λ');
function statusFrame(length=29) {
  const frame=Buffer.alloc(length);
  frame.set([0x60,2,10,0,1,8]);frame.set(name,6);frame.set([13,10],length-2);return frame;
}
const ack=Buffer.concat([Buffer.from([0x70,3]),name,Buffer.from('0002030d0a00057f0000010d0a','hex')]);
async function split(socket,frame) {
  socket.write(frame.subarray(0,3));await delay(8);socket.write(frame.subarray(3,-1));await delay(8);socket.write(frame.subarray(-1));
}
// Ephemeral loopback port and a neighbor-table stand-in. Socket binding, TCP,
// frame assembly, deadline and cancellation run unmodified.
async function peer(t,{status=s=>split(s,statusFrame()),reply=(s)=>split(s,ack),neighbor=async()=>mac,budgetMs=1500,onConnect}={}) {
  const writes=[],sources=[],requests=[],sockets=new Set();let lookups=0;
  const server=createServer(s=>{
    const index=sources.push(s.remoteAddress)-1;
    sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));onConnect?.(s,index);
    let bytes=Buffer.alloc(0), answered=false;
    s.on('data',chunk=>{
      bytes=Buffer.concat([bytes,chunk]);writes[index]=bytes;
      if(!answered && bytes.length>=(index<2?query.length:stop.length)) {
        answered=true;requests.push(index<2?'status':'stop');(index<2?status:reply)(s,index);
      }
    });
  });
  server.listen(0,ip);await once(server,'listening');
  t.after(async()=>{for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));});
  const complete=completion.createSmartCompletion({port:server.address().port,budgetMs,neighbor:async context=>{
    requests.push('identity');return neighbor(context,++lookups);
  }});
  const run=options=>complete({signal:new AbortController().signal,stopAt:performance.now()+5000,
    onLink:async()=>true,confirmSmart:async device=>{
      requests.push('confirm');return device.name===name.toString() && device.mac===mac && device.ip===ip && device.firmware==='2.10';
    },beforeFinish:()=>true,...options});
  return {run,writes,sources,requests,sockets};
}

test('recent discovery cannot push a setup status write past the deadline',async t=>{
  const {noteIdentityReply,waitForStatus}=await import('../app/src/tittle-protocol.js');
  const p=await peer(t,{budgetMs:80});
  noteIdentityReply(ip);
  assert.equal(await p.run(candidate),'unverified');
  await waitForStatus(ip,performance.now()+1000);
  assert.deepEqual(p.writes,[]);
});

test('fragmented full status and matching stop reply confirm exactly one source-bound stop',async t=>{
  for(const size of [27,29]) {
    const p=await peer(t,{status:s=>split(s,statusFrame(size)),neighbor:async ctx=>{
      assert.equal(ctx.ip,ip);assert.equal(ctx.localIp,localIp);assert.equal(ctx.interface,candidate.interface);
      assert.ok(ctx.signal instanceof AbortSignal);return mac;
    }});
    assert.equal(await p.run(candidate),'confirmed');
    assert.deepEqual(p.writes,[query,query,stop]);assert.deepEqual(p.sources,[localIp,localIp,localIp]);
    assert.deepEqual(p.requests,['status','identity','confirm','status','identity','identity','stop']);
  }
});

test('duplicate reports share one transaction for the same session; no second write after completion',async t=>{
  const p=await peer(t);const opts={...candidate,signal:new AbortController().signal};
  const first=p.run(opts), duplicate=p.run({...opts});
  assert.equal(await p.run({...opts,mac:'02:03:04:05:06:07'}),'unverified');
  assert.deepEqual(await Promise.all([first,duplicate]),['confirmed','confirmed']);
  assert.equal(await p.run({...opts}),'confirmed');
  assert.deepEqual(p.writes,[query,query,stop]);
});

const changed=(buf,offset)=>{const copy=Buffer.from(buf);copy[offset]^=1;return copy;};
const immediateStatus=s=>s.write(statusFrame());
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};};

test('incomplete, malformed, doubled or oversized status never reaches neighbor verification or stop',async t=>{
  const invalidName=statusFrame();invalidName[6]=0xff;
  for(const frame of [Buffer.from('00000d0a','hex'),statusFrame().subarray(0,26),changed(statusFrame(),0),
    changed(statusFrame(),28), invalidName, Buffer.concat([statusFrame(),statusFrame()]), Buffer.alloc(65536)]) {
    const p=await peer(t,{status:s=>s.end(frame)});
    assert.equal(await p.run(candidate),'unverified');assert.deepEqual(p.requests,['status']);assert.deepEqual(p.writes,[query]);
  }
});

test('all scoped identity reads must match, including on the connected stop socket',async t=>{
  for(const [turn,found] of [[1,null],[1,'02:03:04:05:06:07'],[2,null],[2,'02:03:04:05:06:07'],[2,new Error('unavailable')],[3,null],[3,'02:03:04:05:06:07']]) {
    const p=await peer(t,{status:immediateStatus,neighbor:(_,n)=>{
      if(n!==turn) return mac;if(found instanceof Error) throw found;return found;
    }});
    assert.equal(await p.run(candidate),turn===1?'unverified':'not-sent');assert.deepEqual(p.writes,turn===1?[query]:[query,query]);
    assert.deepEqual(p.sources,Array(turn).fill(localIp));
  }
});

test('generic, truncated, padded, duplicate or mismatching replies never confirm or trigger a retry',async t=>{
  const fields=[0,1,2,2+name.length,3+name.length,9+name.length,ack.length-2,ack.length-1];
  for(const frame of [Buffer.from('00000d0a','hex'), Buffer.from('000010000d0a','hex'),ack.subarray(0,-1),
    ...fields.map(offset=>changed(ack,offset)), Buffer.concat([ack,Buffer.from([0])]),Buffer.concat([ack,ack]),Buffer.alloc(65536)]) {
    const p=await peer(t,{status:immediateStatus,reply:s=>s.end(frame)});
    const opts={...candidate,signal:new AbortController().signal};
    assert.equal(await p.run(opts),'unconfirmed');assert.equal(await p.run(opts),'unconfirmed');assert.deepEqual(p.writes,[query,query,stop]);
  }
});

test('abort or expiry during any lookup prevents its late result from authorizing a write',async t=>{
  for(const turn of [1,2,3]) for(const event of ['abort','deadline']) {
    const controller=new AbortController(),waiting=deferred(),release=deferred();let jobSignal;
    const p=await peer(t,{budgetMs:event==='deadline'?250:1500,status:immediateStatus,neighbor:async(ctx,n)=>{
      if(n===turn){jobSignal=ctx.signal;waiting.resolve();await release.promise;}return mac;
    }});
    const result=p.run({...candidate,signal:controller.signal});await waiting.promise;
    if(event==='abort') controller.abort();
    assert.equal(await result,turn===1?'unverified':'not-sent');assert.ok(jobSignal.aborted);release.resolve();await delay(20);
    assert.equal(p.sockets.size,0);assert.deepEqual(p.writes,turn===1?[query]:[query,query]);
  }
});

test('a delayed timer callback cannot extend the monotonic write budget',async t=>{
  const p=await peer(t,{budgetMs:200,status:immediateStatus,neighbor:(_,n)=>{
    if(n===2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,240);return mac;
  }});
  assert.equal(await p.run(candidate),'not-sent');assert.deepEqual(p.requests,['status','identity','confirm','status','identity']);
  assert.deepEqual(p.writes,[query,query]);
});

test('abort and deadline close a socket waiting for either reply',async t=>{
  for(const phase of ['status','stop']) for(const event of ['abort','deadline']) {
    const controller=new AbortController(),waiting=deferred();
    const silent=s=>{s.write(Buffer.from([phase==='stop'?0x70:0x60]));waiting.resolve();};
    const p=await peer(t,{budgetMs:event==='deadline'?250:1500,status:phase==='status'?silent:immediateStatus,reply:silent});
    const result=p.run({...candidate,signal:controller.signal});await waiting.promise;
    if(event==='abort') controller.abort();
    assert.equal(await result,phase==='status'?'unverified':'unconfirmed');await delay(20);
    assert.equal(p.sockets.size,0);assert.deepEqual(p.writes,phase==='status'?[query]:[query,query,stop]);
  }
});

test('an unsolicited reply seen while identity is pending cannot be used as an acknowledgement',async t=>{
  const p=await peer(t,{status:immediateStatus,onConnect:(s,index)=>{if(index===2)s.write(ack);},
    neighbor:async(_,turn)=>{if(turn===3) await delay(60);return mac;}});
  assert.equal(await p.run(candidate),'not-sent');await delay(80);assert.deepEqual(p.writes,[query,query]);
});

test('invalid or already cancelled candidates have no network effect',async t=>{
  const p=await peer(t);
  for(const override of [{ip:'localhost'},{ip:localIp},{mac:'01:02:03:04:05:06'},{localIp:'bad'},
    {confirmSmart:null},{beforeFinish:null},{onLink:null},{stopAt:0},{interface:''},{signal:{}},{signal:AbortSignal.abort()}]) assert.equal(await p.run({...candidate,...override}),'unverified');
  assert.deepEqual(p.sources,[]);assert.equal(await completion.completeSmart(null),'unverified');
});

test('an unapproved candidate or a late decision cannot send a finish',async t=>{
  for(const decision of [false,'yes',undefined]){
    const p=await peer(t,{status:immediateStatus});
    assert.equal(await p.run({...candidate,confirmSmart:async()=>decision}),'not-sent');
    assert.deepEqual(p.writes,[query]);
  }
  const pending=deferred(),decision=deferred(),controller=new AbortController();
  const p=await peer(t,{status:immediateStatus});
  const result=p.run({...candidate,signal:controller.signal,confirmSmart:()=>{pending.resolve();return decision.promise;}});
  await pending.promise;controller.abort();decision.resolve(true);
  assert.equal(await result,'not-sent');assert.deepEqual(p.writes,[query]);
});

test('a different name or firmware on fresh status cannot spend approval',async t=>{
  for(const offset of [2,6]){
    const p=await peer(t,{status:(s,index)=>{
      const frame=statusFrame();if(index===1)frame[offset]=offset===2?5:65;s.write(frame);
    }});
    assert.equal(await p.run(candidate),'not-sent');assert.deepEqual(p.writes,[query,query]);
  }
});

test('a changed route after approval or on the finish socket prevents the write',async t=>{
  for(const block of [2,3,4]){
    let checks=0;
    const p=await peer(t,{status:immediateStatus});
    const result=await p.run({...candidate,onLink:async()=>++checks!==block});
    assert.equal(result,'not-sent');assert.equal(checks,block);
    assert.deepEqual(p.writes,block===2?[query]:[query,query]);
  }
});

test('the original deadline fences a late affirmative native response',async t=>{
  const approval=deferred();let asked=false;
  const p=await peer(t,{status:immediateStatus});
  const result=await p.run({...candidate,stopAt:performance.now()+600,
    confirmSmart:()=>{asked=true;return approval.promise;}});
  assert.ok(asked);assert.equal(result,'not-sent');approval.resolve(true);await delay(20);
  assert.deepEqual(p.writes,[query]);
});
