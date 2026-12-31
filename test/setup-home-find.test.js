import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createSetupSession,smartOperation} from '../app/src/setup-session.js';
import {readDirectRoute} from '../app/src/setup-ap-completion.js';
import {readWindowsNeighbor} from '../app/src/setup-smart-completion.js';
import {createHomeFinder,findHomeDevices} from '../app/src/setup-home-find.js';

// The Windows helper constructs its command path even when execFile is faked.
const missingRoot=process.env.SystemRoot===undefined;
test.before(()=>{if(missingRoot)process.env.SystemRoot='C:/Windows';});
test.after(()=>{if(missingRoot)delete process.env.SystemRoot;});

const ssid='Hôme ', ip='10.3.5.19', mac='02:ab:cd:00:00:19', id='1a123456-1234-1234-1234-123456789abc';
const nic={interface:'Wi-Fi',address:'10.3.5.3',netmask:'255.255.255.0'};
const wlan={interface:nic.interface,localIp:nic.address,ssid64:Buffer.from(ssid).toString('base64')};
const adapter={Name:nic.interface,InterfaceType:71,HardwareInterface:true,InterfaceGuid:id};
const result={networkReady:true,devices:[{ip,mac,name:'Current cube',firmware:'2.10'}]};
const noLink={networkReady:false,devices:[]}, empty={networkReady:true,devices:[]};
const status=Buffer.alloc(29);status.set([0x60,2,10]);status.write('Current cube',6);status.set([13,10],27);
function fixture(options={}) {
  const calls=[];
  class Status extends EventEmitter {
    connect(opts){calls.push(['connect',opts]);this.localAddress=opts.localAddress;this.remoteAddress=opts.host;queueMicrotask(()=>this.emit('connect'));}
    write(frame){calls.push(['write',frame.toString('hex')]);queueMicrotask(()=>this.emit('data',options.frame??status));}
    destroy(){this.destroyed=true;}
  }
  const env={platform:'win32',list:()=>[nic],run:async(file,args,opts)=>{
    calls.push(['native',args,opts]);
    if(args.at(-1).includes('LumatessWlan')) return {stdout:JSON.stringify([wlan])};
    if(args.at(-1).includes('Get-NetAdapter')) return {stdout:JSON.stringify([adapter])};
    throw Error('unexpected command');},root:'C:/Windows',makeSocket:()=>new Status(),direct:async ctx=>{calls.push(['route',ctx]);return true;},
    neighbor:async ctx=>{calls.push(['neighbor',ctx]);return mac;},makeUdp:()=>{calls.push(['udp']);throw Error('fixture has no listener');},
    makeServer:()=>{throw Error('fixture has no server');},...options};
  return {find:createHomeFinder(env),calls};
}
test('known address returns only current status and matching link identity without discovery',async()=>{
  assert.equal(typeof findHomeDevices,'function');
  const f=fixture();assert.deepEqual(await f.find({ssid,ip,mac:mac.toUpperCase(),interfaceId:id.toUpperCase()}),result);
  assert.deepEqual(f.calls.filter(x=>x[0]==='connect'),[['connect',{host:ip,localAddress:nic.address,port:9999,family:4}]]);
  assert.deepEqual(f.calls.filter(x=>x[0]==='write'),[['write','6001000d0a']]);
  assert.deepEqual(f.calls.filter(x=>x[0]==='neighbor').map(([,c])=>[c.ip,c.localIp,c.interface]),[[ip,nic.address,nic.interface]]);
  assert.ok(!f.calls.some(x=>x[0]==='udp'));
});
function info(address=ip,identity=mac){return Buffer.from([0x70,4,...Buffer.from('Untrusted name'),0,
  ...identity.split(':').map(x=>parseInt(x,16)),...address.split('.').map(Number),13,10]);}
function radios(emit,extra={}){
  const log=[];let udp,server;
  class Receiver extends EventEmitter{
    constructor(kind){super();this.kind=kind;}
    open(o,cb){log.push([this.kind,o]);this.endpoint={address:o.address??o.host,port:o.port};queueMicrotask(cb);}
    bind(o,cb){this.open(o,cb);}
    listen(o,cb){this.open(o,cb);}
    address(){return this.endpoint;}
    close(){this.closed=true;}
    setBroadcast(v){log.push(['broadcast',v]);}
    send(b,port,host,cb){log.push(['send',b.toString('hex'),port,host]);queueMicrotask(()=>{cb?.();emit({udp,server});});}
  }
  const f=fixture({scanMs:12,makeUdp:()=>udp=new Receiver('udp'),makeServer:cb=>{server=new Receiver('tcp');server.on('connection',cb);return server;},...extra});
  return {...f,log,closed:()=>udp?.closed && server?.closed};
}
const report=(udp,address=ip,identity=mac,source=address)=>udp.emit('message',info(address,identity),{address:source,family:'IPv4'});
test('stale IP falls back to one bound broadcast, verifying fresh status and the expected MAC at its new address',async()=>{
  const old='10.3.5.79'; const f=radios(({udp})=>report(udp),{neighbor:async({ip:addr})=>addr===ip?mac:'02:aa:aa:aa:aa:aa'});
  assert.deepEqual(await f.find({ssid,ip:old,mac}),result);
  assert.deepEqual(f.calls.filter(x=>x[0]==='connect').map(x=>x[1].host),[old,ip]);
  assert.deepEqual(f.calls.filter(x=>x[0]==='write').map(x=>x[1]),['6001000d0a','6001000d0a']);
  const binds=Object.fromEntries(f.log.filter(([kind])=>['udp','tcp'].includes(kind)));
  assert.deepEqual([binds.udp.address,binds.udp.port,binds.udp.exclusive],[nic.address,12345,true]);
  assert.deepEqual([binds.tcp.host,binds.tcp.port,binds.tcp.exclusive],[nic.address,9999,true]);
  assert.deepEqual(f.log.filter(x=>x[0]==='send'),[['send','70040a0305030d0a',10000,'10.3.5.255']]);assert.ok(f.closed());
});
test('a late home discovery reply leaves a full quiet interval before verification',async()=>{
  let at,checked;
  const f=radios(({udp})=>{at=performance.now();report(udp);},{neighbor:async()=>{checked=performance.now();return mac;}});
  assert.deepEqual(await f.find({ssid}),result);
  assert.ok(checked-at>=250,`verification completed in ${checked-at} ms`);
  assert.deepEqual(f.calls.filter(x=>x[0]==='write'),[['write','6001000d0a']]);
});
test('repeated identical discovery callbacks represent one hint, not a collision',async()=>{
  const f=radios(({udp})=>{report(udp);report(udp);});assert.deepEqual(await f.find({ssid}),result);
  assert.equal(f.calls.filter(x=>x[0]==='connect').length,1);
});
function windows(w,h=[adapter]){return async(file,args,opts)=>{
  assert.ok(!opts.shell && opts.timeout>0 && opts.maxBuffer<=65536 && opts.signal instanceof AbortSignal);
  const value=args.at(-1).includes('LumatessWlan')?w:h;
  return {stdout:JSON.stringify(typeof value==='function'?value():value)};};}
test('exact SSID bytes, one physical WLAN and the AP sender GUID are mandatory when supplied',async()=>{
  for(const opts of [{ssid:'Hôme'},{ssid:'hôme '},{ssid:'Ho\u0302me '},{ssid:'Tittle-AP'},
    {interfaceId:nic.interface},{interfaceId:id.replace('1a','aa')},{interfaceId:''},{mac:'not-a-mac'}]){
    const f=fixture();assert.deepEqual(await f.find({ssid,ip,mac,...opts}),noLink);
    assert.ok(!f.calls.some(x=>['udp','connect'].includes(x[0])));
  }
  for(const [w,h] of [[[wlan],[{...adapter,HardwareInterface:false}]],[[wlan],[{...adapter,InterfaceType:6}]],
    [[wlan],[adapter,adapter]],[[wlan,wlan],[adapter]],[[{...wlan,localIp:'10.3.5.5'}],[adapter]],
    [[{...wlan,ssid64:' ' }],[adapter]],[[wlan],[{...adapter,InterfaceGuid:'missing'}]]]){
    const f=fixture({run:windows(w,h)});assert.deepEqual(await f.find({ssid,ip,mac}),noLink);
    assert.ok(!f.calls.some(x=>['udp','connect'].includes(x[0])));
  }
  const other={interface:'WLAN2',address:'10.6.0.10',netmask:nic.netmask};
  const f=fixture({run:windows([wlan,{...wlan,interface:other.interface,localIp:other.address}],
    [adapter,{...adapter,Name:other.interface,InterfaceGuid:id.replace('1a','aa')}]),list:()=>[nic,other]});
  assert.deepEqual(await f.find({ssid,ip,mac}),noLink);
  assert.deepEqual(await f.find({ssid,ip,mac,interfaceId:id}),result);
});
test('Darwin uses the associated CoreWLAN interface and exact SSID; no fallback to another adapter',async()=>{
  const snapshots=[], binding={snapshot(...args){snapshots.push(args);return JSON.stringify([{interface:'en0',ssid64:wlan.ssid64}]);}};
  const f=fixture({platform:'darwin',binding,list:()=>[{...nic,interface:'en0'}]});
  assert.deepEqual(await f.find({ssid:ssid.trimEnd(),ip,mac,interfaceId:'en0'}),noLink);
  assert.deepEqual(await f.find({ssid,ip,mac,interfaceId:'en1'}),noLink);
  assert.ok(!f.calls.some(x=>['connect','udp','write'].includes(x[0])));
  assert.deepEqual(await f.find({ssid,ip,mac,interfaceId:'en0'}),result);
  assert.ok(snapshots.length>0);assert.ok(snapshots.every(args=>args.length===2 && args[0]===true && args[1]===false));
  assert.ok(!f.calls.some(x=>x[0]==='native'));
  const linux=fixture({platform:'linux'});assert.deepEqual(await linux.find({ssid}),noLink);assert.deepEqual(linux.calls,[]);
});
test('ambiguous source, malformed mask, public, overlapping or locally owned subnet refuses I/O',async()=>{
  for(const rows of [[{...nic,internal:true}],[nic,nic],[nic,{...nic,interface:'utun1',address:'10.3.5.131',netmask:'255.255.255.128'}],
    [nic,{interface:'loopback',address:ip,netmask:'255.255.255.255',internal:true}],
    [{...nic,netmask:'255.0.255.0'}],[{...nic,address:'8.8.8.8'}],[{...nic,netmask:'255.255.255.254'}]]){
    const f=fixture({list:()=>rows});assert.deepEqual(await f.find({ssid,ip,mac}),noLink);assert.ok(!f.calls.some(x=>['udp','connect'].includes(x[0])));
  }
  const wide=fixture({list:()=>[{...nic,netmask:'255.255.0.0'}]});assert.deepEqual(await wide.find({ssid}),empty);
  assert.ok(!wide.calls.some(x=>['udp','connect'].includes(x[0])));
});
test('discard duplicate IP, duplicate MAC, repeated identities and overflowing batches instead of reporting a first hit',async()=>{
  for(const more of [udp=>report(udp,ip,'02:ab:00:00:00:01'),udp=>report(udp,'10.3.5.20'),
    udp=>{for(let i=1;i<=9;i++)report(udp,`10.3.5.${30+i}`,`02:cd:00:00:00:0${i}`);},
    udp=>{for(let i=0;i<65;i++)udp.emit('message',Buffer.alloc(0),{}); }]){
    const f=radios(({udp})=>{report(udp);more(udp);});assert.deepEqual(await f.find({ssid}),empty);
    assert.ok(f.closed());assert.ok(!f.calls.some(x=>x[0]==='connect'));
  }
});
test('source, destination scope, packet shape, status and fresh MAC independently gate candidates',async()=>{
  for(const make of [()=>[info(), '10.3.5.20'],()=>[info('8.8.8.8'),'8.8.8.8'],()=>[info(nic.address),nic.address],
    ()=>[info('10.3.5.255'),'10.3.5.255'],()=>[info('10.3.5.0'),'10.3.5.0'],()=>[info(ip,'ff:ff:ff:ff:ff:ff'),ip],
    ()=>[Buffer.concat([info(),Buffer.from([0])]),ip],()=>[Buffer.alloc(1024),ip],()=>{const b=info();b[1]=8;return [b,ip];}]){
    const f=radios(({udp})=>{const [b,address]=make();udp.emit('message',b,{address,family:'IPv4'});});
    assert.deepEqual(await f.find({ssid}),empty);assert.ok(!f.calls.some(x=>x[0]==='connect'));
  }
  for(const extra of [{neighbor:async()=>null},{neighbor:async()=>'02:cd:00:00:00:01'},
      {frame:Buffer.alloc(29)},{direct:async()=>false}]){
    const f=radios(({udp})=>report(udp),extra);assert.deepEqual(await f.find({ssid}),empty);
    assert.ok(f.calls.filter(x=>x[0]==='write').every(x=>x[1]==='6001000d0a'));
  }
  const f=radios(({udp})=>report(udp));assert.deepEqual(await f.find({ssid,ip:'8.8.8.8',mac:'02:cd:00:00:00:01'}),empty);
  assert.ok(!f.calls.some(x=>x[0]==='connect'));
});
test('TCP discovery accepts fragmented announcements only from the verified local socket and matching remote peer',async()=>{
  for(const [local,remote,want] of [[nic.address,ip,result],['0.0.0.0',ip,empty],[nic.address,'10.3.5.20',empty]]){
    let destroyed=false;
    const f=radios(({server})=>{const s=Object.assign(new EventEmitter(),{localAddress:local,remoteAddress:remote,destroy(){destroyed=true;}});
      server.emit('connection',s);s.emit('data',info().subarray(0,2));s.emit('data',info().subarray(2));s.emit('end');});
    assert.deepEqual(await f.find({ssid}),want);assert.ok(destroyed && f.closed());
  }
});
test('cancel and deadline release sockets and block late work; overlapping calls cannot start discovery',async()=>{
  for(const cancel of [true,false]){
    let enter;const started=new Promise(r=>enter=r), c=new AbortController();
    const f=radios(()=>enter(),{scanMs:1200,budgetMs:100});const work=f.find({ssid,signal:c.signal});await started;
    assert.deepEqual(await f.find({ssid}),noLink);if(cancel)c.abort();assert.deepEqual(await work,noLink);assert.ok(f.closed());
    assert.ok(!f.calls.some(x=>x[0]==='connect'));
  }
  const f=fixture({run:()=>new Promise(()=>{}),budgetMs:15});assert.deepEqual(await f.find({ssid}),noLink);
});
test('losing the association after connect prevents even a status write on the replacement network',async()=>{
  let associated=true; const f=fixture({run:windows(()=>associated?[wlan]:[]),direct:async()=>{associated=false;return true;}});
  assert.deepEqual(await f.find({ssid,ip,mac}),noLink);assert.ok(!f.calls.some(x=>x[0]==='write'));
});
test('refuse duplicated hardware GUID even if only one of its names emitted WLAN hints',async()=>{
  const f=fixture({run:windows([wlan],[adapter,{...adapter,Name:'Other WLAN'}])});
  assert.deepEqual(await f.find({ssid,ip,mac,interfaceId:id}),noLink);
  assert.ok(!f.calls.some(x=>x[0]==='connect'));
});
test('recheck the association after binding before broadcast and close both listeners if it changed',async()=>{
  let reads=0; const f=radios(()=>{}, {run:windows(()=>++reads===1?[wlan]:[])});
  assert.deepEqual(await f.find({ssid}),noLink);assert.ok(!f.log.some(x=>x[0]==='send'));assert.ok(f.closed());
});
test('one MAC observed on two different peers invalidates the candidate batch',async()=>{
  const f=radios(({udp})=>{report(udp);report(udp,'10.3.5.77','02:ab:cd:00:00:77');});
  assert.deepEqual(await f.find({ssid}),empty);
});
// Both native inventories are mocked, including the passive neighbor cache.
function handoffFixture(platform,{peers=[[ip,mac]],frame=status,observed=mac,nativeProof=false}={}) {
  const windowsHost=platform==='win32', name=windowsHost?'Wi-Fi':'en7';
  const rows=()=>[{...nic,interface:name}], native=windows([wlan]);
  const run=async(file,args,opts)=>{
    if(file.endsWith('arp.exe')){
      assert.deepEqual(args,args.length===4?['-a',ip,'-N',nic.address]:['-a','-N',nic.address]);
      return {stdout:`Interface: ${nic.address} --- 0xc\n  Internet Address      Physical Address      Type\n`+
        peers.map(([a,m])=>`  ${a}   ${m.replaceAll(':','-')}   dynamic`).join('\n')};
    }
    if(file==='/usr/sbin/arp'){
      assert.deepEqual(args,args.length===4?['-n','-i',name,ip]:['-an','-i',name]);
      return {stdout:peers.map(([a,m])=>`? (${a}) at ${m.split(':').map(x=>parseInt(x,16).toString(16)).join(':')} on ${name} ifscope [ethernet]`).join('\n')};
    }
    if(file==='/sbin/route'){
      assert.deepEqual(args,['-n','get',ip]);return {stdout:`route to: ${ip}\ndestination: ${ip}\ninterface: ${name}\ngateway: ${mac}\nflags: <UP,HOST,DONE,LLINFO,WASCLONED,IFSCOPE,IFREF>`};
    }
    if(args.at(-1).includes('Find-NetRoute')){
      assert.equal(opts.env.LUMATESS_PEER,ip);const scope={InterfaceAlias:name,InterfaceIndex:2};
      return {stdout:JSON.stringify([{...scope,IPAddress:nic.address},{...scope,NextHop:'0.0.0.0',DestinationPrefix:'10.3.5.0/24'}])};
    }
    if(windowsHost)return native(file,args,opts);
    throw Error('unexpected Darwin utility');
  };
  const binding={snapshot:()=>JSON.stringify([{interface:name,ssid64:wlan.ssid64}])};
  const opts={platform,root:'C:/Windows',run,list:rows,...(windowsHost?{}:{binding})};
  return fixture({...opts,frame,neighbor:async()=>observed,...(nativeProof?{direct:c=>readDirectRoute(c,opts),
    neighbor:windowsHost?c=>readWindowsNeighbor(c,opts):undefined}:{})});
}
for(const platform of ['win32','darwin']){
  test(`${platform}: no-report handoff needs a live visit and proof, not a named choice`,async()=>{
    const f=handoffFixture(platform,{nativeProof:true});let provision=0;const saved=[];
    const visit=smartOperation(performance.now()+60000,'ap');
    const s=createSetupSession({smartOperation:()=>visit,runAP:async o=>{
      provision++;o.onAPBinding(platform==='win32'?id:'en7');return {ip:null,completion:'unconfirmed'};
    },findHomeDevices:f.find,saveDevice:d=>saved.push(d)});
    try{
      const fields={method:'ap',ssid,password:'fixture-only',confirmed:true};
      await assert.rejects(s.handle('start',fields),/no longer active/);
      const job=await s.handle('start',{...fields,operation:visit.id}),key={id:job.id};
      assert.ok(visit.deliver(performance.now()));await new Promise(r=>setImmediate(r));
      assert.equal((await s.handle('status',key)).state,'ap-finish-unconfirmed');assert.equal(provision,1);
      await assert.rejects(s.handle('ap-find',key));
      await assert.rejects(s.handle('ap-choose',{...key,choice:'untrusted'}));
      await assert.rejects(s.handle('ap-return',{...key,operation:visit.id},undefined,visit.id),/No current receipt/);
      assert.deepEqual(saved,[]);assert.ok(!f.calls.some(([e])=>e==='write'));
      // Independent direct checks continue to exercise both native parsers.
      for(let i=0;i<2;i++)assert.deepEqual(await f.find({ssid,ip,mac}),result);
      assert.deepEqual(f.calls.filter(x=>x[0]==='write'),[['write','6001000d0a'],['write','6001000d0a']]);
    }finally{s.close();}
  });
  test(`${platform}: AP radio differs from the sole proven home radio; rebind only for handoff`,async()=>{
    const prior=platform==='win32'?id.replace('1a','aa'):'en0';
    const f=handoffFixture(platform);assert.deepEqual(await f.find({ssid,ip,mac,interfaceId:prior,allowHomeRebind:true}),result);
  });
  test(`${platform}: no report or discovery callback; scoped cached neighbor can supply a status candidate`,async()=>{
    const f=handoffFixture(platform);assert.deepEqual(await f.find({ssid}),result);
    assert.deepEqual(f.calls.filter(x=>x[0]==='write'),[['write','6001000d0a']]);
  });
  test(`${platform}: no callback or neighbor-cache lead; saved endpoint is a hint only`,async()=>{
    const f=handoffFixture(platform,{peers:[]});
    assert.deepEqual(await f.find({ssid,saved:[{ipAddress:ip,macAddress:mac,name:'Stale'}]}),result);
  });
}
test('reported address without a reported identity is a direct status hint, not a match',async()=>{
  const f=fixture();assert.deepEqual(await f.find({ssid,ip}),result);
  assert.deepEqual(f.calls.filter(x=>x[0]==='write'),[['write','6001000d0a']]);
});
test('native association and route rechecks do not spend the entire status deadline',async()=>{
  const f=fixture({direct:async()=>{await new Promise(r=>setTimeout(r,1750));return true;}});
  assert.deepEqual(await f.find({ssid,ip,mac}),result);
});
test('legacy saved status-only entry (no MAC) still requires a live name and neighbor',async()=>{
  const f=handoffFixture('win32',{peers:[]});
  assert.deepEqual(await f.find({ssid,saved:[{ipAddress:ip,macAddress:''}]}),result);
});
test('one loud cube does not hide a silent saved cube from the named chooser',async()=>{
  const ip2='10.3.5.77',mac2='02:ab:cd:00:00:77';
  const f=radios(({udp})=>report(udp,ip2,mac2),{neighbor:async c=>c.ip===ip?mac:mac2});
  const r=await f.find({ssid,saved:[{ipAddress:ip,macAddress:mac}]});
  assert.deepEqual(r.devices.map(d=>d.mac).sort(),[mac,mac2].sort());
});
for(const platform of ['darwin','win32']){
  const crowd=Array.from({length:12},(_,i)=>[`10.3.5.${50+i}`,`02:aa:00:00:00:${(50+i).toString(16)}`]);
  test(`${platform}: busy neighbor table is not a sweep; recover known MAC even if its saved IP was on an old subnet`,async()=>{
    const f=handoffFixture(platform,{peers:[...crowd,[ip,mac]]});
    assert.deepEqual(await f.find({ssid}),empty);
    assert.deepEqual(await f.find({ssid,saved:[{ipAddress:'10.7.8.4',macAddress:mac}]}),result);
    assert.deepEqual(f.calls.filter(x=>x[0]==='connect').map(x=>x[1].host),[ip]);
  });
  test(`${platform}: scoped cache plus ping reachability is not status or current identity`,async()=>{
    for(const opts of [{frame:Buffer.alloc(29)},{observed:'02:aa:00:00:00:11'},
      {peers:[[ip,mac],['10.3.5.81',mac]]},{peers:[['8.8.8.8',mac],[nic.address,mac],['10.3.5.255',mac]]}]){
      const f=handoffFixture(platform,opts);assert.deepEqual(await f.find({ssid}),empty);
      if(opts.peers)assert.ok(!f.calls.some(x=>x[0]==='connect'));
    }
  });
}
test('an unverified discovery reply does not hide the reported MAC at its current cached address',async()=>{
  const stale='10.3.5.45',run=windows([wlan]);
  const f=radios(({udp})=>report(udp,stale,mac),{run:async(file,args,opts)=>file.endsWith('arp.exe')?
    {stdout:`Interface: ${nic.address} --- 0x1\n Internet Address  Physical Address  Type\n ${ip} ${mac.replaceAll(':','-')} dynamic`}:run(file,args,opts),
    neighbor:async c=>c.ip===ip?mac:'02:aa:00:00:00:11'});
  assert.deepEqual(await f.find({ssid,mac}),result);
  assert.deepEqual(f.calls.filter(x=>x[0]==='connect').map(x=>x[1].host),[stale,ip]);
});
test('an IP-only hint cannot override a conflicting announcement at that IP',async()=>{
  const f=radios(({udp})=>report(udp,ip,'02:aa:00:00:00:11'));
  assert.deepEqual(await f.find({ssid,ip}),empty);
});
test('distinct candidates each require their own current status and scoped neighbor',async()=>{
  const ip2='10.3.5.77', mac2='02:ab:cd:00:00:77';
  const f=radios(({udp})=>{report(udp);report(udp,ip2,mac2);},{neighbor:async ctx=>ctx.ip===ip?mac:mac2});
  assert.deepEqual(await f.find({ssid}),{networkReady:true,devices:[...result.devices,{ip:ip2,mac:mac2,name:'Current cube',firmware:'2.10'}]});
});

// Windows returns focus before it has necessarily finished reconnecting. Only
// the first association snapshot can wait. No real adapter, socket or setup run.
const offline={openError:0,active:0,failed:false,denied:false,rows:[]};
const recoveringWifi={ssid,hotspot:'62:01:94:aa:bb:cc',interfaceId:id,allowHomeRebind:true,
  reportOnly:true,allowWideDiscover:true,onVerifiedLink:()=>{},wifiVisit:()=>true};
// Windows no-report Ethernet: only the bound, paired peer may be verified.
function wiredReturn(mode='match'){
  const station='60:01:94:aa:bb:cc',events=[],trace=[],controller=new AbortController();
  const lan={...nic,interface:'Ethernet'};
  const adapter={Name:lan.interface,Address:lan.address,Prefix:24,InterfaceType:6,HardwareInterface:true,
    InterfaceDescription:'PCI Ethernet',Index:3,Private:true,DefaultRoute:true,Netmask:lan.netmask,
    Guid:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',Mac:'02-11-22-44-55-66',Gateway:'10.3.5.1'};
  let current=true,reads=0;
  const rows=[lan],inventory=[adapter];
  if(mode==='none')inventory.length=0;
  if(mode==='public')adapter.Private=false;
  if(mode==='vpn')Object.assign(adapter,{HardwareInterface:false,InterfaceDescription:'VPN TAP'});
  if(mode==='overlap')rows.push({...lan,interface:'VPN',address:'10.3.5.4'});
  if(mode==='same-radio')adapter.Guid=id;
  if(mode==='bad-prefix')adapter.Prefix=25;
  if(mode==='gateway')adapter.Gateway=ip;
  if(mode==='multiple'){
    rows.push({...lan,interface:'Ethernet 2',address:'10.4.5.3'});
    inventory.push({...adapter,Name:'Ethernet 2',Address:'10.4.5.3',Index:4,Gateway:'10.4.5.1',
      Guid:'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee',Mac:'02-11-22-44-55-67'});
  }
  if(['wide','cache-conflict'].includes(mode)){
    adapter.Prefix=16;adapter.Netmask=lan.netmask='255.255.0.0';
  }
  const run=async(file,args)=>{
    if(file.endsWith('arp.exe'))return {stdout:`Interface: ${lan.address} --- 0x3\n Internet Address Physical Address Type\n`+
      (mode==='cache-conflict'?'10.3.5.20 60-01-94-aa-bb-cc dynamic':'')};
    const cmd=args.at(-1);
    if(cmd.includes('Get-NetIPAddress'))events.push('inventory');
    else if(cmd.includes('GetAllNetworkInterfaces')){
      events.push('recheck');reads++;
      if(mode==='pre-send-change' && reads===2)adapter.Private=false;
      if(mode==='pre-write-change' && reads===5)adapter.Index++;
      if(mode==='stale-at-pin' && reads===8)current=false;
    }
    else {events.push('unexpected');throw Error('no WLAN or external commands');}
    return {stdout:JSON.stringify(inventory)};
  };
  const f=radios(({udp})=>{
    if(mode==='silent')return;
    if(mode==='unrelated')return report(udp);
    if(mode==='conflict')report(udp,'10.3.5.23',station);
    if(mode==='changed')adapter.Private=false;
    if(mode==='cancel')controller.abort();
    if(mode==='stale')current=false;
    const tail=info(ip,station).subarray(-13);
    udp.emit('message',Buffer.concat([Buffer.from([112,4]),Buffer.from(mode==='wrong-name'?'Other':'Current cube'),tail]),{address:ip,family:'IPv4'});
  },{run,list:()=>rows,direct:async()=>mode!=='wrong-route',neighbor:async()=>mode==='wrong-neighbor'?mac:station});
  let pin;
  return {...f,events,trace,adapter,station,get pin(){return pin;},
    check:(extra={})=>f.find({...recoveringWifi,wifiVisit:()=>current,wiredDiscovery:true,trace:k=>trace.push(k),
      signal:controller.signal,onVerifiedLink:v=>{pin=v;},...extra})};
}
test('B5-024 wired: discover the paired Tittle once without a WLAN or address report',async()=>{
  const f=wiredReturn(),found=await f.check();
  assert.deepEqual(found.recovered,{ip,mac:f.station,name:'Current cube'});
  assert.deepEqual(found.devices,[{ip,mac:f.station,name:'Current cube',firmware:'2.10'}]);
  assert.deepEqual(f.log.filter(([k])=>k==='send'),[['send','70040a0305030d0a',10000,'10.3.5.255']]);
  assert.deepEqual(f.calls.filter(([k])=>k==='write'),[['write','6001000d0a']]);
  assert.equal(f.log[0][1].address,nic.address);assert.equal(f.log[1][1].host,nic.address);
  assert.ok(f.closed() && f.pin.current());assert.equal(f.pin.interface,'Ethernet');
  assert.ok(!f.events.includes('unexpected') && f.events.includes('recheck'));
  assert.ok(f.trace.includes('home-ethernet-discovery'));
  f.adapter.Private=false;assert.equal(await f.pin.associated(new AbortController().signal),false);
});
test('B5-024 wired: absent, public, overlapping, ambiguous and virtual links leave Wi-Fi available without a send',async()=>{
  for(const mode of ['none','public','overlap','multiple','vpn','same-radio','bad-prefix']){
    const f=wiredReturn(mode);
    assert.deepEqual(await f.check(),noLink,mode);
    assert.deepEqual(f.log,[]);assert.deepEqual(f.events,['inventory']);
    assert.ok(f.trace.includes('home-ethernet-unavailable'));assert.equal(f.pin,undefined);
  }
});
test('B5-024 wired: no permission, stale visit or conflicting report cannot start an Ethernet lookup',async()=>{
  for(const invalid of [{allowWideDiscover:false},{wiredDiscovery:1},{reportOnly:false},{interfaceId:undefined},
    {allowWired:true},{allowHomeRebind:false},{hotspot:undefined},{hotspot:'60:01:94:aa:bb:cc'},
    {ip},{mac},{wifiVisit:undefined},{wifiVisit:()=>false},{onVerifiedLink:undefined},{signal:AbortSignal.abort()}]){
    const f=wiredReturn();assert.deepEqual((await f.check(invalid)).devices,[]);
    assert.deepEqual(f.events,[]);assert.deepEqual(f.log,[]);assert.equal(f.pin,undefined);
  }
});
for(const mode of ['silent','unrelated','conflict','wrong-name','wrong-neighbor','gateway','wrong-route',
                   'changed','cancel','stale','pre-send-change','pre-write-change','stale-at-pin','cache-conflict'])
 test(`B5-024 wired: ${mode} cannot claim or switch to Wi-Fi`,async()=>{
  const f=wiredReturn(mode),found=await f.check();
  assert.deepEqual(found,empty);assert.equal(f.pin,undefined);
  assert.ok(!f.events.includes('unexpected'));
  const sends=f.log.filter(([k])=>k==='send');
  assert.equal(sends.length,mode==='pre-send-change'?0:1);
  if(sends.length)assert.ok(f.closed());
  assert.equal(f.calls.filter(([k])=>k==='write').length,['wrong-name','wrong-neighbor','stale-at-pin'].includes(mode)?1:0);
 });
test('B5-024 wired: a large Private subnet still gets one directed request and fresh peer verification',async()=>{
  const f=wiredReturn('wide');assert.equal((await f.check()).recovered?.mac,f.station);
  assert.deepEqual(f.log.filter(([k])=>k==='send').map(r=>r[3]),['10.3.255.255']);
  assert.equal(f.calls.filter(([k])=>k==='write').length,1);assert.ok(f.pin.current());
});
test('B5-024 wired: a laptop can still verify the home WLAN after an empty Ethernet inventory',async()=>{
  const station='60:01:94:aa:bb:cc',home={...wlan,bssid:'10:20:30:40:50:60'};
  let inventories=0,pinned;
  const read=windows([home]);
  const f=radios(({udp})=>{
    const bytes=Buffer.concat([Buffer.from([112,4]),Buffer.from('Current cube'),info(ip,station).subarray(-13)]);
    udp.emit('message',bytes,{address:ip,family:'IPv4'});
  },{run:async(file,args,opts)=>{
    if(args.at(-1).includes('Get-NetIPAddress')){inventories++;return {stdout:'[]'};}
    return read(file,args,opts);
  },neighbor:async()=>station});
  const request={...recoveringWifi,onVerifiedLink:link=>{pinned=link;}};
  assert.deepEqual(await f.find({...request,wiredDiscovery:true}),noLink);
  assert.equal(f.log.length,0);assert.equal(pinned,undefined);
  assert.deepEqual((await f.find(request)).recovered,{ip,mac:station,name:'Current cube'});
  assert.equal(inventories,1);assert.equal(pinned.interface,nic.interface);
  assert.equal(f.log.filter(([kind])=>kind==='send').length,1);
});
for(const scenario of ['offline','obtaining address','wrong network','permission denied','query failed',
                       'service off','ambiguous','malformed','not authorized','stale visit','cancel','late wake']){
 test(`B5-024: ${scenario} never authorizes a device write`,async()=>{
  let reads=0,delays=0,current=true,now=0;
  const stop=new AbortController(),trace=[];
  const snapshots={
   'obtaining address':{...offline,active:1},
   'wrong network':{...offline,active:1,rows:[{...wlan,ssid64:Buffer.from('Other').toString('base64')}]},
   'permission denied':{...offline,denied:true},'service off':{...offline,openError:1062},
   'query failed':{...offline,failed:true},ambiguous:{...offline,active:2},malformed:{rows:[]}
  };
  const f=fixture({run:windows(()=>{reads++;return snapshots[scenario]??offline;}),now:()=>now,
   wait:async(ms,signal)=>{
    delays++;assert.equal(ms,1000);assert.ok(!signal.aborted);
    now+=scenario==='late wake'?11000:ms;
    if(scenario==='cancel')stop.abort();
    if(scenario==='stale visit')current=false;
   }});
  const found=await f.find({...recoveringWifi,signal:stop.signal,trace:code=>trace.push(code),
    wifiVisit:scenario==='not authorized'?undefined:()=>current});
  assert.deepEqual(found,noLink);assert.deepEqual(f.calls,[]);
  const persistent=['offline','obtaining address'].includes(scenario);
  assert.equal(reads,persistent?4:1);
  assert.equal(delays,persistent?3:['cancel','late wake','stale visit'].includes(scenario)?1:0);
  assert.equal(trace.filter(c=>c==='home-wifi-wait').length,delays);
 });
}

test('B5-024: a pending local check is single-flight; late readiness after cancellation is ignored',async()=>{
 const stop=new AbortController(),hold=Promise.withResolvers(),entered=Promise.withResolvers();
 let reads=0;
 const f=fixture({run:windows(()=>{reads++;return reads===1?offline:[wlan];}),wait:()=>{entered.resolve();return hold.promise;}});
 const first=f.find({...recoveringWifi,signal:stop.signal});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,1);
 assert.equal(await Promise.race([entered.promise.then(()=>true),first.then(()=>false)]),true);
 assert.deepEqual(await f.find(recoveringWifi),noLink);assert.equal(reads,1);
 stop.abort();assert.deepEqual(await first,noLink);hold.resolve();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(reads,1);assert.deepEqual(f.calls,[]);
});

// No wizard or real I/O: exercise only the home-address finder with inert transports.
for(const scenario of ['match','unrelated','duplicate','changed','wrong-name','cancel','unapproved','cached',
                       'delayed-wifi','late-mismatch',
                       'cache-conflict','silent','route','wrong-neighbor','wrong-wifi'])
 test(`B5-020: wide Windows Wi-Fi ${scenario}`,async()=>{
  const station='60:01:94:aa:bb:cc',hotspot='62:01:94:aa:bb:cc';
  const home={...wlan,bssid:'10:20:30:40:50:60'},trace=[],controller=new AbortController();
  if(scenario==='wrong-wifi')home.ssid64=Buffer.from('Other').toString('base64');
  let wifiReads=0,delays=0;
  const settling=['delayed-wifi','late-mismatch'].includes(scenario);
  const read=windows(()=>{
    ++wifiReads;
    if(settling && wifiReads===1)return offline;
    if(settling && wifiReads===2)return {...offline,active:1};
    if(scenario==='late-mismatch')return [{...home,ssid64:Buffer.from('Other').toString('base64')}];
    return [home];
  });
  const cache=scenario==='cached'?`${ip}  60-01-94-aa-bb-cc  dynamic`:
    scenario==='cache-conflict'?`${ip}  60-01-94-aa-bb-cc  dynamic\n10.3.6.20  60-01-94-aa-bb-cc  dynamic`:'';
  const run=async(file,...args)=>file.endsWith('arp.exe')?{stdout:`Interface: ${nic.address} --- 0x2
    Internet Address   Physical Address   Type
    ${cache}`}:read(file,...args);
  const f=radios(({udp})=>{
    if(scenario==='silent')return;
    report(udp,'10.3.5.97','60:01:94:aa:bb:cd');
    if(scenario==='unrelated')return;
    const tail=info(ip,station).subarray(-13);
    const bytes=Buffer.concat([Buffer.from([112,4]),Buffer.from(scenario==='wrong-name'?'Wrong':'Current cube'),tail]);
    udp.emit('message',bytes,{address:ip,family:'IPv4'});
    if(scenario==='duplicate')report(udp,'10.3.6.20',station);
    if(scenario==='changed')home.bssid='10:20:30:40:50:66';
    if(scenario==='cancel')controller.abort();
  },{run,wait:async()=>{delays++;},list:()=>[{...nic,netmask:'255.255.0.0'}],direct:async()=>scenario!=='route',
    neighbor:async()=>scenario==='wrong-neighbor'?'60:01:94:aa:bb:cd':station});
  let pinned;
  const found=await f.find({ssid,interfaceId:id,allowHomeRebind:true,reportOnly:true,hotspot,
    wifiVisit:()=>true,allowWideDiscover:scenario!=='unapproved',signal:controller.signal,onVerifiedLink:l=>{pinned=l;},trace:k=>trace.push(k)});
  assert.equal(delays,settling?2:0);
  const sends=f.log.filter(([k])=>k==='send');
  const count=['unapproved','cached','cache-conflict','wrong-wifi','late-mismatch'].includes(scenario)?0:1;
  assert.equal(sends.length,count);
  if(count){assert.equal(sends[0][3],'10.3.255.255');assert.ok(f.closed());assert.ok(trace.includes('home-scan'));}
  const accepted=['match','delayed-wifi','cached'].includes(scenario);
  assert.equal(Boolean(pinned),accepted);assert.equal(found.devices.length,accepted?1:0);
  if(accepted){assert.ok(pinned.current());assert.deepEqual(found.recovered,{ip,mac:station,name:'Current cube'});}
  const proof=accepted || scenario==='wrong-name' || scenario==='wrong-neighbor';
  assert.equal(f.calls.filter(([k])=>k==='connect').length,proof?1:0);
  assert.equal(f.calls.filter(([k])=>k==='write').length,proof?1:0);
  if(count)assert.equal(found.networkReady,true); // a completed/aborted scan cannot reopen this visit
 });

for(const [platform,mode,sends,reason] of [
  ['win32','late',3,'home-identity-failed'],['darwin','late',3,'home-identity-failed'],
  ['win32','conflict',2,'home-conflict'],['win32','roam',1,'home-changed'],
  ['darwin','empty',3,'home-no-responses'],['win32','invalid',3,'home-invalid-replies'],
  ['win32','cancel',1,null]
])test(`${platform}: AP recovery ${mode}`,async()=>{
  const home={...wlan,bssid:'10:20:30:40:50:60'},trace=[],controller=new AbortController();
  const station='60:01:94:aa:bb:cc',hotspot='62:01:94:aa:bb:cc';
  let round=0;
  const f=radios(({udp})=>{
    round++;
    if(mode==='late'){
      report(udp,'10.3.5.97','60:01:94:aa:bb:cd');
      if(round===3)report(udp,ip,station);
    }
    if(mode==='roam')home.bssid='10:20:30:40:50:62';
    if(mode==='cancel')controller.abort();
    if(mode==='conflict')report(udp,ip,round===1?'60:01:94:aa:bb:cd':station);
    if(mode==='invalid')report(udp,ip,station,'10.3.5.98');
  },{platform,run:windows(()=>[home]),binding:{snapshot:()=>JSON.stringify([{interface:'en7',ssid64:home.ssid64,bssid:home.bssid}])},
    list:()=>[{...nic,interface:platform==='darwin'?'en7':nic.interface}],neighbor:async()=>station});
  const started=performance.now();
  const out=await f.find({ssid,hotspot,signal:controller.signal,reportOnly:true,onVerifiedLink:()=>assert.fail('wrong name'),
    trace:(code,row)=>trace.push([code,row])});
  assert.equal(round,sends);assert.ok(f.closed() && performance.now()-started>=600);
  assert.deepEqual(out.devices,[]); // even the late reply must pass fresh name verification
  assert.deepEqual(f.calls.filter(([e])=>e==='connect').map(([,r])=>r.host),mode==='late'?[ip]:[]);
  if(mode==='late')assert.ok(trace.some(([code,row])=>code==='home-scan' && row.sends===3 && row.replies===4 && row.rejected===0));
  if(reason)assert.ok(trace.some(([code])=>code===reason),reason);
});

for(const platform of ['win32','darwin'])test(`${platform}: delayed AP pair survives direct proof with another Tittle present`,async t=>{
  const {default:os}=await import('node:os');
  const {syncBuiltinESMExports}=await import('node:module');
  const name=platform==='win32'?'Wi-Fi':'en7', station='60:01:94:aa:bb:cc';
  const mock=t.mock.method(os,'networkInterfaces',()=>({[name]:[{...nic,family:'IPv4'}]}));
  syncBuiltinESMExports();t.after(()=>{mock.mock.restore();syncBuiltinESMExports();});
  const home={...wlan,bssid:'10:20:30:40:50:60'};
  let rounds=0,pinned;
  const f=radios(({udp})=>{
    report(udp,'10.3.5.97','60:01:94:aa:bb:cd');
    if(++rounds===2){
      const tail=info(ip,station).subarray(-13);
      const data=Buffer.concat([Buffer.from([112,4]),Buffer.from('Current cube'),tail]);
      udp.emit('message',data,{address:ip,family:'IPv4'});
    }
  },{platform,run:windows([home]),binding:{snapshot:()=>JSON.stringify([{interface:name,ssid64:home.ssid64,bssid:home.bssid}])},
    list:()=>[{...nic,interface:name}],neighbor:async()=>station});
  const answer=await f.find({ssid,hotspot:'62:01:94:aa:bb:cc',reportOnly:true,onVerifiedLink:link=>{pinned=link;}});
  assert.equal(rounds,2);assert.ok(f.closed());
  assert.deepEqual(answer.devices,[{ip,mac:station,name:'Current cube',firmware:'2.10'}]);
  assert.equal(answer.recovered.ip,ip);assert.ok(pinned.current());
  assert.deepEqual(f.calls.filter(([k])=>k==='connect').map(([,d])=>d.host),[ip]);
});
