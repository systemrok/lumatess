import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createSetupSession} from '../app/src/setup-session.js';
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
const result={networkReady:true,devices:[{ip,mac,name:'Current cube'}]};
const noLink={networkReady:false,devices:[]}, empty={networkReady:true,devices:[]};
const status=Buffer.alloc(29);status[0]=0x60;status.write('Current cube',6);status.set([13,10],27);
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
  test(`${platform}: no-report dark-stage handoff through native output parsers, then recheck a named choice`,async()=>{
    const f=handoffFixture(platform,{nativeProof:true});let provision=0;const saved=[];
    const s=createSetupSession({runAP:async o=>{provision++;o.onAPBinding(platform==='win32'?id.replace('1a','aa'):'en0');return {ip:null,completion:'unconfirmed'};},
      findHomeDevices:f.find,saveDevice:d=>saved.push(d)});
    try{
      const job=await s.handle('start',{method:'ap',ssid,password:'fixture-only',confirmed:true});const key={id:job.id};
      await new Promise(r=>setImmediate(r));const res=await s.handle('ap-find',key);
      assert.equal(res.found,false);assert.deepEqual(res.choices.map(c=>c.name),['Current cube']);assert.deepEqual(saved,[]);
      assert.equal((await s.handle('ap-choose',{...key,choice:res.choices[0].choice})).found,true);
      assert.equal((await s.handle('status',key)).state,'ap-finish-unconfirmed');assert.equal(provision,1);
      assert.deepEqual(saved,[{ipAddress:ip,macAddress:mac,name:'Current cube'}]);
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
  assert.deepEqual(await f.find({ssid}),{networkReady:true,devices:[...result.devices,{ip:ip2,mac:mac2,name:'Current cube'}]});
});


