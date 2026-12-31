import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import * as api from '../app/src/setup-ap-completion.js';

const ip='10.1.2.42', mac='02:11:22:33:44:55';
const nic={interface:'Home WLAN', address:'10.1.2.3', netmask:'255.255.255.0'};
const status=Buffer.alloc(29);status.set([0x60,2,5,0,0,0]);status.write('Cube',6);status.set([13,10],27);
const query=Buffer.from('6001000d0a','hex'), fin=Buffer.from('70090d0a','hex'), ack=Buffer.from('00000d0a','hex');
function fixture({onWrite, neighbor=async()=>mac, list=()=>[nic], direct=async()=>true, budgetMs=500, onConnect}={}) {
  const writes=[], connects=[], identities=[], sockets=[], reads=[];
  class Socket extends EventEmitter {
    constructor(){super();sockets.push(this);}
    connect(opts){connects.push(opts);this.localAddress=opts.localAddress;this.remoteAddress=opts.host;
      queueMicrotask(()=>{onConnect?.(this,connects.length);this.emit('connect');});}
    write(bytes,cb){writes.push(Buffer.from(bytes));queueMicrotask(()=>{
      cb?.(); if(onWrite) onWrite(this,writes.length);
      else {const frame=writes.length===1?status:ack;this.emit('data',frame.subarray(0,2));this.emit('data',frame.subarray(2));}
    });return true;}
    destroy(){this.destroyed=true;}
  }
  assert.equal(typeof api.createAPCompletion,'function');
  const backend=api.createAPCompletion({list,direct:async ctx=>{reads.push(ctx);return direct(ctx,reads.length);},
    neighbor:async ctx=>{identities.push(ctx);return neighbor(ctx,identities.length);},makeSocket:()=>new Socket(),budgetMs});
  return {...backend,writes,connects,identities,sockets,reads};
}
test('manual Check cube only performs fresh bound status and scoped identity',async()=>{
  assert.equal(typeof api.verifyAPOnLan,'function');
  const f=fixture();
  assert.deepEqual(await f.verifyAPOnLan({ip}),{ip,mac,name:'Cube',firmware:'2.5'});
  assert.deepEqual(f.writes,[query]);assert.deepEqual(f.connects,[{host:ip,port:9999,localAddress:nic.address,family:4}]);
  assert.equal(f.identities.length,1);const ctx=f.identities[0];
  assert.deepEqual([ctx.ip,ctx.localIp,ctx.interface],[ip,nic.address,nic.interface]);assert.ok(ctx.signal.aborted);
  assert.ok(f.sockets.every(s=>s.destroyed));
});

test('Finish independently binds status then one FIN, checking scoped MAC before each decision',async()=>{
  assert.equal(typeof api.finishAPOnLan,'function');
  const f=fixture();
  assert.equal(await f.finishAPOnLan({ip,mac,ssid:'forbidden',password:'never'}),'confirmed');
  assert.deepEqual(f.writes,[query,fin]);assert.deepEqual(f.connects,Array(2).fill({host:ip,port:9999,localAddress:nic.address,family:4}));
  assert.equal(f.identities.length,2);assert.ok(f.sockets.every(s=>s.destroyed));
  assert.doesNotMatch(JSON.stringify(f.identities),/forbidden|never/);
});

test('requires one directly attached private subnet with valid hosts, including all competing aliases',async()=>{
  for(const [target,rows] of [
    ...['8.8.8.8','192.168.1.1','127.0.0.1','169.254.2.2','10.1.2.0','10.1.2.255',nic.address,'10.8.8.2'].map(target=>[target,[nic]]),
    [ip,[nic,{...nic,internal:true,address:ip}]],[ip,[nic,{...nic,interface:'Other'}]],
    [ip,[{...nic,address:'10.1.2.0'}]],[ip,[{...nic,address:'10.1.2.255'}]],
    [ip,[{...nic,netmask:'255.0.255.0'}]],[ip,[{...nic,netmask:'0.0.0.0'}]],
    [ip,[{...nic,netmask:'255.255.255.254'}]], [ip,[nic,{...nic,netmask:'255.255.255.255'}]],
    [ip,[{...nic,interface:''}]], [ip,[{...nic,internal:true}]],
  ]) {
    const f=fixture({list:()=>rows});assert.equal(await f.verifyAPOnLan({ip:target}),null,JSON.stringify([target,rows]));
    assert.deepEqual(f.connects,[]);assert.deepEqual(f.identities,[]);
  }
});

test('effective route uses fixed native read and refuses competing or routed paths on Windows and Mac',async()=>{
  assert.equal(typeof api.readDirectRoute,'function');
  const ctx={ip,localIp:nic.address,netmask:nic.netmask,interface:'en7',signal:new AbortController().signal};
  const src={IPAddress:nic.address,InterfaceAlias:'en7',InterfaceIndex:7,NextHop:null,DestinationPrefix:null};
  const hop={InterfaceAlias:'en7',InterfaceIndex:7,NextHop:'0.0.0.0',DestinationPrefix:'10.1.2.0/24',IPAddress:null};
  for(const [rows,ok] of [[[src,hop],true],[[src,hop,hop],false],[[src,{...hop,NextHop:'10.1.2.1'}],false],
    [[{...src,IPAddress:'10.1.2.7'},hop],false],[[src,{...hop,InterfaceIndex:8}],false],[[src,{...hop,DestinationPrefix:'0.0.0.0/0'}],false]]) {
    const actual=await api.readDirectRoute(ctx,{platform:'win32',root:'C:/Windows',run:async(exe,args,opts)=>{
      assert.match(exe,/System32.*powershell\.exe$/i);assert.match(args.at(-1),/Find-NetRoute -RemoteIPAddress \$env:/);
      assert.doesNotMatch(args.at(-1),/10\.1\.2/);assert.ok(!opts.shell && opts.signal===ctx.signal);
      return {stdout:JSON.stringify(rows)};
    }});assert.equal(actual,ok);
  }
  const subnet=`route to: ${ip}\ndestination: 10.1.2.0\nmask: 255.255.255.0\ninterface: en7\nflags: <UP,DONE,CLONING,STATIC>`;
  const host=`route to: ${ip}\ndestination: ${ip}\ninterface: en7\ngateway: 2:11:22:33:44:55\nflags: <UP,HOST,DONE,LLINFO,WASCLONED,IFSCOPE,IFREF>`;
  for(const [stdout,ok] of [[subnet,true],[host,true],[subnet.replace('en7','utun1'),false],
    [subnet.replace('UP','UP,GATEWAY'),false],[host.replace('2:11:22:33:44:55','10.1.2.1'),false],
    [host.replace('2:11:22:33:44:55','2:11:22:33:44:99'),false],
    [subnet+'\ninterface: en7',false],[subnet.replace('10.1.2.0','10.3.4.0'),false],[subnet.replace('255.255.255.0','255.0.0.0'),false]]) {
    const actual=await api.readDirectRoute({...ctx,mac},{platform:'darwin',run:async(exe,args,opts)=>{
      assert.equal(exe,'/sbin/route');assert.deepEqual(args,['-n','get',ip]);assert.equal(opts.signal,ctx.signal);return {stdout};
    }}); assert.equal(actual,ok,stdout);
  }
});

test('absent, wrong or stale identity never authorizes FIN',async()=>{
  for(const supplied of [undefined,null,'','00:00:00:00:00:00','ff:01:02:03:04:05','02:11:22:33:44:55x']) {
    const f=fixture();assert.equal(await f.finishAPOnLan({ip,mac:supplied}),'unverified');assert.deepEqual(f.connects,[]);
  }
  for(const n of [1,2]) for(const bad of [null,'02:33:33:33:33:33',Error('unavailable')]) {
    const f=fixture({neighbor:(_,i)=>{if(i!==n)return mac;if(bad instanceof Error)throw bad;return bad;}});
    assert.equal(await f.finishAPOnLan({ip,mac}),'unverified');assert.deepEqual(f.writes,[query]);
  }
});
test('malformed status is never promoted; no device-info fallback',async()=>{
  for(const frame of [Buffer.from('7004000d0a','hex'),Buffer.alloc(29),status.subarray(0,26),Buffer.concat([status,status])]) {
    const f=fixture({onWrite(s){s.emit('data',frame);s.emit('end');}});
    assert.equal(await f.verifyAPOnLan({ip}),null);assert.deepEqual(f.writes,[query]);assert.deepEqual(f.identities,[]);
  }
});
test('ambiguous FIN receipt is not retried',async()=>{
  for(const frame of [null,ack.subarray(0,3),Buffer.from([0,13,10,0]),Buffer.concat([ack,ack])]) {
    const f=fixture({budgetMs:40,onWrite(s,n){if(n===1)s.emit('data',status);else if(frame){s.emit('data',frame);s.emit('end');}}});
    assert.equal(await f.finishAPOnLan({ip,mac}),'unconfirmed');assert.deepEqual(f.writes,[query,fin]);
    assert.ok(f.sockets.every(s=>s.destroyed));
  }
});
test('cancellation, deadline, route and endpoint changes leave no late write',async()=>{
  for(const event of ['cancel','deadline','route','interface','endpoint','unsolicited']) {
    let rows=[nic];const c=new AbortController(), waiting=Promise.withResolvers(),release=Promise.withResolvers();
    const f=fixture({budgetMs:event==='deadline'?120:1000,list:()=>rows,direct:(_,n)=>!(event==='route' && n===3),
      onConnect(s,n){if(n===2 && event==='unsolicited') s.emit('data',ack);},
      neighbor:async (ctx,n)=>{
        if(n===2){
          if(event==='interface') rows=[{...nic,interface:'Other'}];
          if(event==='endpoint') f.sockets.at(-1).remoteAddress='10.1.2.8';
          if(['cancel','deadline'].includes(event)){waiting.resolve(ctx.signal);await release.promise;}
        } return mac;
      }});
    const result=f.finishAPOnLan({ip,mac,signal:c.signal});
    if(['cancel','deadline'].includes(event)) {
      const lifetime=await waiting.promise;if(event==='cancel')c.abort();
      assert.equal(await result,'unverified');assert.ok(lifetime.aborted);release.resolve();await new Promise(r=>setImmediate(r));
    } else assert.equal(await result,'unverified');
    assert.deepEqual(f.writes,[query]);assert.ok(f.sockets.every(s=>s.destroyed));
  }
  const c=new AbortController(), f=fixture({onWrite(s,n){if(n===1)s.emit('data',status);else c.abort();}});
  assert.equal(await f.finishAPOnLan({ip,mac,signal:c.signal}),'unconfirmed');assert.deepEqual(f.writes,[query,fin]);
  const pre=fixture();assert.equal(await pre.verifyAPOnLan({ip,signal:c.signal}),null);assert.deepEqual(pre.connects,[]);
});

test('effective route is revalidated across status connect and after final neighbor lookup',async()=>{
  for(const phase of ['status-connect','verify-identity','finish-identity']) {
    let direct=true;
    const f=fixture({direct:()=>direct,onConnect(s,n){if(phase==='status-connect' && n===1)direct=false;},
      neighbor:(_,n)=>{if(phase==='verify-identity' || (phase==='finish-identity' && n===2)) direct=false;return mac;}});
    if(phase==='finish-identity') assert.equal(await f.finishAPOnLan({ip,mac}),'unverified');
    else assert.equal(await f.verifyAPOnLan({ip}),null);
    assert.deepEqual(f.writes,phase==='status-connect'?[]:[query]);
  }
});

test('Windows reads route rows with the actual fixed PowerShell program against fixtures only', {skip:process.platform!=='win32'}, async()=>{
  const {promisify}=await import('node:util'), {execFile}=await import('node:child_process');
  const ctx={ip,localIp:nic.address,interface:nic.interface,netmask:nic.netmask};
  let calls=0;
  const ok=await api.readDirectRoute(ctx,{run:async(exe,args,opts)=>{
    calls++;const script=args.at(-1);
    assert.deepEqual([...new Set(script.match(/\b[A-Za-z]+-[A-Za-z]+\b/g))].sort(),['ConvertTo-Json','Find-NetRoute','Select-Object']);
    const fixture=`function Find-NetRoute {param($RemoteIPAddress);if($RemoteIPAddress -ne '${ip}'){throw 'unexpected address'}
      [pscustomobject]@{IPAddress='${nic.address}';InterfaceAlias='${nic.interface}';InterfaceIndex=7}
      [pscustomobject]@{NextHop='0.0.0.0';DestinationPrefix='10.1.2.0/24';InterfaceAlias='${nic.interface}';InterfaceIndex=7} }`;
    return promisify(execFile)(exe,[...args.slice(0,-1),fixture+'\n'+script],opts);
  }}); assert.equal(calls,1);assert.equal(ok,true);
});

test('missing request or signal never invokes either transport',async()=>{
  for(const args of [null,{}, {ip:'invalid',mac},{ip,mac,signal:{}}]){
    const f=fixture();assert.equal(await f.verifyAPOnLan(args),null);assert.equal(await f.finishAPOnLan(args),'unverified');assert.deepEqual(f.connects,[]);
  }
});

test('loopback peer receives only status and one FIN on separate TCP connections',async t=>{
  const {Socket,createServer}=await import('node:net'), {once}=await import('node:events');
  // macOS does not assign 127.0.0.2 by default. Distinct ephemeral source ports
  // and the listener port separate the two peers; no loopback alias is needed.
  const target='127.0.0.1', source='127.0.0.1',received=[],sockets=new Set();
  const server=createServer(peer=>{
    const i=received.push(Buffer.alloc(0))-1;sockets.add(peer);peer.on('error',()=>{});peer.on('close',()=>sockets.delete(peer));
    assert.equal(peer.remoteAddress,source);
    peer.on('data',chunk=>{
      received[i]=Buffer.concat([received[i],chunk]);
      if(received[i].equals(i===0?query:fin)){
        const frame=i===0?status:ack;peer.write(frame.subarray(0,2));setTimeout(()=>peer.end(frame.subarray(2)),10);
      }
    });
  });
  server.listen(0,target);await once(server,'listening');
  t.after(async()=>{for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));});
  // Translate only the two fixture endpoints, so production RFC1918 and socket
  // endpoint guards remain enabled without contacting a LAN or touching routes.
  class Loopback extends Socket {
    connect({host,port,localAddress,family}){
      assert.deepEqual([host,port,localAddress,family],[ip,9999,nic.address,4]);
      return super.connect({host:target,port:server.address().port,localAddress:source,family});
    }
    get remoteAddress(){return super.remoteAddress===target?ip:undefined;}
    get localAddress(){return super.localAddress===source?nic.address:undefined;}
  }
  const f=api.createAPCompletion({list:()=>[nic],neighbor:async()=>mac,direct:async()=>true,makeSocket:()=>new Loopback()});
  assert.equal(await f.finishAPOnLan({ip,mac}),'confirmed');assert.deepEqual(received,[query,fin]);
});
