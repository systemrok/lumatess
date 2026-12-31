import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import net from 'node:net';
import {createStudioServer} from '../app/src/server.js';
import {fixture,ip} from './fixtures/desktop-modes.mjs';

const root='/api/studio/weather/', cities=root+'cities', current=root+'current', start=root+'start';
const cityId=2643743, row=[cityId,'London','','GB',51.5085,-0.1257,'England'];
const observation={city_id:cityId,city_name:'London',weather_description:'overcast clouds',temp:97,humidity:82,updated_at:1796540042,weather_icon:258};
const params={ip,cityId,unit:'F',brightness:44};
const offline=options=>fixture({weatherOptions:{fetchImpl:()=>assert.fail('unexpected vendor request'),connect:()=>assert.fail('unexpected transport'),...options}});

test('whole location directory supports paging, accent folding, homonyms and exact ID lookup without device or vendor I/O',async()=>{
  const f=offline();
  const page=async(query)=>{const [s,v]=await f.request(cities+query);assert.equal(s,200);return v;};
  const first=await page('?q=&start=0');assert.equal(first.total,209579);assert.equal(first.rows.length,40);
  assert.deepEqual(Object.keys(first).sort(),['rows','total']);
  const second=await page('?start=40');assert.equal(second.rows.length,40);assert.ok(second.rows.every(r=>!first.rows.some(p=>p[0]===r[0])));
  const last=await page('?start=209560');assert.equal(last.rows.length,19);assert.deepEqual(last.rows.at(-1),[7302983,'芦屋','','JP',34.7339,135.3072,'Hyōgo']);
  assert.deepEqual(await page('?q=2643743'),{total:1,rows:[row]});
  assert.deepEqual(await page('?q=5809844'),{total:1,rows:[[5809844,'Seattle','WA','US',47.6062,-122.3321,'Washington']]});
  assert.ok((await page('?q=london')).rows.filter(r=>r[1].toLowerCase()==='london').length>1);
  assert.ok((await page('?q=sao%20paulo%20br')).rows.some(r=>r[1]==='São Paulo'));
  assert.deepEqual(await page('?q=nowhere-zzfixture'),{total:0,rows:[]});
  for(const query of ['?start=-1','?start=1.5','?q=a&q=b','?start=1&start=2','?url=http://outside.invalid','?q='+ 'a'.repeat(121)])assert.equal((await f.request(cities+query))[0],400,query);
  assert.deepEqual(f.wire,[]);
});

test('current lookup returns only validated vendor fields, without following redirects or touching the cube',async()=>{
  let data={...observation,weather_id:804,uid:'private'}, raw, code=200;const calls=[];
  const f=offline({fetchImpl:async(url,opts)=>{calls.push([url,opts]);return new Response(raw??JSON.stringify(data),{status:code});}});
  const get=()=>f.request(current+'?id='+cityId);
  assert.deepEqual(await get(),[200,observation]);assert.equal(calls.length,1);
  assert.equal(calls[0][0],'https://app.tittlelight.com/api/v1/current_weather_short?id=2643743');
  assert.equal(calls[0][1].redirect,'error');assert.ok(calls[0][1].signal instanceof AbortSignal);
  for(const [s,query] of [[400,''],[400,'?id=01'],[400,'?id=-2'],[400,'?id=2.5'],[400,'?id=2643743&id=1'],[400,'?id=2643743&url=http://localhost'],[404,'?id=1']])assert.equal((await f.request(current+query))[0],s,query);
  assert.equal(calls.length,1);
  for(const change of [{city_id:1},{city_id:String(cityId)},{city_name:''},{weather_description:null},{temp:-1},{temp:'97'},{humidity:101},{updated_at:0},{updated_at:'123'},{weather_icon:65536},{weather_icon:null}]){
    data={...observation,...change};assert.equal((await get())[0],502,JSON.stringify(change));
  }
  data=observation;for(code of [302,404,500])assert.equal((await get())[0],502);
  code=200;for(raw of ['{',JSON.stringify({...observation,padding:'a'.repeat(18*1024)})])assert.equal((await get())[0],502);
  assert.deepEqual(f.wire,[]);
});

const status=Buffer.alloc(27);status.set([0x60,2,7]);status.write('Fixture',6);status.set([13,10],25);
const weatherAck=Buffer.from('0000b0000d0a','hex');
function activation({get=async()=>new Response(JSON.stringify(observation)),reply=async p=>p[0]===0x60?status:weatherAck}={}){
  const targets=[],frames=[];let lookups=0;
  const f=offline({fetchImpl:async(...a)=>{lookups++;return get(...a);},replyMs:150,connect:opts=>{
    targets.push(opts);const sock=new EventEmitter();sock.destroy=()=>{};
    sock.write=(p,cb)=>{frames.push(p.toString('hex'));cb();Promise.resolve().then(()=>reply(p)).then(data=>{if(data)sock.emit('data',data);});};return sock;
  }});
  return {...f,targets,frames,count:()=>lookups,probe:async(address=ip)=>(await f.request('/api/probe',{ip:address}))[1].device.modeSelection};
}
test('an explicit verified start writes one stock Weather packet on the status socket and confirms only the matching ACK',async()=>{
  const f=activation(), selection=await f.probe();assert.ok(selection);
  for(const unit of ['F','C']){
    assert.deepEqual(await f.request(start,{...params,unit,selection}),[200,{ok:true,weatherAckVerified:true,cityId,unit,observation}]);
    assert.deepEqual(f.targets.splice(0),[{host:ip,port:9999,family:4}]);
    assert.deepEqual(f.frames.splice(0),['6001000d0a',`b00028571f010261522c0${unit==='F'?1:0}000000000d0a`]);
  }
  assert.equal(f.count(),2);
});

test('origin, method, strict fields and a matching private-IP probe token are required before any I/O',async()=>{
  const f=activation();assert.equal((await f.request(start,params))[1].code,'selection_required');
  const selection=await f.probe(),body={...params,selection};
  for(const [route,data,headers,s] of [[start,body,{origin:undefined},403],[start,body,{origin:'http://else.invalid'},403],
    [start,body,{'x-lumatess-session':''},403],[start,body,{'x-forwarded-for':'127.0.0.1'},403],[start,body,{'content-type':'text/plain'},415],
    [start,undefined,{},405],[start+'?unit=F',body,{},403],[cities,body,{},405],[current+'?id='+cityId,body,{},405]]){
    assert.equal((await f.request(route,data,headers))[0],s,route);
  }
  for(const bad of [{unit:'f'},{brightness:'44'},{brightness:256},{brightness:-1},{brightness:1.5},{cityId:'2643743'},{cityId:0},
    {port:9999},{temp:100},{url:'http://outside.invalid'},{weather_icon:1},{verified:true}])assert.equal((await f.request(start,{...body,...bad}))[0],400,JSON.stringify(bad));
  for(const bad of [{ip:'192.168.42.32'},{ip:'127.0.0.1'},{ip:'8.8.8.8'},{ip:'cube.local'},{selection:'forged'},{selection:undefined}])assert.equal((await f.request(start,{...body,...bad}))[1].code,'selection_required');
  assert.equal((await f.request(start,{...body,cityId:1}))[1].code,'unknown_city');
  assert.equal(f.count(),0);assert.deepEqual(f.targets,[]);
});

test('a changed selection during the vendor fetch cannot send; overlapping Weather or preset starts do not queue',async()=>{
  const fetching=Promise.withResolvers(), release=Promise.withResolvers();
  const f=activation({get:()=>{fetching.resolve();return release.promise;}}),selection=await f.probe();
  const body={...params,selection},pending=f.request(start,body);await fetching.promise;
  assert.equal((await f.request(start,body))[1].code,'trial_busy');
  assert.equal((await f.request('/api/studio/modes/start',{ip,preset:'glow',intensity:44,selection}))[1].code,'trial_busy');
  await f.probe('192.168.42.32');release.resolve(new Response(JSON.stringify(observation)));
  assert.equal((await pending)[1].code,'selection_changed');assert.equal((await f.request(start,body))[1].code,'selection_required');
  assert.deepEqual(f.targets,[]);assert.equal(f.count(),1);
});

test('changed or malformed observations and unverified statuses stop before the Weather write',async()=>{
  for(const data of [{...observation,city_id:cityId+1},{...observation,temp:null}]){
    const f=activation({get:()=>new Response(JSON.stringify(data))});
    const [s,v]=await f.request(start,{...params,selection:await f.probe()});assert.equal(s,502);assert.equal(v.code,'weather_unavailable');assert.deepEqual(f.targets,[]);
  }
  for(const bad of [Buffer.from('6002070d0a','hex'),Buffer.from(status).fill(5,2,3),Buffer.from(status).fill(3,1,2)]){
    const f=activation({reply:()=>bad});const body={...params,selection:await f.probe()};
    const [s,v]=await f.request(start,body);assert.equal(s,502);assert.equal(v.code,'status_unverified');
    assert.equal((await f.request(start,body))[1].code,'selection_required');assert.deepEqual(f.frames,['6001000d0a']);
  }
});

test('reselection during status or before a late ACK cannot authorize the old selection',async()=>{
  for(const afterWrite of [false,true]){
    const entering=Promise.withResolvers(),release=Promise.withResolvers();
    const f=activation({reply:p=>{if((p[0]===0xb0)===afterWrite){entering.resolve();return release.promise;}return status;}});
    const pending=f.request(start,{...params,selection:await f.probe()});await entering.promise;
    await f.probe(ip);release.resolve(afterWrite?weatherAck:status);
    const [s,v]=await pending;assert.equal(s,409);assert.equal(v.code,'selection_changed');assert.equal(v.weatherAckVerified,false);
    assert.equal(f.frames.length,afterWrite?2:1);assert.equal(f.targets.length,1);
  }
});

test('silent, incomplete, malformed, wrong-opcode, negative, and extended ACKs never confirm or retry',async()=>{
  for(const minor of [5,10])for(const hex of ['', '00000d','00010d0a','00000d0a00','00000d0a0d0a',
      '0000b0000d','000041000d0a','0000b0010d0a','0000b0000d0a00','0001b0000d0a',...(minor===5?[]:['00000d0a'])]){
    const fresh=Buffer.from(status);fresh[2]=minor;
    const f=activation({reply:p=>p[0]===0x60?fresh:Buffer.from(hex,'hex')});f.state.probeMinor=minor;
    const [s,v]=await f.request(start,{...params,unit:'C',selection:await f.probe()});assert.equal(s,502,hex);
    assert.equal(v.code,'weather_ack_unverified');assert.equal(v.ok,false);assert.equal(v.weatherAckVerified,false);
    assert.equal(f.targets.length,1);assert.equal(f.frames.length,2);assert.equal(f.count(),1);
  }
});

test('unverified Weather reports the requested unit, status firmware, local write and bounded reply evidence separately',async()=>{
  for(const [hex,evidence] of [
    ['', 'no reply bytes'], ['00000d0a','4 reply bytes: 00 00 0d 0a'],
    ['0000b0','3 reply bytes: 00 00 b0'], ['000041000d0a','6 reply bytes: 00 00 41 00 0d 0a'],
    ['0000b0000d0a'+'ff'.repeat(64),'70 reply bytes; first 6: 00 00 b0 00 0d 0a']]){
    const f=activation({reply:p=>p[0]===0x60?status:Buffer.from(hex,'hex')});
    const [s,v]=await f.request(start,{...params,selection:await f.probe()});
    assert.equal(s,502);assert.equal(v.code,'weather_ack_unverified');assert.equal(v.weatherAckVerified,false);
    assert.equal(v.error,`Weather °F request (firmware 2.7): locally written; ${evidence}. No retry.`);
    assert.equal(f.frames.length,2);assert.equal(f.targets.length,1);
  }
});

test('a disconnected Weather write never borrows the flushed status receipt or discards a torn reply',async()=>{
  for(const [flushed,part] of [[false,''],[true,'0000b0']]){
    const frames=[];const f=offline({fetchImpl:async()=>new Response(JSON.stringify(observation)),connect:()=>{
      const sock=new EventEmitter();sock.destroy=()=>{};
      sock.write=(p,cb)=>{
        frames.push(p[0]);
        if(p[0]===0x60){cb();queueMicrotask(()=>sock.emit('data',status));return;}
        cb(flushed?undefined:Error('write failed'));
        queueMicrotask(()=>{if(part)sock.emit('data',Buffer.from(part,'hex'));sock.emit('close');});
      };
      return sock;
    }});
    const selection=(await f.request('/api/probe',{ip}))[1].device.modeSelection;
    const [s,v]=await f.request(start,{...params,selection});
    assert.equal(s,502);assert.equal(v.weatherAckVerified,false);
    assert.ok(v.error.includes(flushed?'locally written; 3 reply bytes: 00 00 b0':'local write not confirmed; no reply bytes'),v.error);
    assert.deepEqual(frames,[0x60,0xb0]);
  }
});

for(const [minor,ack] of [[10,weatherAck],[5,weatherAck],[5,Buffer.from('00000d0a','hex')]])
test(`2.${minor} Weather on loopback: ${ack.length}-byte ACK for one Celsius request on the status socket`,async t=>{
  const fresh=Buffer.from(status);fresh[2]=minor;
  let sessions=0,lookups=0;const frames=[],targets=[];
  async function listen(server){server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));return server.address().port;}
  const port=await listen(net.createServer(socket=>{
    sessions++;let buf=Buffer.alloc(0);socket.on('data',part=>{
      buf=Buffer.concat([buf,part]);const n=buf[0]===0x60?5:17;if(buf.length<n)return;
      assert.equal(buf.length,n);frames.push(buf.toString('hex'));const out=buf[0]===0x60?fresh:ack;
      buf=Buffer.alloc(0);socket.write(out.subarray(0,3));setTimeout(()=>socket.write(out.subarray(3)),10);
    });
  }));
  const api=createStudioServer({deviceProtocol:{probeTittle:async ipAddress=>({ipAddress,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:minor})},
    modeOptions:{bundled:true,neighbor:async()=>null},weatherOptions:{
      fetchImpl:async()=>{lookups++;return new Response(JSON.stringify(observation));},
      connect:opts=>{targets.push(opts);return net.createConnection({host:'127.0.0.1',port});}}});
  const origin='http://127.0.0.1:'+await listen(api);
  const post=(path,body)=>fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await fetch(origin+cities+'?q=London&start=40')).status,200);
  assert.deepEqual(await (await fetch(origin+current+'?id='+cityId)).json(),observation);
  assert.equal(sessions,0);assert.equal(lookups,1);
  const probe=await (await post('/api/probe',{ip})).json(), selection=probe.device.modeSelection;
  const res=await post(start,{...params,unit:'C',selection});assert.equal(res.status,200);
  assert.deepEqual(await res.json(),{ok:true,weatherAckVerified:true,cityId,unit:'C',observation});
  assert.deepEqual(frames,['6001000d0a','b00028571f010261522c00000000000d0a']);
  assert.equal(sessions,1);assert.equal(lookups,2);assert.deepEqual(targets,[{host:ip,port:9999,family:4}]);
});
