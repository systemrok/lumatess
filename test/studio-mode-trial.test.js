import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {createStudioServer} from '../app/src/server.js';

// Exercise the actual HTTP listener without listening on a port or sending packets.
function request(server, path, body, headers={}) {
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);
  Object.assign(req,{method:body===undefined?'GET':'POST',url:'/api/studio/modes'+path,
    rawHeaders:['Host','localhost:5177'],headers:{host:'localhost:5177',origin:'http://localhost:5177','content-type':'application/json',...headers},
    socket:{remoteAddress:'127.0.0.1',localPort:5177}});
  return new Promise(resolve=>{
    const res={statusCode:200,setHeader(){},writeHead(n){this.statusCode=n;},end(raw){resolve([this.statusCode,JSON.parse(raw)]);}};
    server.emit('request',req,res);
  });
}
test('disabled capability is an empty list, not an implicit device probe',async()=>{
  const server=createStudioServer({modeOptions:{env:{}}});
  assert.deepEqual(await request(server,''),[200,{presets:[]}]);
});
const ip='192.168.9.21';
const env={LUMATESS_ENABLE_MODE_TRIAL:'1',LUMATESS_MODE_ASSET_DIR:process.cwd()};
const local={year:2028,month:2,day:29,hour:23,minute:58,second:59};
const digital={ip,preset:'digital',brightness:44,local},glow={ip,preset:'glow',brightness:44,sensitivity:53};
const status=Buffer.alloc(27); status.set([0x60,2,5]);status.write('SimCube',6);status.set([13,10],25);
function fixture(opts={}) {
  const calls=[];
  const server=createStudioServer({modeOptions:{env,verifyAsset:async()=>true,
    exchange:async(host,port,p,ms)=>{assert.equal(host,ip);assert.equal(port,9999);assert.equal(ms,p[0]===0x34?5000:2500);calls.push(p.toString('hex'));
      return p[0]===0x60?status:Buffer.from([0,0,p[0],0,13,10]);},...opts}});
  return {calls,get:()=>request(server,''),start:(body,headers)=>request(server,'/start',body,headers)};
}
function targetFixture({config=env,asset=true,statusReply=status,modeReply=op=>Buffer.from([0,0,op,0,13,10])}={}) {
  const events=[];
  const f=fixture({env:config,verifyAsset:async(dir,row)=>{assert.equal(dir,env.LUMATESS_MODE_ASSET_DIR);events.push(['asset',row.id]);return asset;},
    neighbor:async host=>{events.push(['unexpected neighbor',host]);},
    exchange:async(host,port,p)=>{assert.equal(port,9999);events.push(['send',host,p[0]]);return p[0]===0x60?statusReply:modeReply(p[0]);}});
  return {...f,events};
}
test('Clock and Music send only to the exact request address, including previously unlisted cubes',async()=>{
  for(const config of [env,{...env,LUMATESS_MODE_TRIAL_IP:ip,LUMATESS_MODE_TRIAL_MAC:'02:00:00:00:00:21',
      LUMATESS_CLOCK_EXTRA_IP:'172.31.1.42',LUMATESS_CLOCK_EXTRA_MAC:'02:00:00:00:00:42'}]){
    const f=targetFixture({config});
    for(const host of [ip,'172.31.1.42','10.2.3.4'])for(const body of [digital,glow]){
      assert.deepEqual(await f.start({...body,ip:host}),[200,{ok:true,preset:body.preset,modeAckVerified:true}]);
      assert.deepEqual(f.events.splice(0),[['asset',body===digital?3789:5684],['send',host,0x60],['send',host,body===digital?0x34:0x41]]);
    }
  }
});
test('neither mode consults an asset or socket for an absent, nonprivate or nonliteral address',async()=>{
  const f=targetFixture({config:{...env,LUMATESS_MODE_TRIAL_IP:ip,LUMATESS_MODE_TRIAL_MAC:'02:00:00:00:00:21'}});
  for(const addr of [undefined,null,'','8.8.8.8','127.0.0.1','169.254.1.1','172.15.1.2','172.32.0.1','192.169.1.1','::1',
      '::ffff:192.168.9.21','cube.local','192.168.009.21','192.168.9.256',' 192.168.9.21','192.168.9.21:9999',123,[ip]]){
    for(const body of [digital,glow]){
      const [code,result]=await f.start({...body,ip:addr});assert.ok([400,403].includes(code));assert.equal(result.modeAckVerified,false);
      assert.deepEqual(f.events,[]);
    }
  }
});
test('failed private asset or fresh status never sends a mode; cache miss or ambiguous ACK never retries',async()=>{
  for(const body of [digital,glow]){
    const op=body===digital?0x34:0x41,host='10.9.0.99';
    for(const [opts,expected,packets] of [
      [{asset:false},'asset_unverified',[]],
      ...[Buffer.alloc(0),Buffer.from('60020a0d0a','hex'),Buffer.from([0x60,3,...status.subarray(2)])].map(statusReply=>[{statusReply},'status_unverified',[0x60]]),
      [{modeReply:()=>Buffer.from('00002001010d0a','hex')},'data_required',[0x60,op]],
      [{modeReply:()=>Buffer.alloc(0)},'mode_ack_unverified',[0x60,op]]
    ]){
      const f=targetFixture(opts);const [,result]=await f.start({...body,ip:host});
      assert.equal(result.code,expected);assert.equal(result.modeAckVerified,false);
      assert.deepEqual(f.events.filter(([kind])=>kind==='send'),packets.map(op=>['send',host,op]));
    }
  }
});
const slugs='lifting motion sand-min sand analog digital rotation glow illusion block ripple soundtrack sparks color-spectrum spectrum column heartbeat seesaw box'.split(' ');
const allPresets=[...slugs,'sound-terrain','shockwave'];
test('every legacy retail start still verifies the recovered ID, version, byte length and SHA-256',async()=>{
  const pins=[];
  const f=fixture({verifyAsset:async(_dir,{id,version,size,sha})=>{pins.push([id,version,size,sha]);return false;}});
  for(const [i,preset] of slugs.entries()){
    const [,r]=await f.start({...(i<7?digital:glow),preset});assert.equal(r.code,'asset_unverified');
  }
  const {createHash}=await import('node:crypto');
  assert.equal(createHash('sha256').update(JSON.stringify(slugs.map((s,i)=>[s,...pins[i]]))).digest('hex'),
    '8b0fb4c0208c592ce475e13f59418bcf88c07fd4b71fdbb54c28094d39a7f971');
  assert.deepEqual(f.calls,[]);
});
test('enablement gates browsing, not individual file availability; GET never reads assets or contacts a peer',async()=>{
  for(const [config,enabled] of [[env,true],[{...env,LUMATESS_ENABLE_MODE_TRIAL:'0'},false],
      [{...env,LUMATESS_MODE_ASSET_DIR:'relative'},false]]){
    const f=fixture({env:config,verifyAsset:()=>assert.fail('unexpected file check')});
    assert.deepEqual(await f.get(),[200,enabled?{policy:'legacy-trial',presets:allPresets}:{presets:[]}]);assert.deepEqual(f.calls,[]);
  }
});
test('start sends fresh status then exactly one retail command, no upload',async()=>{
  for(const [body,wire] of [[digital,'34173a3b00000ecd2c041c021d00000000000d0a'],[glow,'41000016342c350600000000000d0a']]){
    const f=fixture();assert.deepEqual(await f.start(body),[200,{ok:true,preset:body.preset,modeAckVerified:true}]);
    assert.deepEqual(f.calls,['6001000d0a',wire]);
  }
});
test('late Clock selection ACK succeeds without retry; the same delay still times Music out',async()=>{
  await Promise.all([digital,glow].map(async body=>{
    const ops=[];
    const f=fixture({exchange:async(_host,_port,p)=>{
      ops.push(p[0]);if(p[0]===0x60)return status;
      await new Promise(resolve=>setTimeout(resolve,2900));
      return Buffer.from([0,0,p[0],0,13,10]);
    }});
    const [code,result]=await f.start(body);
    assert.equal(code,body===digital?200:504);assert.equal(result.modeAckVerified,body===digital);
    assert.deepEqual(ops,[0x60,body===digital?0x34:0x41]);
  }));
});
test('all recovered presets send their own pinned selection and never upload',async()=>{
  for(const [preset,wire] of [
    ['lifting','34173a3b0000150e2c061c021d00000000000d0a'],
    ['motion','34173a3b000013002c041c021d00000000000d0a'],
    ['sand-min','34173a3b00000ecf2c041c021d00000000000d0a'],
    ['sand','34173a3b00000ece2c041c021d00000000000d0a'],
    ['analog','34173a3b00000ecc2c051c021d00000000000d0a'],
    ['digital','34173a3b00000ecd2c041c021d00000000000d0a'],
    ['rotation','34173a3b000006132c081c021d00000000000d0a'],
    ['glow','410000163420320600000000000d0a'],
    ['illusion','41000015e620320600000000000d0a'],
    ['block','41000015af20320700000000000d0a'],
    ['ripple','410000154f20320600000000000d0a'],
    ['soundtrack','4100000de220320400000000000d0a'],
    ['sparks','41000008cb203f0500000000000d0a'],
    ['color-spectrum','410000065320320600000000000d0a'],
    ['spectrum','410000065620320900000000000d0a'],
    ['column','410000065420320700000000000d0a'],
    ['heartbeat','41000008c420320400000000000d0a'],
    ['seesaw','410000065520320500000000000d0a'],
    ['box','410000065720320500000000000d0a'],
  ]){
    const body=wire.startsWith('34')?{ip,preset,brightness:44,local}:{ip,preset,intensity:32};
    const f=fixture();assert.deepEqual(await f.start(body),[200,{ok:true,preset,modeAckVerified:true}],preset);
    assert.deepEqual(f.calls,['6001000d0a',wire],preset);
  }
  const f=fixture();await f.start({ip,preset:'sparks',intensity:32,sensitivity:0});
  assert.deepEqual(f.calls,['6001000d0a','41000008cb20000500000000000d0a']);
});
test('refuse untrusted input, missing asset and cross-origin start before device IO',async()=>{
  for(const [body,options,headers,expected] of [[{...glow,version:6},{},{},400],[{...digital,slot:3789},{},{},400],[{...glow,port:9998},{},{},400],
    [{...digital,local:{...local,extra:0}},{},{},400],[{...digital,local:{...local,day:30}},{},{},400],
    [{...glow,intensity:44},{},{},400],[{...glow,preset:'motion'},{},{},400],
    [{...digital,preset:'sparks'},{},{},400],[{...glow,preset:['glow']},{},{},400],[{...glow,preset:'constructor'},{},{},400],[{...glow,sensitivity:101},{},{},400],[{...glow,brightness:'44'},{},{},400],
    [glow,{env:{}},{},403],[glow,{verifyAsset:async()=>false},{},503],
    [glow,{},{origin:undefined},403],[glow,{},{origin:'https://outside.invalid'},403]]){
    const f=fixture(options);assert.equal((await f.start(body,headers))[0],expected);assert.deepEqual(f.calls,[]);
  }
});
test('DEX action-specific positive ACKs; data requests and ambiguous replies never authorize upload or retry',async()=>{
  for(const b of [digital,glow]){
    const op=b===digital?'34':'41';
    for(const [hex,expected] of [['00000d0a','ok'],['00002001010d0a','data_required'],[`0000${op}01010d0a`,'data_required'],
      ['0001010d0a','data_required'],['0000010d0a','data_required'],['ff00010d0a','mode_ack_unverified'],
      [`0000${op}00010d0a`,'mode_ack_unverified'],['00001001010d0a','mode_ack_unverified'],
      ['000010000d0a','mode_ack_unverified'],['000020000d0a','mode_ack_unverified'],
      [`0000${b===digital?'41':'34'}000d0a`,'mode_ack_unverified'],['01000d0a','mode_ack_unverified'],['00000d','mode_ack_unverified'],
      ['00000d0a00','mode_ack_unverified'],[`0000${op}010d0a`,'mode_ack_unverified'],['','mode_ack_unverified']]){
      let sends=0;
      const f=fixture({exchange:async(_h,_port,p)=>{sends++;return p[0]===0x60?status:Buffer.from(hex,'hex');}});
      const [code,result]=await f.start(b);assert.equal(result.modeAckVerified,expected==='ok',hex);
      assert.equal(code,expected==='ok'?200:expected==='data_required'?409:502,hex);
      if(expected!=='ok')assert.equal(result.code,expected);
      assert.equal(sends,2);assert.ok(!Object.hasOwn(result,'lightAckVerified'));
    }
  }
});
test('Digital and Motion can change the display without a verified ACK; never infer success or retry',async()=>{
  for(const preset of ['digital','motion'])for(const timeout of [false,true]){
    let sends=0;const f=fixture({trialMs:100,exchange:async(_h,_port,p)=>{
      sends++;return p[0]===0x60?status:timeout?new Promise(()=>{}):Buffer.alloc(0);
    }});
    const [code,result]=await f.start({...digital,preset});assert.equal(code,timeout?504:502);
    assert.equal(result.ok,false);assert.equal(result.modeAckVerified,false);
    assert.equal(result.code,'mode_ack_unverified');assert.match(result.error,/can start without an acknowledgement/i);
    assert.match(result.error,/check the (Tittle|display)/i);assert.equal(sends,2);
  }
});
test('mode receiver finishes a fragmented short ACK without waiting for remote close',async()=>{
  const {tcpExchange}=await import('../app/src/studio-device-play.js');
  const {EventEmitter}=await import('node:events');let writes=0,closed=0;
  const s=new EventEmitter();s.destroy=()=>{closed++;};
  s.write=()=>{writes++;s.emit('data',Buffer.from([0,0]));s.emit('data',Buffer.from([13,10]));};
  const reply=await tcpExchange(ip,9999,Buffer.from([0x41]),100,()=>{queueMicrotask(()=>s.emit('connect'));return s;});
  assert.equal(reply.toString('hex'),'00000d0a');assert.equal(writes,1);assert.equal(closed,1);
});
test('whole-trial deadline stops late status completion from sending a mode after timeout',async()=>{
  const pending=Promise.withResolvers(),atStatus=Promise.withResolvers(),ops=[];
  const f=fixture({trialMs:100,exchange:async(host,port,p)=>{ops.push([host,port,p[0]]);atStatus.resolve();return pending.promise;}});
  const starting=f.start(glow);
  await Promise.race([atStatus.promise,starting.then(()=>{throw Error('Trial finished before status request');})]);
  assert.equal((await f.start(digital))[1].code,'trial_busy');
  const [code,result]=await starting;assert.equal(code,504);assert.equal(result.code,'trial_timeout');assert.equal(result.modeAckVerified,false);
  pending.resolve(status);await new Promise(r=>setImmediate(r));assert.deepEqual(ops,[[ip,9999,0x60]]);
});
test('missing and same-length wrong retail files remain browsable but cannot start',async t=>{
  const fs=await import('node:fs/promises'),{join}=await import('node:path'),{tmpdir}=await import('node:os');
  const dir=await fs.mkdtemp(join(tmpdir(),'mode-bad-assets-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const f=fixture({env:{...env,LUMATESS_MODE_ASSET_DIR:dir},verifyAsset:undefined});
  for(const exists of [false,true]){
    if(exists)for(const [id,size] of [[5390,10164],[4864,2668],[3791,16080],[3790,16084],[3788,66300],[3789,66540],[1555,17156],[5684,2308],[5606,4364],[5551,7612],[5455,2300],[3554,1848],[2251,3752],[1619,2384],[1622,1932],[1620,1752],[2244,9616],[1621,3400],[1623,1288]]){
      const folder=join(dir,'records',String(id));await fs.mkdir(folder,{recursive:true});await fs.writeFile(join(folder,'binaryByte.stored'),Buffer.alloc(size));
    }
    assert.deepEqual(await f.get(),[200,{policy:'legacy-trial',presets:allPresets}]);
    for(const preset of slugs){
      const body=slugs.indexOf(preset)<7?digital:glow;assert.equal((await f.start({...body,preset}))[1].code,'asset_unverified',preset);
    }
  }
  assert.deepEqual(f.calls,[]);
});
