import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import http from 'node:http';
import {createStudioServer} from '../app/src/server.js';


const ip='192.168.1.67', expectedMac='02:11:22:33:44:55', name='Studio 2';
const request={ip,expectedMac,name};
const status='6001000d0a', info='70030d0a', rename='700253747564696f2032000d0a';
const ack=Buffer.from('00000d0a','hex');
function deviceStatus(label,version=10){
  const frame=Buffer.from('600200000105'+'00'.repeat(21)+'0d0a','hex');
  frame[2]=version;frame.write(label,6);return frame;
}
function identity(label,mac='021122334455',address='c0a80143'){
  return Buffer.concat([Buffer.from('7003','hex'),Buffer.from(label),Buffer.from(`00${mac}${address}0d0a`,'hex')]);
}
// Bind only loopback, including the simulated Tittle. Record complete request frames.
async function fixture(t,{modify=(_,b)=>b,options={},otherIp}={}){
  const history=[];let label='Office',opens=0;
  const peer=net.createServer(socket=>{
    socket.on('error',()=>{});let pending=Buffer.alloc(0);
    socket.on('data',async part=>{
      pending=Buffer.concat([pending,part]);const end=pending.indexOf('\r\n');if(end<0)return;
      const frame=pending.subarray(0,end+2);pending=pending.subarray(end+2);
      const hex=frame.toString('hex');history.push(hex);
      if(hex.startsWith('7002'))label=frame.subarray(2,-3).toString();
      const data=await modify(history.length,hex===status?deviceStatus(label):hex===info?identity(label):ack,socket);
      if(data==='silent')return;
      if(!data)return socket.end();
      if(data.length<4 || (hex===status && data.length<29) || (hex===info && data.length<15))return socket.end(data);
      socket.write(data.subarray(0,2));setImmediate(()=>{if(!socket.destroyed)socket.write(data.subarray(2));});
    });
  });
  peer.listen(0,'127.0.0.1');await once(peer,'listening');t.after(()=>peer.close());
  const server=createStudioServer({...options,renameConnect:target=>{
    opens++;assert.ok(target.host===ip || (otherIp && target.host===otherIp));assert.equal(target.port,9999);
    return net.createConnection(peer.address().port,'127.0.0.1');
  }});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const origin=`http://127.0.0.1:${server.address().port}`;
  function post(body=request,headers={},path='/api/rename',method='POST',signal){
    return new Promise((resolve,reject)=>{
      const req=http.request(origin+path,{method,signal,headers:{Origin:origin,'Content-Type':'application/json',...headers}},async res=>{
        try{const chunks=[];for await(const chunk of res)chunks.push(chunk);
          const trace=res.headers['x-lumatess-transport'];
          resolve({code:res.statusCode,...JSON.parse(Buffer.concat(chunks)),...(trace?{trace:JSON.parse(trace)}:{})});}catch(e){reject(e);}
      });req.on('error',reject);req.end(method==='GET'?undefined:JSON.stringify(body));
    });
  }
  return {history,post,opens:()=>opens};
}

const receiveHeaders={'X-Lumatess-Receive-Bytes':'1'};
function checkReceived(result,expected,context){
  assert.equal(Object.hasOwn(result,'receivedReplies'),false,context);
}
test('rename diagnostics include only verified inbound reads and the actual ACK once',async t=>{
  const f=await fixture(t), result=await f.post(request,receiveHeaders);
  assert.equal(result.verified,true);
  checkReceived(result,[deviceStatus('Office'),identity('Office'),ack,deviceStatus(name),identity(name)]);
  assert.deepEqual(f.history,[status,info,rename,status,info]);
  assert.equal((await f.post()).receivedReplies,undefined);
  const same=await f.post(request,receiveHeaders);
  assert.equal(same.renameAck,'not-needed');
  checkReceived(same,[deviceStatus(name),identity(name)]);
  assert.equal(f.history.filter(x=>x===rename).length,1);
});
test('rename transport metadata complements opt-in hex; no names, outbound bytes or duplicate writes',async t=>{
  const f=await fixture(t), details={'X-Lumatess-Transport':'1'};
  const same=await f.post({...request,name:'Office'},details);
  assert.equal(same.receivedReplies,undefined);assert.ok(same.trace?.events.length);
  const result=await f.post(request,{...details,...receiveHeaders});
  assert.equal(result.verified,true);assert.equal(result.trace.omitted,0);
  checkReceived(result,[deviceStatus('Office'),identity('Office'),ack,deviceStatus(name),identity(name)]);
  const sends=[],reads=[];
  for(const [time,dir,step,protocol,peer,port,n] of result.trace.events){
    assert.ok(Number.isSafeInteger(time));assert.deepEqual([protocol,peer,port],['TCP',ip,9999]);
    if(dir==='send'){sends.push([step,n]);reads.push(0);}
    else {assert.equal(dir,'receive');assert.equal(step,sends.at(-1)[0]);reads[reads.length-1]+=n;}
  }
  const pre=[['status',5],['device info',4]];
  assert.deepEqual(sends,[...pre,['command',rename.length/2],...pre]);
  assert.deepEqual(reads,[29,identity('Office').length,4,29,identity(name).length]);
  assert.deepEqual(f.history,[status,info,status,info,rename,status,info]);
});

test('a silent rename preflight records one timeout, not a command or a reply',async t=>{
  const f=await fixture(t,{modify:()=>'silent'});
  const result=await f.post(request,{...receiveHeaders,'X-Lumatess-Transport':'1'});
  assert.equal(result.code,502);checkReceived(result,[]);
  assert.deepEqual(f.history,[status]);
  assert.deepEqual(result.trace.events.map(e=>e.slice(1)),[
    ['send','status','TCP',ip,9999,5],['timeout','status','TCP',ip,9999,null]
  ]);
});

test('rename diagnostics withhold unverified peers and retain a partial ACK on error',async t=>{
  const wrong=await fixture(t,{modify:(n,b)=>n===2?identity('Office','021122334456'):b});
  const denied=await wrong.post(request,receiveHeaders);
  assert.equal(denied.code,409);checkReceived(denied,[]);assert.deepEqual(wrong.history,[status,info]);
  const partial=Buffer.from([0,1,13]);
  const f=await fixture(t,{modify:(n,b)=>n===3?partial:b});const error=await f.post(request,receiveHeaders);
  assert.equal(error.code,502);assert.match(error.error,/unconfirmed/);
  checkReceived(error,[deviceStatus('Office'),identity('Office'),partial]);
  assert.deepEqual(f.history,[status,info,rename]);
});

test('rename writes once after live identity, then verifies fresh status and identity',async t=>{
  const times=[];const f=await fixture(t,{modify:(n,b)=>{times[n]=performance.now();return b;}});const result=await f.post();
  assert.ok(times[3]-times[2]>=1999,'no 2-second quiet period');assert.equal(result.renameAck,'received');
  assert.equal(result.code,200);assert.equal(result.verified,true);assert.equal(result.ok,true);
  assert.deepEqual(result.device,{ipAddress:ip,macAddress:expectedMac,name,firmwareVersionLabel:'2.10'});
  assert.deepEqual(f.history,[status,info,rename,status,info]);assert.equal(f.opens(),2);
});

test('silence and clean EOF still require an exact independent readback, never a repeat write',async t=>{
  await Promise.all(['silent','eof','wrong','partial'].map(async kind=>{
    const f=await fixture(t,{modify:(n,b)=>{
      if(n===3)return kind==='eof'?null:kind==='partial'?ack.subarray(0,2):'silent';
      if(n===5 && kind==='wrong')return identity(name,'021122334456');
      return b;
    }});
    const result=await f.post(request,{...receiveHeaders,'X-Lumatess-Transport':'1'});
    const pre=[deviceStatus('Office'),identity('Office')];
    const post=kind==='partial'?[ack.subarray(0,2)]:kind==='wrong'?[]:[deviceStatus(name),identity(name)];
    checkReceived(result,[...pre,...post],kind);
    assert.equal(result.trace.events.filter(e=>e[1]==='timeout' && e[2]==='command').length,
      kind==='silent'||kind==='wrong'?1:0,kind);
    if(kind==='wrong'||kind==='partial')assert.equal(result.code,502,kind);
    else {assert.equal(result.verified,true,kind);assert.equal(result.renameAck,'missing');}
    assert.deepEqual(f.history,kind==='partial'?[status,info,rename]:[status,info,rename,status,info]);
    assert.equal(f.history.filter(p=>p===rename).length,1);
  }));
});

// Stop at the first discovery call, before OS adapter lookup or any broadcast.
function offlineDiscovery(){
  let calls=0;
  return {listIPv4Interfaces(){calls++;throw Error('Offline discovery');},calls:()=>calls};
}

test('discovery waits for the last rename through readback even if a different peer fails',async t=>{
  const deviceProtocol=offlineDiscovery(),otherIp='192.168.1.68';
  const checking=Promise.withResolvers(),resume=Promise.withResolvers();
  const reading=Promise.withResolvers(),finish=Promise.withResolvers();
  const f=await fixture(t,{otherIp,options:{deviceProtocol},modify:async(n,b)=>{
    if(n===2){checking.resolve();await resume.promise;}
    if(n===3)return null; // Second peer closes on its first status query.
    if(n===6){reading.resolve();await finish.promise;}
    return b;
  }});
  const first=f.post();
  try{
    await Promise.race([checking.promise,first]);
    const second=await f.post({...request,ip:otherIp,expectedMac:'02:11:22:33:44:56'});
    assert.equal(second.code,502);assert.deepEqual(f.history,[status,info,status]);
    assert.equal((await f.post({},{},'/api/scan')).code,409);
    resume.resolve();
    await Promise.race([reading.promise,first]);
    assert.equal((await f.post({},{},'/api/scan')).code,409);
    assert.equal(deviceProtocol.calls(),0);
  }finally{resume.resolve();finish.resolve();await first;}
  assert.equal((await first).verified,true);
  assert.deepEqual(f.history,[status,info,status,rename,status,info]);
  assert.equal((await f.post({},{},'/api/scan')).code,502);
  assert.equal(deviceProtocol.calls(),1);
});

test('rename blocks setup transports but not polling, cancel or reads, and abort releases both gates',async t=>{
  const deviceProtocol=offlineDiscovery(),controller=new AbortController();
  const quiet=Promise.withResolvers(),closed=Promise.withResolvers();
  const ready=async()=>({ready:true});
  let starts=0;
  const options={deviceProtocol,desktopModes:true,desktopPlatform:'win32',authorizeClient:()=>true,
    setupOptions:{runAP:async()=>{starts++;return {ip:null};},checkAP:ready,smartNetworks:async()=>[],
      preflightAP:ready,prepareAP:ready,prepareSmartReceiver:ready}};
  const f=await fixture(t,{options,modify:(n,b,socket)=>{
    if(n===2){socket.once('close',closed.resolve);setTimeout(quiet.resolve,100);}
    return b;
  }});
  const setup=(action,body,method)=>f.post(body,{},`/api/setup/${action}`,method);
  // A native operation is mandatory. Check the gate without creating a
  // setup visit or sending any credentials. This ID cannot name a live job.
  const id='00000000-0000-0000-0000-000000000000';
  const start={};
  assert.equal((await setup('start',start)).code,400);
  const action=f.post(request,{},'/api/rename','POST',controller.signal);
  try{
    await Promise.race([quiet.promise,action]);
    assert.equal((await setup(`status?id=${id}`,{},'GET')).code,404);
    assert.equal((await setup('cancel',{id})).code,404);
    assert.equal((await setup('ap-check',{},'GET')).ready,true);
    assert.deepEqual((await setup('smart-networks',{},'GET')).networks,[]);
    for(const [route,body] of [['start',start],['ap-preflight',{}],['ap-prepare',{}],['smart-prepare',{choice:'a'.repeat(64)}],
      ['ap-purple',{id,confirmed:true}],['claim-device',{id}]]){
      if(route==='claim-device')assert.equal((await setup(route,body)).code,403);
      const result=route==='claim-device' ? await f.post(body,{'X-Lumatess-Visit':id},'/api/setup/claim-device') : await setup(route,body);
      assert.equal(result.code,409,route);assert.match(result.error,/renam/i,route);
    }
    assert.equal(starts,0);
    assert.equal((await f.post({},{},'/api/scan')).code,409);
  }finally{controller.abort();await assert.rejects(action,{name:'AbortError'});}
  await closed.promise;assert.deepEqual(f.history,[status,info]);
  assert.equal((await f.post({},{},'/api/scan')).code,502);assert.equal(deviceProtocol.calls(),1);
  assert.equal((await setup('start',start)).code,400);assert.equal(starts,0);
});

test('cancelling during the quiet interval prevents the persistent write',async t=>{
  const controller=new AbortController();
  const closed=Promise.withResolvers();
  const f=await fixture(t,{modify:(n,b,socket)=>{
    if(n===2){socket.once('close',closed.resolve);setTimeout(()=>controller.abort(),100);}
    return b;
  }});
  await assert.rejects(f.post(request,{},'/api/rename','POST',controller.signal),{name:'AbortError'});
  await closed.promise;assert.deepEqual(f.history,[status,info]);
});

test('no socket for invalid fields, text or origin and no local PATCH fallback',async t=>{
  const f=await fixture(t);
  for(const invalid of ['', ' ', ' Café', 'Café','⭐','a\0b','x\n','x\r','A\x7fB',' room','room ','a'.repeat(21),null,55])
    assert.equal((await f.post({...request,name:invalid})).code,400,JSON.stringify(invalid));
  for(const extra of [{expectedMac:null},{expectedMac:'00:00:00:00:00:00'},{expectedMac:'ff:ff:ff:ff:ff:ff'},
      {ip:'example.org'},{ip:'127.0.0.1'},{ip:'8.8.8.8'},{ip:1},{port:9999},{verified:true}])
    assert.equal((await f.post({...request,...extra})).code,400);
  for(const headers of [{Origin:''},{Origin:'http://unrelated.invalid'},{'Sec-Fetch-Site':'cross-site'},{'X-Forwarded-For':ip}])
    assert.equal((await f.post(request,headers)).code,403);
  assert.equal((await f.post({ipAddress:ip,name},{},'/api/saved-tittles','PATCH')).code,405);
  assert.equal(f.opens(),0);
});

test('firmware 2.5: exact boundary, shortening and unchanged verification preserve version',async t=>{
  const f=await fixture(t,{modify:(_,b)=>{
    if(b[0]===0x60)b[2]=5;
    return b;
  }});
  const boundary='Lumatess Boundary 25';
  for(const [label,receipt] of [[boundary,'received'],['Short','received'],['Short','not-needed']]){
    const reply=await f.post({...request,name:label});
    assert.equal(reply.code,200);assert.equal(reply.verified,true);assert.equal(reply.renameAck,receipt);
    assert.deepEqual(reply.device,{ipAddress:ip,macAddress:expectedMac,name:label,firmwareVersionLabel:'2.5'});
  }
  assert.deepEqual(f.history,[status,info,'70024c756d617465737320426f756e64617279203235000d0a',status,info,
    status,info,'700253686f7274000d0a',status,info,status,info]);
  assert.equal(f.opens(),5);
});

test('firmware 2.5 cannot be confirmed by a 2.10 status after the write',async t=>{
  const f=await fixture(t,{modify:(n,b)=>n===1?deviceStatus('Office',5):b});
  const reply=await f.post();
  assert.equal(reply.code,502);assert.match(reply.error,/unconfirmed/);
  assert.deepEqual(f.history,[status,info,rename,status]);
});

test('unsupported firmware and ambiguous identity stop before the write',async t=>{
  for(const [at,reply] of [[1,deviceStatus('Office').fill(1,18,19)],[1,deviceStatus('Office',4)],[1,deviceStatus('Office',6)],
    [1,deviceStatus('Office',9)],[1,deviceStatus('Office',11)],[1,deviceStatus('Office',5).fill(3,1,2)],[1,deviceStatus('Office').subarray(0,24)],
    [2,identity('Office','021122334456')],[2,identity('Office',undefined,'c0a80144')],[2,identity('Wrong')],
    [2,Buffer.concat([identity('Office'),ack])],[2,Buffer.from('7004000d0a','hex')]]){
    const f=await fixture(t,{modify:(n,b)=>n===at?reply:b});const response=await f.post();
    assert.ok(response.code>=400);assert.match(response.error,/No rename sent/);assert.ok(!f.history.includes(rename));
  }
});

test('wrong ACK, lost connection, mismatched readback or changed MAC are never retried',async t=>{
  for(const [at,reply] of [[3,Buffer.from('00010d0a','hex')],[4,null],[4,deviceStatus(name,5)],
    [5,identity(name,'021122334456')],[5,identity('Old')]]){
    const f=await fixture(t,{modify:(n,b)=>n===at?reply:b});const response=await f.post();
    assert.equal(response.code,502);assert.match(response.error,/unconfirmed/);
    assert.equal(f.history.filter(x=>x===rename).length,1);
  }
});

test('an unchanged-name identity guards another immediate status, not a second write',async t=>{
  const at=[];const f=await fixture(t,{modify:(n,b)=>{at[n]=performance.now();return b;}});
  for(let i=0;i<2;i++)assert.equal((await f.post({...request,name:'Office'})).renameAck,'not-needed');
  assert.deepEqual(f.history,[status,info,status,info]);
  assert.ok(at[3]-at[2]>=250,`status followed identity in ${at[3]-at[2]} ms`);
});

test('already named: one fresh identity check only, no immediate duplicate request',async t=>{
  const f=await fixture(t);
  const r=await f.post({...request,name:'Office'});
  assert.equal(r.verified,true);assert.equal(r.renameAck,'not-needed');
  assert.deepEqual(f.history,[status,info]);assert.equal(f.opens(),1);
});

test('20-byte printable names round trip, shortened names have no padding, same name is read only',async t=>{
  const f=await fixture(t);
  for(const title of ['1234567890 *#?!-ABcd','A','A'])assert.equal((await f.post({...request,name:title})).device.name,title);
  assert.deepEqual(f.history.filter(x=>x.startsWith('7002')),['700231323334353637383930202a233f212d41426364000d0a','700241000d0a']);
});

test('a second save cannot overlap the first even after the MAC check', async t=>{
  const arrived=Promise.withResolvers(),release=Promise.withResolvers();
  const f=await fixture(t,{modify:async(n,b)=>{if(n===2){arrived.resolve();await release.promise;}return b;}});
  const first=f.post();await arrived.promise;
  try{
    assert.equal((await f.post()).code,409);assert.equal(f.opens(),1);
  }finally{release.resolve();}
  assert.equal((await first).verified,true);assert.equal(f.history.filter(x=>x===rename).length,1);
});

test('connection loss while identity is pending cancels before rename',async t=>{
  const waiting=Promise.withResolvers(),closed=Promise.withResolvers();
  const f=await fixture(t,{modify:async(n,b,socket)=>{
    if(n===2){socket.once('close',closed.resolve);waiting.resolve();await closed.promise;return null;}
    return b;
  }});
  const controller=new AbortController();
  const action=f.post(request,{},'/api/rename','POST',controller.signal);
  await waiting.promise;controller.abort();await assert.rejects(action,{name:'AbortError'});
  await closed.promise;assert.deepEqual(f.history,[status,info]);
});

test('desktop session and hosted playback gates protect persistent changes',async t=>{
  const denied=await fixture(t,{options:{desktopModes:true,authorizeClient:()=>false}});
  assert.equal((await denied.post()).code,403);assert.equal(denied.opens(),0);
  const f=await fixture(t),Host='192.168.1.20:5177',Origin=`http://${Host}`;
  const saved={...process.env};
  for(const key of ['LUMATESS_PUBLIC_ORIGIN','LUMATESS_ENABLE_ORIGIN_PLAYBACK'])t.after(()=>{
    if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];
  });
  process.env.LUMATESS_PUBLIC_ORIGIN=Origin;
  process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK='0';
  assert.equal((await f.post(request,{Origin,Host})).code,403);assert.equal(f.opens(),0);
  process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK='1';
  assert.equal((await f.post(request,{Origin,Host})).verified,true);
});
