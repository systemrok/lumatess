import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {modeTiles} from '../app/public/studio-control.js';
import {EventEmitter} from 'node:events';
import {fixture,ip} from './fixtures/desktop-modes.mjs';

const pack=new URL('../app/resources/mode-pack/',import.meta.url);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
// Invoke real HTTP handlers and session framing in memory. Only the peer is simulated.
const catalog='/api/studio/modes';
function peer({legacy=false,desktopModes=!legacy,minor=10,freshMinor=minor,reply='00004101010d0a',badAck=false}={}) {
  const frames=[],connections=[];
  const {request}=fixture({desktopModes,...(desktopModes?{}:{authorizeClient:undefined}),modeOptions:{bundled:!legacy,neighbor:async()=>null,env:{LUMATESS_ENABLE_MODE_TRIAL:'1',LUMATESS_ENABLE_CLOCK_CACHE_FILL:'1',LUMATESS_MODE_ASSET_DIR:process.cwd()},
    exchange:()=>assert.fail('Firmware-bound start must use one session'),connect:opts=>{
    connections.push(opts);
    const socket=new EventEmitter();socket.destroy=()=>{};
    socket.write=(p,flushed)=>{
      frames.push(Buffer.from(p));flushed();
      if(p[0]===0x60){
        const status=Buffer.alloc(27);status.set([0x60,2,freshMinor]);status.write('SimCube',6);status.set([13,10],25);
        socket.emit('data',status);
      }else if(p[0]===0x24)socket.emit('data',Buffer.from([p[3],badAck?255:p[4],0x24,0,13,10]));
      else socket.emit('data',Buffer.from(reply,'hex'));
    };
    return socket;
  }},deviceProtocol:{probeTittle:async ipAddress=>({ipAddress,source:'device-status',firmwareVersionHigh:2,firmwareVersionLow:minor})}});
  return {request,frames,connections,start:b=>request(catalog+'/start',b),probe:async()=>(await request('/api/probe',{ip}))[1].device.modeSelection};
}
// Optional operator fixture: match the retained private directory by paths and digests,
// not the current bundle. No copying, listening or device transport.
const privateRoot=process.env.LUMATESS_TEST_ORIGINAL_MODE_DIR;
test('enabled hosted legacy catalog matches the bundle with only the verified 19 external records',
  {skip:!privateRoot && 'Provide the original private records root'},async t=>{
    const {readdir}=await import('node:fs/promises'), {join}=await import('node:path');
    const files={};
    for(const id of (await readdir(join(privateRoot,'records'))).sort()){
      const path=`records/${id}/binaryByte.stored`;
      files[path]=digest(await readFile(join(privateRoot,path)));
    }
    assert.equal(Object.keys(files).length,19);
    assert.equal(digest(JSON.stringify(files)),'f78adfa288de038f40b34eea2e8a7e6b2f53bc46d115baea006b725ec17e3129');
    const env={LUMATESS_ENABLE_MODE_TRIAL:'1',LUMATESS_ENABLE_CLOCK_CACHE_FILL:'1',LUMATESS_MODE_ASSET_DIR:privateRoot};
    // Exercise the default server's environment-based policy choice, not a forced modeOptions branch.
    for(const [key,value] of Object.entries(env)){
      const previous=process.env[key];process.env[key]=value;
      t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
    }
    const {Socket}=await import('node:net');
    const connect=t.mock.method(Socket.prototype,'connect',()=>assert.fail('Catalog opened a socket'));
    const {request}=fixture({desktopModes:false,authorizeClient:undefined,modeOptions:undefined});
    const [http,legacy]=await request(catalog);assert.equal(http,200);
    assert.deepEqual(legacy.presets,(await peer().request(catalog))[1].presets);
    assert.ok(['sound-terrain','shockwave'].every(slug=>legacy.presets.includes(slug)));assert.equal(legacy.policy,'legacy-trial');assert.equal(connect.mock.callCount(),0);
  });

const authored=[
  {preset:'sound-terrain',title:'Sound Terrain',id:27957,version:34,size:3984,sha:'ab8fff712038321fb06cfecac074664f9ff4598e32fd534e4ebd570653382fe7',packet:'4100006d35ff382200000000000d0a'},
  {preset:'shockwave',title:'Shockwave',id:27959,version:6,size:3984,sha:'ef3372162a839ab8613bab0de5db8fc2db5aec6d9456f3864017fe9a83f72bce',packet:'4100006d37ff320600000000000d0a'},
];
for(const {preset,title,id,version,size,sha,packet} of authored){
  const body={ip,preset,intensity:255,sensitivity:preset==='shockwave'?50:56};
  test(`${title}: pinned record and New Music inventory`,async()=>{
    const {presets}=JSON.parse(await readFile(new URL('manifest.json',pack)));
    const row=presets.find(r=>r.slug===preset);
    assert.deepEqual(row,{slug:preset,mode:'music',collection:'new',firmware:'2.10',id,version,size,sha256:sha});
    assert.equal(presets.filter(r=>r.id===row.id).length,1);
    const bytes=await readFile(new URL(`records/${row.id}/binaryByte.stored`,pack));
    assert.equal(bytes.length,row.size);assert.equal(digest(bytes),sha);
    assert.deepEqual(modeTiles.music.filter(([, ,collection])=>collection==='new'),authored.map(({preset,title})=>[preset,title,'new']));
  });

  for(const desktopModes of [true,false])test(`${desktopModes?'Desktop':'Server'} bundles and transfers ${title} only on the selecting connection`,async()=>{
    const f=peer({desktopModes});
    const [http,list]=await f.request(catalog);
    const {presets}=JSON.parse(await readFile(new URL('manifest.json',pack)));
    assert.equal(http,200);assert.deepEqual(list,{policy:'bundled',presets:presets.map(r=>r.slug)});
    assert.equal((await f.start(body))[1].code,'selection_required');
    const selection=await f.probe();assert.ok(selection);
    for(const extra of [{id},{version},{bytes:'00'},{firmware:'2.10'}])
      assert.equal((await f.start({...body,selection,...extra}))[1].code,'invalid_request');
    assert.deepEqual(f.connections,[]);
    assert.deepEqual(await f.start({...body,selection}),[200,{ok:true,preset,modeAckVerified:false,uploadAckVerified:true,uploadPackets:8,uploadBytes:size}]);
    assert.deepEqual(f.connections,[{host:ip,port:9999,family:4}]);
    assert.deepEqual(f.frames.slice(0,2).map(p=>p.toString('hex')),['6001000d0a',packet]);
    const packets=f.frames.slice(2);
    for(const [i,p] of packets.entries()){
      assert.equal(p[0],0x24);assert.equal(p.readUInt16BE(1),packets.length);assert.equal(p.readUInt16BE(3),i);
    }
    assert.equal(digest(Buffer.concat(packets.map(p=>p.subarray(7,-3)))),sha);
  });
  test(`${title} requires a 2.10 selection and matching fresh status before any mode command`,async()=>{
    for(const [opts,code,ops] of [[{minor:5},'unsupported_firmware',[]],[{minor:11},'unsupported_firmware',[]],
      [{freshMinor:5},'status_unverified',[0x60]]]){
      const f=peer(opts);assert.equal((await f.start({...body,selection:await f.probe()}))[1].code,code);
      assert.deepEqual(f.frames.map(p=>p[0]),ops);assert.equal(f.connections.length,ops.length);
    }
  });
  test(`${title}: cache hit, cache-only miss, ambiguous reply and wrong chunk ACK cannot force an upload or retry`,async()=>{
    for(const [opts,extra,expected,ops] of [
      [{reply:'000041000d0a'},{},true,[0x60,0x41]],[{},{cacheOnly:true},'data_required',[0x60,0x41]],
      [{reply:'00003401010d0a'},{},'mode_ack_unverified',[0x60,0x41]],
      [{badAck:true},{},'upload_ack_unverified',[0x60,0x41,0x24]]]){
      const f=peer(opts);const [,r]=await f.start({...body,...extra,selection:await f.probe()});
      assert.equal(r.code??r.modeAckVerified,expected);assert.deepEqual(f.frames.map(p=>p[0]),ops);
    }
  });
  test(`${title}: legacy authored Music uses a current compatible selection and never sends record data`,async()=>{
    for(const [opts,expected,ops] of [
      [{reply:'000041000d0a'},true,[0x60,0x41]], [{},'data_required',[0x60,0x41]],
      [{reply:'00003401010d0a'},'mode_ack_unverified',[0x60,0x41]],
      [{minor:9},'unsupported_firmware',[]], [{freshMinor:11},'status_unverified',[0x60]]]){
      const f=peer({legacy:true,...opts});
      assert.equal((await f.start(body))[1].code,'selection_required');
      const stale=await f.probe(),selection=await f.probe();assert.ok(selection);
      for(const bad of [{selection:stale},{ip:'192.168.42.32',selection},{ip:'8.8.8.8',selection}])
        assert.equal((await f.start({...body,...bad}))[1].code,'selection_required');
      assert.deepEqual(f.connections,[]);
      const [,result]=await f.start({...body,selection});assert.equal(result.code??result.modeAckVerified,expected);
      assert.deepEqual(f.frames.map(p=>p[0]),ops);
      assert.deepEqual(f.connections,ops.length?[{host:ip,port:9999,family:4}]:[]);
      if(ops.includes(0x41))assert.equal(f.frames[1].toString('hex'),packet);
    }
  });
}
