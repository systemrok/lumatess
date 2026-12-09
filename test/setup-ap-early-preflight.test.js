import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {execFile} from 'node:child_process';
import {createAPBackend} from '../app/src/setup-ap.js';
import {createStudioServer} from '../app/src/server.js';

const home = {address:'10.14.2.17', prefix:24, profile:'Private'};
function fixture(rows, event='listening') {
  const log=[];
  const backend=createAPBackend({earlyInventory:async()=>rows, inventory:async()=>[], makeSocket:assert.fail,
    makeServer(){const s=new EventEmitter();s.listen=opts=>{log.push(['listen',opts.host,opts.port,opts.exclusive]);queueMicrotask(()=>s.emit(event,{code:'EADDRINUSE'}));};
      s.close=cb=>{log.push(['close']);queueMicrotask(cb);};return s;}});
  return {backend,log};
}
test('first Windows AP check listens on the current private home Wi-Fi before joining Tittle-AP, not an AP route proof',async()=>{
  const {backend,log}=fixture([home]);
  assert.equal(typeof backend.preflightAP,'function');
  assert.deepEqual(await backend.preflightAP(),{ready:true,profile:'Private',reason:'checked'});
  assert.deepEqual(log,[['listen',home.address,9999,true],['close']]);
  assert.deepEqual(await backend.prepareAP(),{ready:false});
});
test('public, unknown, ambiguous, disconnected and invalid local addresses never open a socket',async()=>{
  for(const [rows,profile,reason] of [
    [[{...home,profile:'Public'}],'Public','profile'],[[{...home,profile:'DomainAuthenticated'}],'unknown','profile'],
    [[home,home],'unknown','ambiguous'],[[],'unknown','no-wifi'],
    ...['0.0.0.0','127.0.0.1','10.14.2.0','10.14.2.255','8.8.8.8'].map(address=>[[{...home,address}],'Private','address'])]){
    const {backend,log}=fixture(rows);assert.deepEqual(await backend.preflightAP(),{ready:false,profile,reason});assert.deepEqual(log,[]);
  }
  const {backend,log}=fixture([home],'error');assert.deepEqual(await backend.preflightAP(),{ready:false,profile:'Private',reason:'port-busy'});assert.equal(log.length,2);
});
test('cancelling while inspecting does not late-bind; a stalled close cannot report success or hold setup indefinitely',async()=>{
  const scope=new AbortController(),hold=Promise.withResolvers();let binds=0;
  const backend=createAPBackend({earlyInventory:()=>hold.promise,makeServer:()=>{binds++;throw Error();}});
  const check=backend.preflightAP(scope.signal);scope.abort();hold.resolve([home]);assert.equal((await check).ready,false);assert.equal(binds,0);
  const stalled=createAPBackend({earlyInventory:async()=>[home],receiverMs:15,makeServer:()=>{const s=new EventEmitter();s.listen=()=>queueMicrotask(()=>s.emit('listening'));s.close=()=>{};return s;}});
  assert.equal((await stalled.preflightAP()).ready,false);
});
test('actual first-run PowerShell filters physical Wi-Fi, profile and local source using only fixture cmdlets',{skip:process.platform!=='win32'},async()=>{
  const mocks=`
    function Get-NetAdapter([switch]$Physical) {
      if (-not $Physical) {throw 'physical required'}
      [pscustomobject]@{Status='Up';InterfaceType=6;ifIndex=1}
      [pscustomobject]@{Status='Down';InterfaceType=71;ifIndex=2}
      [pscustomobject]@{Status='Up';InterfaceType=71;ifIndex=7}
    }
    function Get-NetConnectionProfile($InterfaceIndex) {
      if ($InterfaceIndex -ne 7) {throw 'wrong adapter'}
      foreach ($category in $env:MOCK_PROFILES.Split(',')) { [pscustomobject]@{NetworkCategory=$category} }
    }
    function Get-NetIPAddress($InterfaceIndex,$AddressFamily,$IPAddress) {
      if ($AddressFamily -ne 'IPv4') {throw 'IPv4 required'}
      if ($InterfaceIndex -eq 7) {
        [pscustomobject]@{AddressState='Tentative';SkipAsSource=$false;IPAddress='10.1.1.2'}
        [pscustomobject]@{AddressState='Preferred';SkipAsSource=$true;IPAddress='10.1.1.3'}
      } elseif ($IPAddress -ne '10.14.2.17') {throw 'wrong source'}
      [pscustomobject]@{AddressState='Preferred';SkipAsSource=$false;IPAddress='10.14.2.17';PrefixLength=24}
      if ($IPAddress -and $env:MOCK_ALIAS -eq 'yes') { [pscustomobject]@{IPAddress=$IPAddress} }
    }
  `;
  for(const [profiles,alias,category,reason] of [['Private','no','Private','checked'],['Public','no','Public','profile'],['Private,Public','no','unknown','profile'],['Private','yes','Private','address']]){
    let called=0;const backend=createAPBackend({runFile:(exe,args,opt,cb)=>{
      assert.doesNotMatch(args.at(-1), /Set-|Remove-|New-|Test-Connection|Test-NetConnection|netsh|Firewall|GetConnectedSsid/i);
      assert.ok(opt.timeout>0 && opt.timeout<10000);assert.equal(opt.windowsHide,true);
      execFile(exe,[...args.slice(0,-1),mocks+args.at(-1)],{...opt,env:{...opt.env,MOCK_PROFILES:profiles,MOCK_ALIAS:alias}},cb);
    },makeServer:()=>{const s=new EventEmitter();s.listen=opts=>{assert.equal(opts.host,home.address);called++;queueMicrotask(()=>s.emit('listening'));};s.close=cb=>cb();return s;},makeSocket:assert.fail});
    assert.deepEqual(await backend.preflightAP(),{ready:reason==='checked',profile:category,reason});assert.equal(called,Number(reason==='checked'));
  }
});
test('only Windows native POST {} can start early preflight; busy requests do not overlap and replies omit inventory',async t=>{
  for(const platform of ['win32','darwin','web']){
    const hold=Promise.withResolvers(),started=Promise.withResolvers();let calls=0;
    const s=createStudioServer(platform==='web'?{}:{desktopModes:true,desktopPlatform:platform,authorizeClient:req=>req.headers['x-test-native']==='yes',setupOptions:{preflightAP:async()=>{calls++;started.resolve();return hold.promise;}}});
    await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>{s.closeAllConnections();return new Promise(r=>s.close(r));});
    const base=`http://127.0.0.1:${s.address().port}`,url=base+'/api/setup/ap-preflight';
    const post=(body,origin=base,key='yes')=>fetch(url,{method:'POST',headers:{origin,'content-type':'application/json','x-test-native':key},body:JSON.stringify(body)});
    const caps=await (await fetch(base+'/api/setup/capabilities',{headers:{'x-test-native':'yes'}})).json();assert.equal(caps.winAPPreflight===true,platform==='win32');
    if(platform!=='win32'){assert.equal((await post({})).status,404);continue;}
    assert.equal((await post({},base,'no')).status,403);assert.equal((await post({},'http://wrong.invalid')).status,403);
    assert.equal((await post({address:home.address})).status,400);assert.equal((await post({password:'fixture'})).status,400);
    const one=post({});await started.promise;assert.equal((await post({})).status,409);hold.resolve({ready:true,profile:'Private',reason:'checked',address:home.address});
    assert.deepEqual(await (await one).json(),{ready:true,profile:'Private',reason:'checked'});assert.equal(calls,1);
  }
});
