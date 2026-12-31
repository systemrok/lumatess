import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import {once} from 'node:events';
import {createStudioServer} from '../app/src/server.js';
import {readCurrentMode} from '../app/src/tittle-protocol.js';


const origin='http://cube.test:5177', host=new URL(origin).host;
const lamp='70051000010203ffffffffff0d0a', music='700540000000000008cb05203fffffffffff0d0a';
const ip='10.0.0.1', opt={'X-Lumatess-Probe-Reply':'1'};
async function listen(t,server){
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));return server.address().port;
}
async function fixture(t,options={},identitySource='device-info'){
  const env={LUMATESS_PUBLIC_ORIGIN:origin,LUMATESS_ENABLE_LAN_LOGS:'0',LUMATESS_ENABLE_ORIGIN_SETTINGS:'0'};
  for(const [k,v] of Object.entries(env)){
    const old=process.env[k];process.env[k]=v;t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  const peers=new Map(),writes=[], probes=[];
  async function peer(address,hex,wait=async()=>{}){
    const port=await listen(t,net.createServer(socket=>socket.once('data',async request=>{
      writes.push([address,request.toString('hex')]);const frame=Buffer.from(hex,'hex');
      socket.write(frame.subarray(0,2));await wait();setTimeout(()=>socket.end(frame.subarray(2)),5);
    })));peers.set(address,port);
  }
  const server=createStudioServer({...options,deviceProtocol:{probeTittle:async address=>{
    probes.push(address);if(!peers.has(address))throw Error('probe failed');return {source:identitySource,ipAddress:address};
  },readCurrentMode:(address,_timeout,_connect,identified)=>readCurrentMode(address,1500,()=>net.createConnection(peers.get(address),'127.0.0.1'),identified)}});
  const port=await listen(t,server);
  function request({path='/api/probe',method='POST',headers={},body={ip,includeCurrentMode:true}}={}){
    return new Promise((resolve,reject)=>{
      const fields={Host:host,Origin:origin,'Content-Type':'application/json',...headers};
      for(const k of Object.keys(fields))if(fields[k]===undefined)delete fields[k];
      const req=http.request({hostname:'127.0.0.1',port,path,method,agent:false,headers:fields},async res=>{
        try{const parts=[];for await(const p of res)parts.push(p);resolve([res.statusCode,JSON.parse(Buffer.concat(parts)),res.headers]);}catch(e){reject(e);}
      });req.on('error',reject);req.end(method==='POST'?JSON.stringify(body):undefined);
    });
  }
  return {peer,writes,probes,request,port};
}

function checkMode(body,mode,replyHex){
  assert.equal(body.device.currentMode,mode);
  assert.equal(body.probeReplyHex,undefined);
  assert.equal(body.receivedReplies,undefined);
}

test('only RC receive diagnostics preserve a split, unrecognized reply without retry',async t=>{
  const f=await fixture(t,{},'device-status'), hex='70057e01aa0d0a';await f.peer(ip,hex);
  const [status,result]=await f.request({headers:{'X-Lumatess-Receive-Bytes':'1'}});
  assert.equal(status,200);assert.equal(result.device.currentMode,null);
  assert.equal(result.probeReplyHex,undefined,'an unrecognized reply must not become a validated mode');
  assert.equal(Object.hasOwn(result,'receivedReplies'),false);
  assert.deepEqual(f.probes,[ip]);assert.deepEqual(f.writes,[[ip,'70050d0a']]);
});

test('authorized opt-in returns the complete fragmented mode frame only in an RC',async t=>{
  const f=await fixture(t);await f.peer(ip,music);
  const [status,result]=await f.request({headers:opt});assert.equal(status,200);checkMode(result,'Music',music);
  assert.deepEqual(Object.keys(result).sort(),['device','ok']);
  assert.deepEqual(f.probes,[ip]);assert.deepEqual(f.writes,[[ip,'70050d0a']]);
});

function absent([status,body],expected){
  assert.equal(status,expected);assert.equal(Object.hasOwn(body,'probeReplyHex'),false);
  assert.equal(Object.hasOwn(body,'networkLog'),false);return body;
}

test('normal probe authorization, explicit opt-in and includeCurrentMode are independent requirements',async t=>{
  const f=await fixture(t);await f.peer(ip,lamp);
  const forward={'X-Forwarded-Host':host,'X-Forwarded-Proto':'http'};
  for(const headers of [{},{'X-Lumatess-Log':'reply'},{'X-Lumatess-Probe-Reply':'01'},
    {'X-Lumatess-Probe-Reply':['1','1']},{...opt,Origin:undefined,...forward}]){
    assert.equal(absent(await f.request({headers}),200).device.currentMode,'Lamp (off)');
  }
  for(const originHeaders of [{Origin:'null'},{Origin:'https://other.invalid'},
    {Host:'other.invalid',Origin:'http://other.invalid'},{Host:'other.invalid'},
    {'Sec-Fetch-Site':'cross-site'},{Origin:origin+'/'}]){
    absent(await f.request({headers:{...opt,...originHeaders,...forward}}),403);
  }
  assert.equal(f.writes.length,5);
  for(const body of [{ip},{ip,includeCurrentMode:false}])absent(await f.request({headers:opt,body}),200);
  absent(await f.request({headers:opt,body:{ip,includeCurrentMode:'true'}}),400);
  absent(await f.request({headers:opt,body:{ip:'10.0.0.2',includeCurrentMode:true}}),502);
  assert.equal(f.writes.length,5);
  const both={...opt,'X-Lumatess-Log':'reply',...forward};
  const [status,body]=await f.request({headers:both});assert.equal(status,200);
  checkMode(body,'Lamp (off)',lamp);assert.equal(body.networkLog,undefined);
  for(const path of ['/api/logs/startup','/hosted-logs.js'])absent(await f.request({path,method:'GET',headers:both}),403);
  absent(await f.request({path:'/api/interfaces',headers:both}),405);
  assert.equal(f.writes.length,6);
});

test('a complete known fixed frame is the only source; junk and status never escape as bytes',async t=>{
  const f=await fixture(t), short='700500ffffffffff0d0a', credential=Buffer.from('secret-pass').toString('hex');
  const rows=[[short,true],[lamp,true],[music,true],['600102050d0a',false],['00000d0a',false],
    [short.slice(0,-2),false],[short.replace('0500','0501'),false],[music.replace('0540','0577'),false],
    [music.replace('ffff0d0a','ff000d0a'),false],[music+credential,false],['7007'+credential+'000d0a',false]];
  for(const [i,[hex,valid]] of rows.entries()){
    const address=`10.0.1.${i+1}`;await f.peer(address,hex);
    const [status,body]=await f.request({headers:opt,body:{ip:address,includeCurrentMode:true}});
    assert.equal(status,200);assert.equal(body.ok,true);assert.equal(body.networkLog,undefined);
    checkMode(body,hex===lamp?'Lamp (off)':hex===music?'Music':null,valid?hex:undefined);
    if(!valid){
      assert.ok(!JSON.stringify(body).includes(credential));
    }
  }
  assert.equal(f.probes.length,rows.length);assert.equal(f.writes.length,rows.length);
});

test('overlapping HTTP clients receive only their own TCP reply and consent',async t=>{
  const f=await fixture(t), other='10.0.0.2';let entered,release;
  await f.peer(ip,music,()=>new Promise(resolve=>{release=resolve;entered();}));await f.peer(other,lamp);
  for(const [firstOn,secondOn] of [[true,true],[true,false],[false,true]]){
    const started=new Promise(resolve=>{entered=resolve;});
    const first=f.request({headers:firstOn?opt:{}});await started;
    let second;try{second=await f.request({headers:secondOn?opt:{},body:{ip:other,includeCurrentMode:true}});}finally{release();}
    for(const [[status,body],address,expected] of [[await first,ip,firstOn?music:undefined],[second,other,secondOn?lamp:undefined]]){
      assert.equal(status,200);assert.equal(body.device.ipAddress,address);
      checkMode(body,address===ip?'Music':'Lamp (off)',expected);assert.equal(body.networkLog,undefined);
    }
  }
  assert.equal(f.writes.length,6);
});

test('Web transport headers are request-owned metadata, not general reply capture',async t=>{
  const f=await fixture(t), other='10.0.0.2', trace={'X-Lumatess-Transport':'1'};
  let enter,release;const started=new Promise(r=>{enter=r;});
  await f.peer(ip,music,()=>new Promise(r=>{release=r;enter();}));await f.peer(other,lamp);
  const first=f.request({headers:trace});await started;
  try{
    const [,plain,headers]=await f.request({body:{ip:other,includeCurrentMode:true}});
    assert.equal(headers['x-lumatess-transport'],undefined);assert.equal(plain.probeReplyHex,undefined);
  }finally{release();}
  const [,body,headers]=await first;assert.equal(body.probeReplyHex,undefined);assert.equal(body.networkLog,undefined);
  const rows=JSON.parse(headers['x-lumatess-transport']).events;assert.ok(rows.length>=2);
  assert.ok(rows.every(r=>r.length===7 && r[4]===ip && r[2]==='current mode' && r[3]==='TCP'));
  assert.ok(!headers['x-lumatess-transport'].includes(music));
  for(const denied of [{Origin:undefined},{Origin:'https://other.invalid'},{'Sec-Fetch-Site':'cross-site'}]){
    const [,,h]=await f.request({headers:{...trace,...denied},body:{ip:other,includeCurrentMode:true}});assert.equal(h['x-lumatess-transport'],undefined);
  }
});

test('clients probing the same IP cannot overwrite an in-flight reply',async t=>{
  const f=await fixture(t);let release,entered;
  const started=new Promise(resolve=>{entered=resolve;});
  await f.peer(ip,music,()=>new Promise(resolve=>{release=resolve;entered();}));
  const first=f.request({headers:opt});await started;
  try{
    await f.peer(ip,lamp);
    checkMode((await f.request({headers:opt}))[1],'Lamp (off)',lamp);
  }finally{release();}
  checkMode((await first)[1],'Music',music);
  assert.deepEqual(f.writes,[[ip,'70050d0a'],[ip,'70050d0a']]);
});

test('authenticated desktop cannot gain a Web reply through either log header',async t=>{
  const f=await fixture(t,{desktopModes:true,authorizeClient:req=>req.headers['x-test-native']==='yes'});await f.peer(ip,lamp);
  const local=`127.0.0.1:${f.port}`, headers={...opt,'X-Lumatess-Log':'reply',Host:local,Origin:'http://'+local};
  absent(await f.request({headers}),403);assert.deepEqual(f.writes,[]);
  assert.equal(absent(await f.request({headers:{...headers,'X-Test-Native':'yes'}}),200).device.currentMode,'Lamp (off)');
});

test('scan must not attribute storage when observed neighbor conflicts with discovery', async()=>{
  const {createDeviceOperations}=await import('../app/src/rc-device.js');
  const address='10.33.1.2',macAddress='02:10:20:30:40:44';
  const observed={name:'Fixture',ipAddress:address,macAddress,source:'device-info',firmwareVersionLabel:'2.10',
    firmwareSource:'device-status',firmwareVersionHigh:2,firmwareVersionLow:10,storageUsedTenthsMiB:85};
  for (const peer of [macAddress,'02:10:20:30:40:66']) {
    const ops=createDeviceOperations({listIPv4Interfaces:()=>[{interface:'test0',address:'10.33.1.7'}],
      scanForTittles:async()=>({devices:[{...observed}]})},async()=>new Map([['test0','Ethernet']]),async()=>peer);
    const {devices:[d]}=await ops('/api/scan',{localIp:'10.33.1.7',timeoutMs:2000});
    assert.equal(d.storageUsedTenthsMiB,peer===macAddress?85:undefined);
    assert.equal(d.macAddress,macAddress);
  }
});
