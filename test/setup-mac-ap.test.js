import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import * as mac from '../app/src/setup-mac.js';
import { createAPBackend } from '../app/src/setup-ap.js';

const ap='192.168.1.1', local='192.168.1.23', id='en7', radio='02:00:00:aa:bb:44';
const row={interface:id,address:local,netmask:'255.255.255.0'};
const station=(name='Tittle-AP',bssid=radio)=>({interface:id,bssid,
  ssid64:name===null?'':Buffer.from(name).toString('base64')});
const scoped=`   route to: default\ndestination: default\n       mask: default\n    gateway: ${ap}\n  interface: ${id}\n      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>`;
const direct=`   route to: ${ap}\ndestination: ${ap}\n  interface: ${id}\n      flags: <UP,HOST,DONE,LLINFO,WASCLONED,IFSCOPE,IFREF,ROUTER>`;
const subnet=`   route to: ${ap}\ndestination: 192.168.1.0\n       mask: 255.255.255.0\n  interface: ${id}\n      flags: <UP,DONE,CLONING,STATIC>`;
// Native supplies association records. Only scoped/effective route lookups use run.
function fixture() {
  const f={stations:[station()],rows:[row],scoped,direct,calls:[],snapshots:[]};
  const binding={snapshot(...args){f.snapshots.push(args);return JSON.stringify(f.stations);}};
  f.inspect=signal=>mac.readMacAPRows({signal,binding,list:()=>f.rows,run:async(exe,args,opt)=>{
    f.calls.push({exe,args,opt});
    if(exe==='/sbin/route' && args.join(' ')===`-n get -ifscope ${id} default`) return {stdout:f.scoped};
    if(exe==='/sbin/route' && args.join(' ')===`-n get ${ap}`) { f.onRoute?.(opt.signal); return {stdout:f.direct}; }
    throw Error('unexpected OS call');
  }});
  return f;
}

test('Darwin preflight proves an exact station, source, scoped router and effective direct route before showing the form',async()=>{
  const f=fixture(), c=new AbortController();
  assert.equal(typeof mac.readMacAPRows,'function');
  const [binding]=await f.inspect(c.signal);
  assert.deepEqual(binding,{id,ssid:'Tittle-AP',address:local,gateway:ap,prefix:24,bssid:radio});
  assert.deepEqual(await createAPBackend({inventory:f.inspect,makeSocket:assert.fail,makeServer:assert.fail}).checkAP(),{ready:true});
  for(const {exe,args,opt} of f.calls){
    assert.equal(exe,'/sbin/route'); assert.ok(!opt.shell && opt.timeout>0 && opt.timeout<=2000 && opt.maxBuffer<=16384);
    assert.deepEqual(Object.keys(opt.env).sort(),['LC_ALL','PATH']); assert.doesNotMatch(args.join(' '),/fixture-secret/);
  }
  assert.ok(f.snapshots.length>0);assert.ok(f.snapshots.every(a=>a.length===2 && a[0]===true && a[1]===false));
  assert.equal(f.calls[0].opt.signal,c.signal);
});

test('plain Node Darwin backend without native binding stays manual, without any CLI or network probe',async()=>{
  const descriptor=Object.getOwnPropertyDescriptor(process,'platform');
  const seen=[];
  try {
    Object.defineProperty(process,'platform',{...descriptor,value:'darwin'});
    const api=createAPBackend({runFile(exe,args,opts,cb){seen.push(exe);cb(null,'[]');},makeSocket:assert.fail,makeServer:assert.fail});
    assert.deepEqual(await api.checkAP(),{ready:false});
    assert.deepEqual(seen,[]);
  } finally {Object.defineProperty(process,'platform',descriptor);}
});

function flow(f=fixture()) {
  const writes=[],connects=[],listens=[],sockets=[],server=new EventEmitter(),c=new AbortController();
  Object.assign(server,{listen(o){listens.push(o);queueMicrotask(()=>server.emit('listening'));},close(){this.closed=true;}});
  class Socket extends EventEmitter {
    constructor(){super();sockets.push(this);}
    connect(o){connects.push(o);this.localAddress=o.localAddress;this.remoteAddress=o.host;
      queueMicrotask(()=>{f.onConnect?.(connects.length); this.emit('connect');});}
    write(bytes,cb){writes.push(Buffer.from(bytes));cb();
      if(bytes[1]===9) queueMicrotask(()=>this.emit('data',Buffer.from([0,0,13,10])));
      if(bytes[1]===7) queueMicrotask(()=>{
        const peer=Object.assign(new Socket(),{localAddress:this.localAddress,remoteAddress:ap});
        server.emit('connection',peer);peer.emit('data',Buffer.from('700843756265000211223344550a01022a0d0a','hex'));
      });}
    destroy(){this.destroyed=true;}
  }
  const api=createAPBackend({inventory:f.inspect,makeSocket:()=>new Socket(),makeServer:()=>server,stepMs:1000,reportMs:1000});
  return {f,c,writes,connects,listens,sockets,server,check:api.checkAP,
    send:()=>api.runAP({ssid:'fixture-target',password:'fixture-secret',signal:c.signal,onStage:s=>f.onStage?.(s)})};
}
const refused={message:'Tittle AP setup could not be completed.'};
test('one fixture credential write and one final write, both source-bound; no OS call receives credentials',async()=>{
  const h=flow(); assert.deepEqual(await h.check(),{ready:true});
  assert.deepEqual(await h.send(),{ip:'10.1.2.42',mac:'02:11:22:33:44:55',completion:'confirmed'});
  assert.deepEqual(h.writes.map(b=>b[1]),[7,9]);
  assert.deepEqual(h.connects.map(o=>[o.localAddress,o.host,o.port]),[[local,ap,9999],[local,ap,9999]]);
  assert.deepEqual(h.listens.map(o=>[o.host,o.port]),[[local,9999]]);
  assert.doesNotMatch(JSON.stringify(h.f.calls),/fixture-target|fixture-secret/);
  assert.ok(h.f.snapshots.every(args=>args.length===2 && args[0]===true && args[1]===false));
  assert.ok(h.server.closed && h.sockets.every(s=>s.destroyed));
});

test('a different valid AP radio, source or prefix since form check cannot authorize any write',async()=>{
  for(const change of [f=>{f.stations=[station('Tittle-AP','02:00:00:aa:bb:55')];},f=>{f.rows=[{...row,netmask:'255.255.255.128'}];},
    f=>{f.rows=[{...row,address:'192.168.1.24'}];},f=>{f.stations=[station('Home')];}]) {
    const h=flow();assert.deepEqual(await h.check(),{ready:true});change(h.f);
    await assert.rejects(h.send(),refused);assert.deepEqual(h.writes,[]);assert.deepEqual(h.connects,[]);
  }
});

test('Wi-Fi change after connect or in the final pre-send stage blocks credential write, without retry',async()=>{
  for(const when of ['connected','sending-stage']) {
    const h=flow();assert.deepEqual(await h.check(),{ready:true});
    const change=()=>{h.f.stations=[station('Home')];};
    if(when==='connected') h.f.onConnect=change; else h.f.onStage=s=>{if(s==='sending-credentials')change();};
    await assert.rejects(h.send(),refused);assert.deepEqual(h.writes,[]);assert.equal(h.connects.length,1);
    assert.ok(h.server.closed && h.sockets.every(s=>s.destroyed));
  }
});
test('VPN route taking over while final socket connects prevents FIN; never replays credentials',async()=>{
  const h=flow();assert.deepEqual(await h.check(),{ready:true});
  h.f.onConnect=n=>{if(n===2) h.f.direct=direct.replace(id,'utun0');};
  assert.deepEqual(await h.send(),{ip:'10.1.2.42',mac:'02:11:22:33:44:55',completion:'unconfirmed'});assert.deepEqual(h.writes.map(b=>b[1]),[7]);assert.equal(h.connects.length,2);
  assert.ok(h.server.closed && h.sockets.every(s=>s.destroyed));
});

test('uncached direct subnet route works without ARP or priming a neighbor; a stable hidden BSSID is not a hidden SSID',async()=>{
  const f=fixture();f.direct=subnet;f.stations=[station('Tittle-AP',null)];
  assert.deepEqual(await flow(f).check(),{ready:true});
});

test('reject missing, hidden, approximate or ambiguous snapshot identities and invalid or multiply-owned addresses',async()=>{
  for(const stations of [[station(null)],[station('<redacted>')],[station('Tittle-AP ')],[station('tittle-ap')],
    [],[{interface:id,changed:true}],[station(),station()],
    [station(),{...station(),interface:'en8'}],[station(),{...station(null),interface:'en8'}],
    [station(),{...station(),interface:'en8'},{...station(),interface:'en8'}],
    [station(),{...station(),interface:null}]]) {
    const f=fixture();f.stations=stations;assert.deepEqual(await f.inspect(),[]);
    assert.deepEqual(f.calls,[]);
  }
  for(const rows of [[],[row,row],[row,{...row,address:'192.168.1.24'}],[row,{...row,interface:'utun0'}],
    [row,{...row,interface:'lo0',address:ap}],...['192.168.2.23','192.168.1.0','192.168.1.255',ap].map(address=>[{...row,address}]),
    ...['0.0.0.0','255.0.255.0','255.255.255.254','255.255.255.255'].map(netmask=>[{...row,netmask}])]) {
    const f=fixture();f.rows=rows;assert.deepEqual(await f.inspect(),[]);
    assert.deepEqual(f.calls,[]);
  }
});

test('scoped gateway and effective route must agree: no VPN, hop, reject, blackhole, local host, wrong prefix or duplicate field',async()=>{
  for(const bad of [scoped.replace(ap,'192.168.1.254'),scoped.replace(id,'utun0'),scoped.replace('mask: default','mask: 255.255.0.0'),
    scoped.replace('destination: default',`destination: ${ap}`),scoped.replace('UP','BLACKHOLE,UP'),scoped+'\ngateway: '+ap]) {
    const f=fixture();f.scoped=bad;assert.deepEqual(await f.inspect(),[],bad);
  }
  for(const bad of [direct.replace(id,'lo0'),direct.replace(id,'utun1'),direct+'\ninterface: '+id,direct+'\ngateway: 192.168.1.254',
    ...['GATEWAY','REJECT','BLACKHOLE','LOCAL','BROADCAST','MULTICAST'].map(flag=>direct.replace('UP',`UP,${flag}`)),
    direct.replace(`route to: ${ap}`,'route to: 192.168.1.254'),direct+'\nmask: 255.255.255.0',
    subnet.replace('192.168.1.0','192.168.2.0'),subnet.replace('255.255.255.0','255.255.0.0'),
    subnet.replace('UP','UP,GATEWAY'),subnet+'\ngateway: 192.168.1.254',scoped]) {
    const f=fixture();f.direct=bad;assert.deepEqual(await f.inspect(),[],bad);
  }
});

test('cancellation during an OS query stops before socket writes, discards late metadata and never retries',async()=>{
  const h=flow();assert.deepEqual(await h.check(),{ready:true});
  h.f.onStage=s=>{if(s==='sending-credentials') h.f.onRoute=signal=>{h.c.abort('private');assert.ok(signal.aborted);};};
  await assert.rejects(h.send(),{message:'Tittle AP setup was cancelled.'});assert.equal(h.writes.length,0);
  assert.equal(h.connects.length,1);assert.ok(h.server.closed && h.sockets.every(s=>s.destroyed));
  const f=fixture();assert.deepEqual(await f.inspect(AbortSignal.abort()),[]);assert.deepEqual(f.calls,[]);assert.deepEqual(f.snapshots,[]);
});

test('a socket losing its bound endpoint during the metadata read cannot write',async()=>{
  for(const which of [1,2]) {
    const h=flow();assert.deepEqual(await h.check(),{ready:true});
    h.f.onConnect=n=>{if(n===which)h.f.onRoute=()=>{h.sockets.at(-1).localAddress=undefined;};};
    if(which===1) await assert.rejects(h.send(),refused);
    else assert.deepEqual(await h.send(),{ip:'10.1.2.42',mac:'02:11:22:33:44:55',completion:'unconfirmed'});
    assert.deepEqual(h.writes.map(b=>b[1]),which===1?[]:[7]);
  }
});
