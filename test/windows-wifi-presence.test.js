import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {fixture} from './fixtures/desktop-modes.mjs';
import * as adapters from '../app/src/lan-adapters.js';

const route='/api/setup/ap-wifi-presence';
// Invoke the handler in memory. Stub even the existing log's startup inventory.
function desktop(t,setupOptions,extra={}) {
  const mock=t.mock.method(os,'networkInterfaces',()=>({}));
  syncBuiltinESMExports();
  try {
    const f=fixture({desktopPlatform:'win32',setupOptions,...extra});
    t.after(()=>f.server.emit('close'));
    return f.request;
  } finally { mock.mock.restore();syncBuiltinESMExports(); }
}

test('Windows AP presence is an on-demand read, not a startup or capabilities query',async t=>{
  let calls=0;
  const request=desktop(t,{readWifiPresence:async()=>{calls++;return false;}});
  assert.deepEqual(await request('/api/setup/capabilities'),[200,{
    enabled:true,networkLog:true,winAPPrepare:true,winAPPreflight:true,smartReceiverCheck:true
  }]);
  assert.equal(calls,0);
  assert.deepEqual(await request(route),[200,{apWifiAvailable:false}]);
  assert.equal(calls,1);
});

test('only explicit booleans can leave the presence endpoint; failures are inconclusive',async t=>{
  for(const value of [true,undefined,null,0,'false',{error:'private'},new Error('private')]){
    const request=desktop(t,{readWifiPresence:async()=>{if(value instanceof Error)throw value;return value;}});
    assert.deepEqual(await request(route),[200,value===true?{apWifiAvailable:true}:{}]);
  }
});

test('hosted, Mac, Smart-only and non-local or unauthorized calls cannot inspect Windows hardware',async t=>{
  let calls=0;
  const options={readWifiPresence:async()=>{calls++;return false;}};
  const request=desktop(t,options);
  for(const headers of [{'x-lumatess-session':''},{origin:'https://other.invalid'},{'x-forwarded-for':'127.0.0.1'}]){
    assert.equal((await request(route,undefined,headers))[0],403);
  }
  assert.equal((await request(route+'?x=1'))[0],404);
  assert.equal((await request(route,{}))[0],404);
  for(const other of [desktop(t,undefined,{desktopModes:false,desktopPlatform:undefined,authorizeClient:undefined}),
    desktop(t,options,{desktopPlatform:'darwin'}),desktop(t,{...options,smartOnly:true})]){
    assert.equal((await other(route))[0],404);
  }
  assert.equal(calls,0);
});

const ethernet={InterfaceType:6,NdisPhysicalMedium:14};
const win={platform:'win32',systemRoot:'C:\\Windows'};
const inspect=rows=>adapters.readWindowsWifiPresence({...win,run:async()=>({stdout:JSON.stringify(rows),stderr:''})});

test('only a complete nonempty inventory of physical 802.3 adapters establishes Ethernet-only',async()=>{
  assert.equal(typeof adapters.readWindowsWifiPresence,'function');
  assert.equal(await inspect([ethernet]),false);
  assert.equal(await inspect([ethernet,ethernet]),false);
  for(const rows of [[],{},null,[null],[{}],[ethernet,{}],[ethernet,{InterfaceType:6}],
    [ethernet,{InterfaceType:6,NdisPhysicalMedium:0}],[ethernet,{InterfaceType:53,NdisPhysicalMedium:14}],
    [{InterfaceType:'6',NdisPhysicalMedium:14}],[{InterfaceType:6,NdisPhysicalMedium:'14'}]]){
    assert.equal(await inspect(rows),undefined);
  }
});

test('disconnected, disabled and legacy Wi-Fi adapters keep AP enabled independent of SSID',async()=>{
  for(const wifi of [{InterfaceType:71,NdisPhysicalMedium:9,Status:'Disconnected'},
    {InterfaceType:71,NdisPhysicalMedium:0,Status:'Disabled'},
    {InterfaceType:6,NdisPhysicalMedium:1},{InterfaceType:6,NdisPhysicalMedium:9}]){
    assert.equal(await inspect([ethernet,wifi]),true);
  }
});

test('fixed, bounded Windows inventory has no active link filter or location query',async()=>{
  const calls=[];
  const run=async(...args)=>{calls.push(args);return {stdout:JSON.stringify([ethernet]),stderr:''};};
  assert.equal(await adapters.readWindowsWifiPresence({...win,platform:'darwin',run}),undefined);
  assert.equal(await adapters.readWindowsWifiPresence({...win,run}),false);
  assert.equal(calls.length,1);
  const [[exe,args,options]]=calls;
  assert.equal(exe,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(args.slice(0,-1),['-NoProfile','-NonInteractive','-Command']);
  assert.match(args.at(-1),/Get-NetAdapter -Physical -IncludeHidden -ErrorAction Stop/);
  assert.match(args.at(-1),/Select-Object InterfaceType,NdisPhysicalMedium/);
  assert.doesNotMatch(args.at(-1),/Status|Where-Object|SSID|Get-Net(?:IP|Route|Connection)|netsh|Add-Type|Set-|Test-Connection/i);
  assert.equal(options.windowsHide,true);
  assert.ok(!options.shell && options.timeout>0 && options.timeout<=3000 && options.maxBuffer<=16384);
  assert.equal(options.env.PSModulePath,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');
});

test('timeout, denial, partial and malformed output never disable AP or expose details',async t=>{
  const stdout=JSON.stringify([ethernet]);
  for(const result of [Object.assign(Error('timeout'),{killed:true,stdout}),Error('access denied'),
    {stdout,stderr:'partial inventory'},{stdout:'[{'},{stdout:''},{stdout:'null'}]){
    const run=async()=>{if(result instanceof Error)throw result;return result;};
    const request=desktop(t,{readWifiPresence:()=>adapters.readWindowsWifiPresence({...win,run})});
    assert.deepEqual(await request(route),[200,{}]);
  }
});

test('overlapping reads share one process but a later read can see newly attached Wi-Fi',async t=>{
  const wait=Promise.withResolvers();
  let calls=0;
  const request=desktop(t,{readWifiPresence:async()=>++calls===1?wait.promise:true});
  const first=request(route),second=request(route);
  wait.resolve(false);
  assert.deepEqual(await first,[200,{apWifiAvailable:false}]);
  assert.deepEqual(await second,[200,{apWifiAvailable:false}]);
  assert.equal(calls,1);
  assert.deepEqual(await request(route),[200,{apWifiAvailable:true}]);
  assert.equal(calls,2);
});
