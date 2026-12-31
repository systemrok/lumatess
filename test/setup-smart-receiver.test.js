import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as turn} from 'node:timers/promises';
import * as smart from '../app/src/setup-smart.js';
import {Readable} from 'node:stream';
import os from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createStudioServer} from '../app/src/server.js';

const row={interface:'Fixture Wi-Fi',address:'192.168.20.4',netmask:'255.255.255.0'};
const [sender]=await smart.smartNetworks({platform:'win32',read:()=>[{interface:row.interface,localIp:row.address,band:'2.4'}],list:()=>[row]});
function fixture(overrides={}) {
  const binds=[],timers=new Map(); let closes=0;
  const socket=new EventEmitter();
  socket.bind=(args,cb)=>{binds.push(args);queueMicrotask(cb);};
  socket.close=cb=>{closes++;queueMicrotask(cb);};
  const env={platform:'win32',list:()=>[row],privateProfile:async()=>true,socket:()=>socket,
    later:(fn,ms)=>{const id={};timers.set(id,{fn,ms});return id;},clear:id=>timers.delete(id),...overrides};
  const prepare=(choice=sender.choice,signal)=>smart.prepareSmartReceiver(choice,signal,env);
  return {env,prepare,binds,timers,socket,get closes(){return closes;}};
}
test('private selected sender opens only the real reply port, sends nothing and closes before ready',async()=>{
  const f=fixture();
  assert.deepEqual(await f.prepare(),{ready:true});
  assert.deepEqual(f.binds,[{port:18266,address:row.address,exclusive:true}]);
  assert.equal(f.closes,1);assert.equal(f.timers.size,0);
  assert.equal(f.socket.listenerCount('message'),0);
});

test('invalid, ambiguous, public, changed or unconfirmed profile never opens a socket',async()=>{
  for(const overrides of [{platform:'darwin'}, {privateProfile:()=>false},{privateProfile:()=>{throw Error();}},
    {list:()=>[row,row]},{list:()=>[{...row,address:'203.0.113.5'}]}, {list:(()=>{let count=0;return ()=>count++?[]:[row];})()}]) {
    const f=fixture(overrides);assert.deepEqual(await f.prepare(),{ready:false});assert.equal(f.closes,0);assert.equal(f.binds.length,0);
  }
  const f=fixture();for(const choice of ['0.0.0.0',{choice:sender.choice},sender.choice+'\n']) assert.deepEqual(await f.prepare(choice),{ready:false});
  assert.equal(f.binds.length,0);
});
test('Windows profile query accepts only a unique matching Private profile (fixture cmdlets)',{skip:process.platform!=='win32'},async()=>{
  // Execute the fixed query against shadowed PowerShell commands. No host
  // interface/profile queries, firewall operations, or sockets are involved.
  for(const [alias,profiles,ok] of [['Fixture Wi-Fi',['Private'],true],['other',['Private'],false],
    ['Fixture Wi-Fi',['Public'],false],['Fixture Wi-Fi',['DomainAuthenticated'],false],['Fixture Wi-Fi',['Private','Public'],false]]) {
    const run=async(exe,args,opt)=>{
      const cmd=args.at(-1);
      assert.doesNotMatch(cmd,/Set-|New-|Remove-|netsh|ping|Fixture/i);
      assert.equal(opt.env.LUMATESS_PROFILE_IP,row.address);assert.equal(opt.env.LUMATESS_PROFILE_ALIAS,row.interface);
      assert.ok(opt.timeout>0 && opt.timeout<10000);
      const fixtures="function Get-NetIPAddress($AddressFamily,$IPAddress){ if($AddressFamily -ne 'IPv4' -or $IPAddress -ne '192.168.20.4'){throw 'fixture'}; [pscustomobject]@{InterfaceIndex=3;InterfaceAlias=$env:TEST_ALIAS} }; " +
        "function Get-NetConnectionProfile($InterfaceIndex){ if($InterfaceIndex -ne 3){throw 'fixture'}; foreach($c in $env:TEST_PROFILES.Split(',')){[pscustomobject]@{NetworkCategory=$c}} }; ";
      return promisify(execFile)(exe,[...args.slice(0,-1),fixtures+cmd],{...opt,env:{...opt.env,TEST_ALIAS:alias,TEST_PROFILES:profiles.join(',')}});
    };
    assert.equal(await smart.readPrivateProfile(sender,undefined,run),ok);
  }
});
test('cancellation during profile lookup prevents a late bind; timeout/error/abort close pending bind',async()=>{
  let release;const c=new AbortController(),f=fixture({privateProfile:()=>new Promise(r=>{release=r;})});
  const p=f.prepare(sender.choice,c.signal);await turn();c.abort();release(true);assert.deepEqual(await p,{ready:false});assert.equal(f.binds.length,0);
  for(const reason of ['timeout','error','abort']) {
    const f=fixture(),c=new AbortController();let late;f.socket.bind=(_options,cb)=>{late=cb;};
    const p=f.prepare(sender.choice,c.signal);await turn();
    if(reason==='error')f.socket.emit('error',Error());else if(reason==='abort')c.abort();else {const [{fn,ms}]=f.timers.values();assert.ok(ms>0 && ms<=1000);fn();}
    assert.deepEqual(await p,{ready:false});late();assert.equal(f.closes,1);assert.equal(f.timers.size,0);
  }
});

// Exercise the actual HTTP router with in-memory request/response streams: no listener.
function request(server,action,{method='POST',origin='http://127.0.0.1',token='fixture',type='application/json',
  body={choice:sender.choice},response,remoteAddress='127.0.0.1',localPort=80}={}) {
  const req=Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req,{url:'/api/setup/'+action,method,socket:{remoteAddress,localPort},
    rawHeaders:['Host','127.0.0.1'],headers:{host:'127.0.0.1',origin,'x-fixture':token,'content-type':type}});
  return new Promise(resolve=>{const res=response??new EventEmitter();Object.assign(res,{setHeader(){},writeHead(n){this.status=n;},end(s){resolve([this.status,JSON.parse(s)]);}});server.emit('request',req,res);});
}
test('preparation is a native Windows same-origin POST; rejects extra fields and concurrent sends',async t=>{
  // Server startup also captures a diagnostic interface inventory.
  const inventory=t.mock.method(os,'networkInterfaces',()=>({}));
  syncBuiltinESMExports();
  t.after(()=>{inventory.mock.restore();syncBuiltinESMExports();});
  let release,signal,count=0;
  const options={desktopModes:true,desktopPlatform:'win32',authorizeClient:req=>req.headers['x-fixture']==='fixture',setupOptions:{prepareSmartReceiver:(choice,s)=>{
    assert.equal(choice,sender.choice);count++;signal=s;return new Promise(r=>{release=r;});}}};
  const s=createStudioServer(options);
  assert.equal((await request(s,'capabilities',{method:'GET'}))[1].smartReceiverCheck,true);
  for(const [args,status] of [[{method:'GET'},405],[{origin:''},403],[{remoteAddress:'192.0.2.1'},403],[{localPort:81},403],
    [{token:''},403],[{type:'text/plain'},415],[{body:{choice:sender.choice,address:row.address}},400],[{body:{choice:'x'}},400]])
    assert.equal((await request(s,'smart-prepare',args))[0],status);
  assert.equal(count,0);
  const response=new EventEmitter(),p=request(s,'smart-prepare',{response});await turn();assert.equal(count,1);
  assert.equal((await request(s,'smart-prepare'))[0],409);assert.equal((await request(s,'start'))[0],409);
  response.emit('close');assert.equal(signal.aborted,true);release({ready:false});assert.deepEqual(await p,[200,{ready:false}]);
  for(const alt of [{},{...options,desktopPlatform:'darwin'},{...options,desktopModes:false}]){
    const server=createStudioServer(alt);assert.equal((await request(server,'capabilities',{method:'GET'}))[1].smartReceiverCheck,undefined);
    assert.equal((await request(server,'smart-prepare'))[0],404);
  }
});
