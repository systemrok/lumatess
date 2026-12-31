import test from 'node:test';
import assert from 'node:assert/strict';
import * as logs from '../app/src/network-log.js';

const fields=['Device','OS','OS build','Security','Architecture','Runtime','Display','Permissions',
  'Network','Power','Session','Capabilities','Deployment','Revision'];
function contract(environment, keys=fields) {
  assert.ok(environment);
  assert.equal(Object.getPrototypeOf(environment),Object.prototype);
  assert.deepEqual(Object.keys(environment).sort(),[...keys].sort());
  for(const [key,value] of Object.entries(environment)) {
    assert.equal(typeof value,'string');
    assert.ok(value.length>0 && value.length<=(['Device','OS'].includes(key)?80:140));
    assert.doesNotMatch(value,/[|\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|private|Mozilla|192\.0\.2\./iu);
  }
}

test('one pinned Startup retains legacy fields and keeps adapter details outside its environment',()=>{
  let reads=0;
  const log=logs.createSetupNetworkLog(undefined,()=>{
    reads++;
    return {'private adapter':[{address:'192.0.2.5',family:'IPv4',mac:'private'}]};
  });
  const [event,nic]=log.snapshot().startup;
  assert.equal(event.operation,'Startup');
  assert.equal(event.node,process.versions.node);
  assert.equal(event.arch,process.arch);
  assert.equal(nic.interface,'private adapter');
  contract(event.environment);
  assert.ok(event.environment.Runtime.includes(`Node.js ${event.node}`));
  assert.ok(event.environment.Architecture.includes(event.arch));
  assert.match(event.environment.Deployment,/Node\.js/);
  assert.equal(event.environment.Power,'Unavailable');
  assert.equal(log.snapshot().startup.length,2);
  assert.equal(reads,1);
});

const publicKeys=['Platform','OS','OS build','Architecture','Runtime','Capabilities','Deployment','Revision'];
test('public projection reports container userspace separately from kernel, only with Docker evidence',()=>{
  const facts={platform:'linux',release:'6.6.41-private.host',arch:'arm64',docker:true,
    osRelease:'ID=alpine\nPRETTY_NAME="private"\nVERSION_ID="3.21.2"\n',
    revision:'abcdef0123456789abcdef0123456789abcdef01',networks:['private'],hostname:'private'};
  const docker=logs.publicServerEnvironment(true,facts);
  contract(docker,publicKeys);
  assert.equal(docker.Platform,'Docker');
  assert.equal(docker.OS,'Alpine Linux 3.21.2');
  assert.equal(docker['OS build'],'Linux kernel 6.6.41');
  assert.equal(docker.Architecture,'arm64');
  assert.match(docker.Deployment,/Docker.*Node\.js/);
  assert.match(docker.Runtime,/Lumatess .*build \d+/);
  assert.match(docker.Capabilities,/bundled modes/);
  assert.equal(docker.Revision,'abcdef012345');
  for(const invalid of ['abcdef0|private','abcdef0123456789abcdef0123456789abcdef01\n','a'.repeat(64),undefined])
    assert.equal(logs.publicServerEnvironment(true,{...facts,revision:invalid}).Revision,'Unavailable');
  const node=logs.publicServerEnvironment(false,{...facts,docker:'true',arch:'private',
    osRelease:'ID=private\nVERSION_ID="3.21.2|private"\n',release:'192.0.2.4'});
  contract(node,publicKeys);
  assert.equal(node.Platform,'Node.js');
  assert.equal(node.OS,'Linux');
  assert.equal(node['OS build'],'Unavailable');
  assert.equal(node.Architecture,'Unavailable');
  assert.doesNotMatch(node.Capabilities,/bundled modes/);
  assert.equal(node.Revision,'Unavailable');
});

// Invoke the actual request listener in memory. No server bind, system adapter
// commands, settings, discovery, device traffic or network requests.
import childProcess from 'node:child_process';
import os from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {fileURLToPath} from 'node:url';
async function serverFixture(t,options={}) {
  const original=childProcess.execFile, inventory=os.networkInterfaces;
  childProcess.execFile=(exe,args,opts,done)=>done(null,{stdout:process.platform==='win32'?'[]':'',stderr:''});
  os.networkInterfaces=()=>({'private adapter':[{family:'IPv4',address:'192.0.2.1'}]});
  syncBuiltinESMExports();
  t.after(()=>{childProcess.execFile=original;os.networkInterfaces=inventory;syncBuiltinESMExports();});
  const {createStudioServer}=await import('../app/src/server.js');
  const server=createStudioServer({dataDir:fileURLToPath(new URL('./missing-test-profile/',import.meta.url)),
    modeOptions:{bundled:true},deviceProtocol:{listIPv4Interfaces:()=>[]},...options});
  t.after(()=>server.emit('close'));
  const [handle]=server.listeners('request');
  return async(url,{method='GET',host='localhost:5177',headers={},remoteAddress='127.0.0.1'}={})=>{
    let status,body;
    await handle({method,url,rawHeaders:['Host',host],headers:{host,...headers},socket:{remoteAddress,localPort:5177}},
      {setHeader(){},writeHead(code){status=code;},end(value){body=JSON.parse(value);}});
    return {status,body};
  };
}

test('existing interfaces GET returns only public fields; no authorization or route changes',async t=>{
  const request=await serverFixture(t);
  const {status,body}=await request('/api/interfaces',{headers:{'user-agent':'Mozilla private'}});
  assert.equal(status,200);
  assert.deepEqual(body.interfaces,[]);
  contract(body.serverEnvironment,publicKeys);
  assert.deepEqual(body.serverEnvironment,logs.publicServerEnvironment(true));
  for(const [url,opts,expected] of [['/api/interfaces',{headers:{'sec-fetch-site':'cross-site'}},403],
    ['/api/interfaces?x',{},403],['/api/interfaces',{method:'POST'},405],
    ['/api/logs/startup',{remoteAddress:'192.0.2.2'},403],['/api/setup/network-log',{},404]]) {
    const result=await request(url,opts);
    assert.equal(result.status,expected,url);
    assert.equal(result.body.serverEnvironment,undefined);
    assert.equal(result.body.startup,undefined);
  }
});

test('protected hosted startup carries the same deployment facts without changing its envelope',async t=>{
  const request=await serverFixture(t);
  const env=process.env;
  try {
    process.env={LUMATESS_PUBLIC_ORIGIN:'https://example.test',LUMATESS_ENABLE_LAN_LOGS:'1',LUMATESS_ENABLE_ORIGIN_SETTINGS:'1'};
    const url='/api/logs/startup',host='example.test';
    const {status,body}=await request(url,{host});
    assert.equal(status,200);
    assert.deepEqual(Object.keys(body).sort(),['app','build','capacity','startup','version']);
    contract(body.startup[0].environment);
    assert.equal(body.startup[1].interface,'private adapter');
    const {Platform,...expected}=logs.publicServerEnvironment(true);
    for(const [field,value] of Object.entries(expected))assert.equal(body.startup[0].environment[field],value);
    assert.equal((await request(url,{host,remoteAddress:'192.0.2.2'})).status,403);
    assert.equal((await request(url,{host,headers:{origin:'https://another.test'}})).status,403);
    process.env.LUMATESS_ENABLE_LAN_LOGS='0';
    assert.equal((await request(url,{host})).status,403);
  } finally {process.env=env;}
});

import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {win32} from 'node:path';
import {promisify} from 'node:util';
const main=readFileSync(new URL('../platforms/desktop/main.cjs',import.meta.url),'utf8');
async function nativeFacts(platform,overrides={}) {
  const queries=[];
  const electron={app:{isPackaged:true,runningUnderARM64Translation:platform==='darwin',
    setName(){},setAppUserModelId(){},requestSingleInstanceLock:()=>false,quit(){},on(){}},
    screen:{getPrimaryDisplay:()=>({size:{width:1536,height:960},scaleFactor:1.25,label:'private'})},
    powerMonitor:{isOnBatteryPower:()=>true},net:{isOnline:()=>false}};
  const process={platform,arch:'x64',env:{SystemRoot:'C:\\Windows',EXTRA:'private'},
    versions:{electron:'39.1.2',chrome:'142.0.7444.45'},getSystemVersion:()=> '15.4.1'};
  const registry={EditionID:'Professional',DisplayVersion:'24H2',UBR:'0x65f'};
  const execFile=()=>assert.fail('unexpected native command');
  // Only emulate OS metadata reads. No Electron session or native command is started.
  const run=async(exe,args,options)=>{
    queries.push([exe,...args]);
    assert.ok(options.timeout>0 && options.timeout<=1500 && options.maxBuffer<=8192);
    assert.ok(!options.shell && !JSON.stringify(options.env).includes('private'));
    if(overrides.fail)throw Error('private');
    if(platform==='win32') {
      assert.equal(exe,'C:\\Windows\\System32\\reg.exe');
      assert.equal(args[0],'query');
      assert.equal(args[1],'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion');
      const key=args[3];
      assert.ok(Object.hasOwn(registry,key));
      return {stdout:`\r\n    ${key}    ${key==='UBR'?'REG_DWORD':'REG_SZ'}    ${registry[key]}\r\n`};
    }
    assert.equal(exe,'/usr/sbin/sysctl');
    assert.equal(args[0],'-n');
    return {stdout:({'hw.model':'MacBookPro18,3\n','kern.osversion':'24E263\n'})[args[1]]};
  };
  execFile[promisify.custom]=run;
  const modules={electron,'node:crypto':{},'node:path':win32,'node:child_process':{execFile},
    'node:util':{promisify},'node:os':{machine:()=> 'x86_64',release:()=>platform==='win32'?'10.0.26100':'24.4.0'},
    '../../package.json':{version:'1.0.0'}};
  const facts=await runInNewContext(main+'\ndesktopStartup()', {process,require:name=>modules[name]});
  assert.deepEqual(queries.map(q=>q[platform==='win32'?4:2]).sort(),platform==='win32'?Object.keys(registry).sort():['hw.model','kern.osversion']);
  return facts;
}

test('desktop shell starts without waiting for facts, but Logs retains the launch snapshot',async t=>{
  const {promise,resolve}=Promise.withResolvers();
  const headers={native:'yes'};
  const request=await serverFixture(t,{desktopModes:true,desktopPlatform:'win32',desktopStartup:promise,
    authorizeClient:req=>req.headers.native==='yes',setupOptions:{}});
  assert.equal((await request('/api/studio/modes',{headers})).status,200);
  assert.equal((await request('/api/setup/network-log')).status,403);
  const first=request('/api/setup/network-log',{headers});
  resolve(await nativeFacts('win32'));
  const result=await first;
  assert.equal(result.body.startup[0].environment.OS,'Windows 11 Pro 24H2');
  assert.deepEqual((await request('/api/setup/network-log',{headers})).body.startup,result.body.startup);
  const start=main.slice(main.indexOf('async function start(){'));
  assert.ok(start.includes('desktopStartup()') && start.indexOf('desktopStartup()')<start.indexOf('await import('));
  assert.doesNotMatch(start,/await desktopStartup\(/);
});

test('optional metadata failures cannot prevent a bounded, sanitized desktop log',async t=>{
  const request=await serverFixture(t,{desktopModes:true,desktopPlatform:'darwin',desktopStartup:Promise.reject(Error('private-error')),
    authorizeClient:req=>req.headers.native==='yes',setupOptions:{}});
  const result=await request('/api/setup/network-log',{headers:{native:'yes'}});
  assert.equal(result.status,200);
  assert.doesNotMatch(JSON.stringify(result.body),/private-error/);
  assert.match(result.body.startup[0].environment.Deployment,/Electron/);
});

test('Windows startup collects bounded desktop facts behind the native gate only',async t=>{
  const desktopStartup=await nativeFacts('win32');
  const request=await serverFixture(t,{desktopModes:true,desktopPlatform:'win32',desktopStartup,
    authorizeClient:req=>req.headers.native==='yes',setupOptions:{}});
  const url='/api/setup/network-log',headers={native:'yes'};
  assert.equal((await request(url)).status,403);
  assert.equal((await request(url,{headers,remoteAddress:'192.0.2.2'})).status,403);
  assert.equal((await request('/api/logs/startup',{headers})).status,403);
  const response=await request('/api/interfaces',{headers});
  assert.equal(response.status,200);
  assert.equal(response.body.serverEnvironment,undefined);
  const {body,status}=await request(url,{headers});
  assert.equal(status,200);
  const e=body.startup[0].environment;
  contract(e);
  assert.match(e.Deployment,/Electron/);
  assert.equal(e.OS,'Windows 11 Pro 24H2');
  assert.match(e['OS build'],/^10\.0\.26100\.\d+$/);
  assert.match(e.Architecture,/x64/);
  assert.match(e.Runtime,/Electron 39\.1\.2; Chromium 142\.0\.7444\.45; Node\.js /);
  assert.match(e.Display,/1536.*960.*1\.25/);
  assert.match(e.Capabilities,/Smart.*AP.*Windows/);
  assert.match(e.Security,/sandbox/);
  assert.equal(e.Permissions,'Web permission prompts disabled by app policy; Windows Wi-Fi access not tested here');
  assert.match(e.Network,/offline/);
  assert.equal(e.Power,'Battery');
});

test('macOS model and Darwin build stay distinct; Rosetta and native ARM64 are distinguished',async()=>{
  const facts=await nativeFacts('darwin');
  const project=desktop=>logs.createSetupNetworkLog('darwin',()=>({}),{desktop,macWifiAutofill:true}).snapshot().startup[0].environment;
  const e=project(facts);
  contract(e);
  assert.equal(e.Device,'MacBookPro18,3');
  assert.equal(e.OS,'macOS 15.4.1');
  assert.equal(e['OS build'],'24E263; Darwin 24.4.0');
  assert.match(e.Architecture,/Apple Silicon.*x64.*Rosetta/);
  assert.match(e.Capabilities,/Wi-Fi autofill/);
  assert.match(project({...facts,arch:'arm64',translated:false}).Architecture,/Apple Silicon.*arm64.*native/);
  assert.match(project({...facts,translated:false}).Architecture,/Intel.*x64/);
  const unknown=project({...facts,translated:undefined});
  assert.doesNotMatch(unknown.Architecture,/Intel|Rosetta|Apple Silicon/);
});

test('unsupported desktop metadata cannot supply free-form values or prevent startup',async()=>{
  for(const platform of ['darwin','win32']) {
    const failed=await nativeFacts(platform,{fail:true});
    const desktop={...failed,model:'MacBookPro18,3|private',systemVersion:'192.0.2.3',macBuild:'24E263\nprivate',
      arch:'private',machine:'private',translated:null,release:'private',displayVersion:'24H2\nprivate',
      edition:'private',ubr:'0x50 private',chrome:'Mozilla/5.0',electron:'private'.repeat(200),
      online:'private',battery:[],width:NaN,height:Infinity,scale:1e12,Session:'private'};
    const e=logs.createSetupNetworkLog(platform,()=>{throw Error('private');},{desktop}).snapshot().startup[0].environment;
    contract(e);
    for(const key of ['OS build','Device','Architecture','Display','Network','Power','Session','Revision'])assert.equal(e[key],'Unavailable',key);
    assert.equal(e.OS,platform==='darwin'?'macOS':'Windows');
    assert.match(e.Runtime,/Electron Unavailable; Chromium Unavailable/);
  }
});

test('runtime labels reject unrecognized Node build suffixes and report Windows emulation honestly',()=>{
  const node=Object.getOwnPropertyDescriptor(process.versions,'node');
  try {
    Object.defineProperty(process.versions,'node',{...node,value:'22.1.0-private|'+ 'X'.repeat(200)});
    const server=logs.publicServerEnvironment(true);
    contract(server,publicKeys);
    assert.match(server.Runtime,/Node\.js Unavailable/);
    const desktop={arch:'x64',machine:'x86_64',translated:true,release:'10.0.26100'};
    const row=logs.createSetupNetworkLog('win32',()=>({}),{desktop}).snapshot().startup[0];
    assert.equal(row.node,'Unavailable');
    const e=row.environment;
    contract(e);
    assert.equal(e.Architecture,'arm64 CPU; x64 process');
    assert.match(e.Runtime,/Node\.js Unavailable/);
  } finally {Object.defineProperty(process.versions,'node',node);}
});

test('Docker can carry a supplied source revision without a daemon or image inspection',async()=>{
  const {readFileSync}=await import('node:fs');
  const recipe=readFileSync(new URL('../deploy/Dockerfile',import.meta.url),'utf8');
  assert.match(recipe,/^ARG LUMATESS_IMAGE_REVISION\s*$/m);
  assert.match(recipe,/^ENV LUMATESS_IMAGE_REVISION=\$\{LUMATESS_IMAGE_REVISION\}$/m);
  assert.doesNotMatch(recipe,/docker\.sock/);
  const facts={platform:'linux',docker:true,release:'6.1.0',arch:'x64'};
  for(const revision of ['', 'untrusted', 'bad|metadata', 'a'.repeat(64)])
    assert.equal(logs.publicServerEnvironment(true,{...facts,revision}).Revision,'Unavailable');
});
