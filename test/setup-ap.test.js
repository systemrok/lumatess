import test from 'node:test';
import assert from 'node:assert/strict';
import { createAPBackend } from '../app/src/setup-ap.js';

const wlan = { id: 'wifi-guid', ssid: 'Tittle-AP', address: '192.168.1.23', gateway: '192.168.1.1', prefix: 24 };

test('diagnostic uses only the exact, unambiguous AP WLAN binding', async () => {
  for (const [rows, expected] of [
    [[wlan], true], [[], false], [[{...wlan, ssid: 'Tittle-AP '}], false],
    [[{...wlan, ssid: 'tittle-ap'}], false], [[{...wlan, address:'10.0.0.23'}], false],
    [[{...wlan, gateway:'192.168.1.254'}], false], [[wlan, {...wlan, id:'other'}], false],
    [[{...wlan, address:'192.168.1.255'}], false], [[{...wlan, address:wlan.gateway}], false],
  ]) {
    const api = createAPBackend({ inventory: async () => rows, makeServer: assert.fail, makeSocket: assert.fail });
    assert.deepEqual(await api.checkAP(), { ready: expected });
  }
});

// The only transport here is in-memory. All example credentials are synthetic.
import { EventEmitter } from 'node:events';
const report = Buffer.from('700843756265000211223344550a01022a0d0a','hex');
const candidate = {ip:'10.1.2.42',mac:'02:11:22:33:44:55',name:'Cube'};
const start = Buffer.from('700748c3b46d6500666978747572652100c0a801170d0a','hex');
const fin = Buffer.from('70090d0a','hex');
function harness({onWrite, inspect, wait = 100, purpleMs = 60, drainMs = 30, finMs, onConnect, onListen} = {}) {
  const writes = [], connects = [], listens = [], sockets = [], stages = [], controller = new AbortController();
  let server;
  class Socket extends EventEmitter {
    constructor() { super(); sockets.push(this); }
    connect(opts) {
      connects.push(opts); this.localAddress = opts.localAddress; this.remoteAddress = opts.host;
      queueMicrotask(() => onConnect ? onConnect(this) : this.emit('connect'));
    }
    write(bytes, cb) {
      writes.push(Buffer.from(bytes)); queueMicrotask(() => { cb(); onWrite?.(this, writes.length, incoming); });
      return true;
    }
    destroy() { this.destroyed = true; }
  }
  function incoming(chunks, host='192.168.1.1') {
    const peer = new Socket(); peer.remoteAddress = host; peer.localAddress = wlan.address;
    server.emit('connection', peer);
    for (const buf of chunks) if (!peer.destroyed) peer.emit('data', buf);
    peer.emit('end'); return peer;
  }
  const backend = createAPBackend({ inventory: inspect || (async () => [wlan]), makeSocket: () => new Socket(),
    makeServer: () => { server = Object.assign(new EventEmitter(), {
      listen(opts) { listens.push(opts); queueMicrotask(() => onListen ? onListen(this) : this.emit('listening')); },
      close() { this.closed = true; },
    }); return server; }, stepMs: wait, reportMs: wait, purpleMs, drainMs, finMs });
  return { writes, connects, listens, sockets, stages, controller, closed: () => server?.closed,
    run: (args={}) => backend.runAP({ssid:'Hôme', password:'fixture!', signal:controller.signal, onStage:s=>stages.push(s), ...args}) };
}

test('Android standard config: bind listener and both TCP connections to WLAN; fragmented ACK and callback, then FIN', async () => {
  const h = harness({onWrite(socket, n, incoming) { if (n === 2) { socket.emit('data', Buffer.from([0])); socket.emit('data', Buffer.from([0,13,10])); return; }
    socket.emit('data', Buffer.from([0,0])); socket.emit('data', Buffer.from([13,10]));
    incoming([report.subarray(0,4),report.subarray(4)]);
  }});
  assert.deepEqual(await h.run(), {...candidate,completion:'confirmed'});
  assert.deepEqual(h.writes,[start,fin]); assert.equal(h.connects.length,2);
  for (const opts of h.connects) assert.deepEqual([opts.host,opts.localAddress,opts.port], [wlan.gateway,wlan.address,9999]);
  assert.deepEqual([h.listens[0].host,h.listens[0].port], [wlan.address,9999]);
  assert.ok(h.closed() && h.sockets.every(s=>s.destroyed));
  assert.doesNotMatch(h.stages.join(' '),/fixture!|Hôme/);
});

test('AP emits metadata at each wire step without passing packet or password to diagnostics', async () => {
  const events=[];
  const h=harness({onWrite(s,n,incoming){s.emit('data',Buffer.from([0,0,13,10]));if(n===1)incoming([report]);}});
  await h.run({onNetworkEvent:(...args)=>events.push(args)});
  assert.deepEqual(events,[['credentials','send','attempt'],['credentials','receive','acknowledged'],
    ['address-report','receive','reported'],['finish','send','attempt'],['finish','receive','received'],['finish','local','acknowledged']]);
  const refused=[];
  const bad=harness({onConnect(s){s.emit('error',Object.assign(Error('fixture!'),{code:'ECONNREFUSED'}));}});
  await assert.rejects(bad.run({onNetworkEvent:(...args)=>refused.push(args)}));
  assert.ok(refused.some(e=>e.includes('ECONNREFUSED')));
  assert.ok(!JSON.stringify(refused).includes('fixture!'));
  const silent=[];await harness({wait:8}).run({onNetworkEvent:(...args)=>silent.push(args)});
  assert.ok(silent.some(e=>e.join(':')==='address-report:local:timeout'));
});

test('no or wrong FIN ACK leaves the candidate unconfirmed; FIN cancellation is not success', async () => {
  for (const reply of [null, [0,0], [0,1,13,10], [0,0,13,10,1], 'cancel']) {
    const h = harness({wait:20,onWrite(s,n,incoming) {
      if(n===1) incoming([report]);
      else if(reply==='cancel') h.controller.abort();
      else if(reply) s.emit('data',Buffer.from(reply));
    }});
    if(reply==='cancel') await assert.rejects(h.run(),cancelled);
    else assert.deepEqual(await h.run(),{...candidate,completion:'unconfirmed'});
    assert.deepEqual(h.writes,[start,fin]);
  }
});

test('late recheck cannot authorize a FIN outside the completion budget',async()=>{
  let count=0;
  const h=harness({finMs:15,inspect:()=>{
    if(++count===4) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,40);
    return [wlan];
  },onWrite(s,n,incoming){if(n===1) incoming([report]);}});
  assert.deepEqual(await h.run(),{...candidate,completion:'unconfirmed'});
  assert.deepEqual(h.writes,[start]);
});

test('purple confirmation sends only FIN on a fresh bound socket, without waiting for the UI callback to return', async () => {
  const click = Promise.withResolvers(), bindings = [], writers = [];
  let notices = 0;
  const h = harness({wait:15, onWrite(s,n) {
    writers.push(s);
    if (n === 2) s.emit('data',Buffer.from([0,0,13,10]));
  }});
  const result = await h.run({purple:click.promise, onAPBinding:id=>bindings.push(id), onAwaitPurple() {
    notices++; click.resolve(true); return new Promise(()=>{});
  }});
  assert.deepEqual(result,{ip:null,completion:'confirmed',finishAttempted:true});
  assert.deepEqual(bindings,[wlan.id]); assert.equal(notices,1);
  assert.deepEqual(h.writes,[start,fin]); assert.notEqual(writers[0],writers[1]);
  assert.deepEqual(h.connects,Array(2).fill({host:wlan.gateway,port:9999,family:4,localAddress:wlan.address}));
  assert.ok(h.closed() && h.sockets.every(s=>s.destroyed));
});

test('reports can win the click race but cannot introduce a target during FIN or post-ACK drain',async()=>{
  for (const when of ['report-only','together','during-fin','after-ack','duplicate-after-ack']) {
    const click=Promise.withResolvers(); let push;
    const h=harness({wait:15,onWrite(s,n,incoming){
      if (n===1) {push=()=>incoming([report]);return;}
      if (when==='during-fin') push();
      s.emit('data',Buffer.from([0,0,13,10]));
      if (when==='after-ack' || when==='duplicate-after-ack') setImmediate(push);
    }});
    const result=await h.run({purple:click.promise,onAwaitPurple(){
      if (when!=='report-only') click.resolve(true);
      if (when==='together' || when==='report-only' || when==='duplicate-after-ack') push();
    }});
    // A FIN ACK confirms the write, not a first identity seen after FIN was sealed.
    const lateFirst = when==='during-fin' || when==='after-ack';
    assert.deepEqual(result,{...(lateFirst ? {ip:null,incompleteReport:true} : candidate),
      completion:'confirmed',finishAttempted:true},when);
    assert.deepEqual(h.writes,[start,fin],when);
    assert.ok(h.closed() && h.sockets.every(s=>s.destroyed),when);
  }
});

test('only literal true authorizes FIN without a report; a missing click expires and closes the listener',async()=>{
  for (const value of [false,1,'true',null,'pending','rejected']) {
    const h=harness({wait:8,purpleMs:20}); let notices=0;
    const purple=value==='pending'?new Promise(()=>{}):value==='rejected'?Promise.reject(Error('private')):Promise.resolve(value);
    assert.deepEqual(await h.run({purple,onAwaitPurple(){notices++;}}),{ip:null,completion:'not-sent',finishAttempted:false},String(value));
    assert.equal(notices,1);assert.deepEqual(h.writes,[start]);assert.ok(h.closed());
  }
});

test('expired confirmation window rejects even a synchronous late click without ambiguous delivery',async()=>{
  const h=harness({wait:8,purpleMs:12}), click=Promise.withResolvers();
  const result=await h.run({purple:click.promise,onAwaitPurple(){
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);click.resolve(true);
  }});
  assert.deepEqual(result,{ip:null,completion:'not-sent',finishAttempted:false});assert.deepEqual(h.writes,[start]);
});

test('new path distinguishes pre-write refusal from a write without an ACK, with or without a report',async()=>{
  for (const hasReport of [true,false]) for (const event of ['changed-binding','changed-endpoint','not-writable','ended','pre-ack','expired','write-throws','bad-ack']) {
    let checks=0, connections=0; const refusedWrites=[], ids=[];
    const h=harness({wait:12,finMs:event==='expired'?12:150,drainMs:5,
      inspect(){checks++; if(checks===4){
        if(event==='changed-binding') return [{...wlan,id:'replacement'}];
        if(event==='changed-endpoint') h.sockets.at(-1).localAddress='192.168.1.24';
        if(event==='not-writable') h.sockets.at(-1).writable=false;
        if(event==='ended') h.sockets.at(-1).writableEnded=true;
        if(event==='expired') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30);
      } return [wlan];},
      onConnect(s){if(++connections===2){
        if(event==='pre-ack') s.emit('data',Buffer.from([0,0,13,10]));
        if(event==='write-throws') s.write=bytes=>{refusedWrites.push(Buffer.from(bytes));throw Error('private');};
      } s.emit('connect');},
      onWrite(s,n,incoming){if(n===1 && hasReport) incoming([report]); else if(n===2) s.emit('data',Buffer.from([1]));}
    });
    let notices=0;const attempted=['write-throws','bad-ack'].includes(event);
    const r=await h.run({purple:Promise.resolve(true),onAPBinding:id=>ids.push(id),onAwaitPurple:()=>{notices++;}});
    assert.deepEqual(r,{...(hasReport?candidate:{ip:null}),
      completion:attempted?'unconfirmed':'not-sent',finishAttempted:attempted},event);
    assert.deepEqual(ids,[wlan.id]);assert.equal(notices,hasReport?0:1);assert.equal(connections,2);
    assert.deepEqual(refusedWrites,event==='write-throws'?[fin]:[]);assert.deepEqual(h.writes,event==='bad-ack'?[start,fin]:[start]);
  }
});

test('cancellation wins at prompt, final binding check, or ACK; no writes resume after cancellation',async()=>{
  for (const phase of ['prompt','binding','ack']) {
    const click=Promise.withResolvers();let checks=0;
    const h=harness({wait:12,inspect(){if(++checks===4 && phase==='binding') h.controller.abort('private');return [wlan];},
      onWrite(s,n){if(n===2 && phase==='ack') h.controller.abort('private');}});
    await assert.rejects(h.run({purple:click.promise,onAwaitPurple(){if(phase==='prompt') h.controller.abort('private');click.resolve(true);}}),
      {...cancelled,finishAttempted:phase==='ack'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(h.writes,phase==='ack'?[start,fin]:[start]);assert.ok(h.closed() && h.sockets.every(s=>s.destroyed));
  }
});

test('a rejected click cannot mask a later valid callback',async()=>{
  let push;const h=harness({wait:12,onWrite(s,n,incoming){if(n===1)push=()=>incoming([report]);else s.emit('data',Buffer.from([0,0,13,10]));}});
  const r=await h.run({purple:Promise.reject(Error('private')),onAwaitPurple(){setImmediate(push);}});
  assert.deepEqual(r,{...candidate,completion:'confirmed',finishAttempted:true});
  assert.deepEqual(h.writes,[start,fin]);
});

test('abort concurrent with the final drained report does not publish success',async()=>{
  const h=harness({wait:15,onWrite(s,n,incoming){if(n===2){
    s.emit('data',Buffer.from([0,0,13,10]));setImmediate(()=>{incoming([report]);h.controller.abort('private');});
  }}});
  await assert.rejects(h.run({purple:Promise.resolve(true)}),{...cancelled,finishAttempted:true});
  assert.deepEqual(h.writes,[start,fin]);assert.ok(h.closed());
});

const safeFailure = {message:'Tittle AP setup could not be completed.'};
const cancelled = {message:'Tittle AP setup was cancelled.'};

test('config write without a candidate returns null, not the AP address or a discovery guess', async () => {
  for (const scenario of ['ack only','no ack','wrong peer','bad header','bad tail','oversized','non-unicast']) {
    const h = harness({wait:12, onWrite(socket, n, incoming) {
      if (scenario !== 'no ack') socket.emit('data', Buffer.from([0,0,13,10]));
      if (scenario === 'wrong peer') incoming([report], '192.168.1.42');
      if (scenario === 'oversized') incoming([Buffer.alloc(1025)]);
      if (scenario.startsWith('bad') || scenario === 'non-unicast') {
        const bad = Buffer.from(report);
        bad[scenario === 'bad tail' ? bad.length-1 : scenario === 'bad header' ? 1 : bad.length-6] = 255;
        incoming([bad]);
      }
    }});
    assert.deepEqual(await h.run(), {ip:null}, scenario); assert.deepEqual(h.writes,[start]);
    assert.ok(h.closed() && h.sockets.every(s=>s.destroyed));
  }
});

test('invalid reported identities and non-home addresses never become recovery candidates',async()=>{
  const packets = [
    ...['000000000000','010000000002','ffffffffffff','020000000000'].map(value=>{
      const p=Buffer.from(report);Buffer.from(value,'hex').copy(p,7);return p;
    }),
    ...[[192,168,1,1],[8,8,8,8],[172,32,0,2]].map(o=>{const p=Buffer.from(report);p.set(o,13);return p;}),
    Buffer.concat([report.subarray(0,2),report.subarray(6)]),
    ...[0xff,13,32].map(v=>{const p=Buffer.from(report);p.fill(v,2,6);return p;}),
  ];
  for(const p of packets){
    const h=harness({wait:15,onWrite(s,n,incoming){if(n===1) incoming([p]);}});
    assert.deepEqual(await h.run(),{ip:null});assert.deepEqual(h.writes,[start]);
  }
});

test('refuses a changed binding between check and credential write', async () => {
  let checks = 0;
  const h = harness({inspect: async () => (++checks === 1 ? [wlan] : [{...wlan,id:'other-adapter'}])});
  await assert.rejects(h.run(), safeFailure); assert.deepEqual(h.writes, []); assert.ok(h.closed());
});

test('preflight failure and invalid fields cannot send, expose input or surface subprocess errors', async () => {
  for (const fields of [{ssid:'nested\0name'}, {password:'p\r\nx'}, {ssid:'é'.repeat(17)}, {password:'x'.repeat(65)}, {}]) {
    const h = harness({inspect:async () => { throw new Error('PRIVATE-OS-DIAGNOSTIC'); }});
    await assert.rejects(h.run(fields),safeFailure); assert.deepEqual(h.listens,[]); assert.deepEqual(h.writes,[]);
  }
});

test('unexpected ACK is a generic protocol failure, never a credential replay', async () => {
  const h = harness({onWrite(s) { s.emit('data',Buffer.from('sensitive echo')); }});
  await assert.rejects(h.run(),safeFailure); assert.equal(h.writes.length,1); assert.ok(h.closed());
});

test('listener refusal and a stalled connect terminate with no write and no open handles', async () => {
  for (const opts of [{onListen:s=>s.emit('error',new Error('private'))},{onConnect:()=>{}}]) {
    const h = harness({...opts, wait:12}); await assert.rejects(h.run(),opts.onConnect ? {...safeFailure,code:'AP_TIMEOUT'} : safeFailure);
    assert.deepEqual(h.writes,[]); assert.ok(h.closed() && h.sockets.every(s=>s.destroyed));
  }
});

test('abort closes outbound, listener and partially read incoming socket, without exposing its reason', async () => {
  const h = harness({onWrite(s,n,incoming){ incoming([report.subarray(0,3)]); h.controller.abort('private'); }});
  await assert.rejects(h.run(),cancelled); assert.ok(h.closed() && h.sockets.every(s=>s.destroyed));
  assert.deepEqual(h.writes,[start]);
});

test('abort before inventory or in the sending stage emits no credentials', async () => {
  for (const pre of [true,false]) {
    const h = harness(); if (pre) h.controller.abort('private');
    await assert.rejects(h.run({onStage:s=>{ if(s==='sending-credentials') h.controller.abort('private'); }}),cancelled);
    assert.deepEqual(h.writes,[]);
  }
});

test('an unexpected onStage exception cannot disclose or send credentials', async () => {
  const h = harness(); await assert.rejects(h.run({onStage:()=>{throw new Error('private');}}),safeFailure);
  assert.deepEqual(h.writes,[]);
});

// Exercise the actual Windows query logic with shadow commands and fake WinRT
// profiles. NO native network cmdlet and NO real profile lookup may run here.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
test('Windows snapshot subprocess gets a fixed query and no inherited secret environment', {skip:process.platform!=='win32'}, async () => {
  const calls = [];
  const api = createAPBackend({ runFile(exe, args, options, callback) {
    calls.push({exe,args,options});
    callback(null, JSON.stringify([wlan]));
  }, makeServer: () => {throw new Error('offline stop');}, makeSocket: assert.fail });
  // Do not run a real inventory if the test seam has not been implemented.
  assert.match(readFileSync(new URL('../app/src/setup-ap.js',import.meta.url),'utf8'),/runFile\s*=\s*execFile/);
  assert.deepEqual(await api.checkAP(), {ready:true});
  await assert.rejects(api.runAP({ssid:'Hôme',password:'fixture!'}),safeFailure);
  // Assert outside runFile: the backend deliberately sanitizes subprocess errors.
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].args,calls[1].args);
  for (const {exe,args,options} of calls) {
    assert.match(exe,/powershell\.exe$/i);
    assert.deepEqual(args.slice(0,3),['-NoProfile','-NonInteractive','-Command']);
    assert.equal(options.timeout,12000);
    assert.equal(options.maxBuffer,16384);
    assert.ok(Object.keys(options.env).every(k=>['SystemRoot','WINDIR','SystemDrive','TEMP','TMP','ProgramFiles','ProgramFiles(x86)','ProgramW6432','LOCALAPPDATA','USERPROFILE','PATH','PSModulePath','LUMATESS_WLAN_SOURCE'].includes(k)));
    assert.equal(options.env.LUMATESS_WLAN_SOURCE,fileURLToPath(new URL('../app/src/setup-wlan.cs',import.meta.url)));
    assert.doesNotMatch(args.join(' '),/Hôme|fixture!/);
  }
});

test('PowerShell joins the WLAN GUID, IPv4 source, on-link route and gateway (offline)', {skip:process.platform!=='win32'}, () => {
  const source = readFileSync(new URL('../app/src/setup-ap.js',import.meta.url),'utf8');
  const script = source.match(/const inventoryScript = `([\s\S]*?)`;/)[1];
  // Replace the exact native lookup before checking the executable command list.
  // Never compile the helper or consult a real station, even if the environment is set.
  const nativeLookup = /Add-Type -LiteralPath \$env:LUMATESS_WLAN_SOURCE\r?\n\s*\$snapshot = \[LumatessWlan\]::Inspect\(\)/;
  assert.match(script,nativeLookup);
  const body = script.replace(nativeLookup,'$snapshot = $snapshotFixture')
    .replace(/^\$network = .*$/m,'').replace('$network::GetConnectionProfiles()', '@($profileFixture)');
  assert.doesNotMatch(body,/WindowsRuntime|\$network::|GetConnectionProfiles|Add-Type|LumatessWlan|LUMATESS_WLAN_SOURCE/i);
  const cmds = [...new Set(body.match(/\b[A-Za-z]+-[A-Za-z]+\b/g))].sort();
  assert.deepEqual(cmds,['ConvertTo-Json','Find-NetRoute','ForEach-Object','Get-NetAdapter','Get-NetIPAddress','Get-NetRoute','Select-Object','Tittle-AP','Where-Object'].sort());
  const mocks = `
    $ErrorActionPreference='Stop'
    $g=[guid]'01234567-89ab-cdef-0123-456789abcdef'
    $w=[pscustomobject]@{}; $w | Add-Member ScriptMethod GetConnectedSsid {return 'Tittle-AP'}
    $profileFixture=[pscustomobject]@{IsWlanConnectionProfile=$true;WlanConnectionProfileDetails=$w;NetworkAdapter=[pscustomobject]@{NetworkAdapterId=$g}}
    $profileFixture | Add-Member ScriptMethod GetNetworkConnectivityLevel {return 'LocalAccess'}
    function Get-NetAdapter { [pscustomobject]@{InterfaceGuid=$g.ToString('B');Status='Up';ifIndex=7;Name='Fixture WLAN'} }
    function Get-NetIPAddress { param($InterfaceIndex,$AddressFamily,$IPAddress); if($InterfaceIndex -ne 7 -and $IPAddress -ne '192.168.1.23'){throw 'bad interface'}; [pscustomobject]@{AddressState='Preferred';IPAddress='192.168.1.23';PrefixLength=24;SkipAsSource=$false} }
    function Get-NetRoute {param($InterfaceIndex,$AddressFamily,$DestinationPrefix,$PolicyStore); if($InterfaceIndex -ne 7 -or $AddressFamily -ne 'IPv4' -or $DestinationPrefix -ne '0.0.0.0/0' -or $PolicyStore -ne 'ActiveStore'){throw 'bad route scope'}; [pscustomobject]@{NextHop='192.168.1.1'} }
    function Find-NetRoute {param($RemoteIPAddress,$LocalIPAddress); if($RemoteIPAddress -ne '192.168.1.1' -or $LocalIPAddress -ne '192.168.1.23'){throw 'wrong route'}; [pscustomobject]@{NextHop='0.0.0.0';InterfaceIndex=7} }
  `;
  const bssid='02:00:00:aa:bb:44';
  const snapshots = `
    $station=[pscustomobject]@{interface='Fixture WLAN';localIp='192.168.1.23';ssid64='${Buffer.from(wlan.ssid).toString('base64')}';bssid='${bssid}'}
    $other=[pscustomobject]@{interface='Other';localIp=$station.localIp;ssid64=$station.ssid64;bssid='02:00:00:aa:bb:66'}
    foreach ($snapshotFixture in @(
      [pscustomobject]@{rows=@($other,$station)}
      [pscustomobject]@{rows=@($other)}
      [pscustomobject]@{rows=@($station,$station)}
    )) { ${body} }
  `;
  const ps = path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const output = execFileSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(mocks+snapshots,'utf16le').toString('base64')],{encoding:'utf8',timeout:12000,windowsHide:true,stdio:['ignore','pipe','pipe']});
  const expected={...wlan,id:'01234567-89ab-cdef-0123-456789abcdef'};
  assert.deepEqual(output.trim().split(/\r?\n/).map(line=>JSON.parse(line)),
    [[{...expected,bssid}],[{...expected,bssid:null}],[{...expected,bssid:null}]]);
});
