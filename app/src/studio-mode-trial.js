// Explicit legacy configurations retain their original trial/cached-only policies.
// Private bundled modes use only catalog-pinned snapshots and a probed selection.
import {fileURLToPath} from 'node:url';
import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {DeviceError} from './rc-device.js';
import {openModeSession} from './studio-clock-session.js';
import {tcpExchange} from './studio-device-play.js';
import {TITTLE_TCP_PORT,createDeviceStatusPacket,parseDeviceStatus,parseCurrentMode,createClockModePacket,createPatternUploadPackets} from './tittle-protocol.js';
import {createHash,randomUUID} from 'node:crypto';

// Recovered catalog metadata in retail picker order, digest-pinned by studio-mode-trial.test.js.
// Transfers verify both size and SHA-256. No request can choose a record ID or payload.
const records={
  'lifting':{mode:'clock',id:5390,version:6,size:10164,sha:'37c8caf8ae544ca20cbac3ae21848fb542d690916ea5fb55b0c5555ea2b2493d'},
  'motion':{mode:'clock',id:4864,version:4,size:2668,sha:'4703da357782a63af33b9c9ef1fe446e877cb3a801c3c4829f71073b0bd1a4f5'},
  'sand-min':{mode:'clock',id:3791,version:4,size:16080,sha:'8d98f57188ef83e6f50ea8e5f018cb2bfecac9a12b8045bd8f4710bb0b762f90'},
  'sand':{mode:'clock',id:3790,version:4,size:16084,sha:'30c881b521faa192e514cfabea06ddbe8ea93fc1ffb41daa084af3b12ce6e6cd'},
  'analog':{mode:'clock',id:3788,version:5,size:66300,sha:'7ba566470006ad50312197e6610be12992734cb84e8813ef3a6f54adfefa63b1'},
  'digital':{mode:'clock',id:3789,version:4,size:66540,sha:'4f1b49282f9cc5bf5fdcd240c73a83de6e01107891bc5cd64bef1901d7f20f19'},
  'rotation':{mode:'clock',id:1555,version:8,size:17156,sha:'5d5183fb748001f5cb5419ec7da3e2b02dae53e277ce0806daa776e5c82700aa'},
  'glow':{mode:'music',id:5684,version:6,size:2308,sha:'8f201ce9bd812392427738b29fee56190c119196b7dc3ce8842be43c75534953'},
  'illusion':{mode:'music',id:5606,version:6,size:4364,sha:'79ddcab594dec76a37a14791afd9fbb4effe8aff8dea1057e91eb8ab7cb7700f'},
  'block':{mode:'music',id:5551,version:7,size:7612,sha:'96b75e50518952fb259175ba552953944193a83f05f62d48345fd3e00b0f7f3b'},
  'ripple':{mode:'music',id:5455,version:6,size:2300,sha:'22180bc9541b837f86ea085f9c3238af618aa01c5a6fb50ac43f922331758080'},
  'soundtrack':{mode:'music',id:3554,version:4,size:1848,sha:'55a5a76a910d04c21d51c71e230e3bea43af2157472b190cb7c3e26eee473660'},
  'sparks':{mode:'music',id:2251,version:5,size:3752,sha:'3a898cc7b005c3d7b9d79ba8b4843d76def1b16bca96ccd2623d850cd8643ed7'},
  'color-spectrum':{mode:'music',id:1619,version:6,size:2384,sha:'881155347968a3aac3b2dbebe2f443f4e6bb7eeded6f09c44a019f4b34630997'},
  'spectrum':{mode:'music',id:1622,version:9,size:1932,sha:'6196ca9397f29ba58652b67b733596275d0a278b225a0faca49f8a9f8315f050'},
  'column':{mode:'music',id:1620,version:7,size:1752,sha:'4988356d96397479330d4eb0c416f134ee69d40bb6732836009f1b0c5063a854'},
  'heartbeat':{mode:'music',id:2244,version:4,size:9616,sha:'104e2b0e8b6989317a1294bac8e96d07ac6044d6669808784031b7b25d6c3589'},
  'seesaw':{mode:'music',id:1621,version:5,size:3400,sha:'a05d59fbed6bbf370a3db7dcc6f65fda2c46d981d94f77294cf95899c0d2b780'},
  'box':{mode:'music',id:1623,version:5,size:1288,sha:'f1a4ccca7a1ae2c683c566b85e94496ffb507fedbeb4e50a644e8d138d01423f'},
  'sound-terrain':{origin:'authored',mode:'music',id:0x6d35,version:34,size:3984,requiredMinor:10,sha:'ab8fff712038321fb06cfecac074664f9ff4598e32fd534e4ebd570653382fe7'},
  'shockwave':{origin:'authored',mode:'music',id:0x6d37,version:6,size:3984,requiredMinor:10,sha:'ef3372162a839ab8613bab0de5db8fc2db5aec6d9456f3864017fe9a83f72bce'},
};
// Browsing metadata never reads private files, grants a transfer or selects a peer.
function catalog(policy){return {policy,presets:Object.keys(records)};}
async function readVerifiedAsset(dir,{id,size,sha}) {
  let file;
  try {
    file=await open(path.join(dir,'records',String(id),'binaryByte.stored'),constants.O_RDONLY | constants.O_NONBLOCK);
    const stat=await file.stat();
    if(!stat.isFile() || stat.size!==size)return false;
    const buf=Buffer.alloc(size+1);let n=0;
    while(n<buf.length){const {bytesRead}=await file.read(buf,n,buf.length-n,n);if(!bytesRead)break;n+=bytesRead;}
    const bytes=buf.subarray(0,n);
    return n===size && createHash('sha256').update(bytes).digest('hex')===sha ? bytes : false;
  } catch {return false;} finally {await file?.close();}
}
async function checkAsset(dir,row){return Buffer.isBuffer(await readVerifiedAsset(dir,row));}
export class ModeTrialError extends Error {
  constructor(status,code,message){super(message);Object.assign(this,{status,code});}
}
function fail(status,code,message){throw new ModeTrialError(status,code,message);}
const exact=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
const integer=(n,max)=>Number.isInteger(n) && n>=0 && n<=max;
// SDK dexdump, retail classes.dex e2cd6f6d…: CommandUtils 306c24 / 306e58.
// SendRequestService$6.run passes intensity then sensitivity. ID is big-endian.
function recordFor(body){
  if(typeof body?.preset!=='string' || !Object.hasOwn(records,body.preset))fail(400,'invalid_request','Unknown preset.');
  return records[body.preset];
}
function command(body,row){
  if(body?.cacheOnly===true){const {cacheOnly,...fields}=body;return command(fields,row);}
  if(row.mode==='clock'){
    if(!exact(body,['ip','preset','brightness','local']) || !integer(body.brightness,255))fail(400,'invalid_request','Invalid clock fields or brightness.');
    if(exact(body.local,['year','month','day','hour','minute','second'])){
      try{return createClockModePacket(row,body.brightness,body.local);}catch{}
    }
    fail(400,'invalid_request','Invalid local clock date or time.');
  }
  // Older Music clients used brightness to name the mode's intensity byte. Never accept both.
  const field=Object.hasOwn(body,'intensity')?'intensity':'brightness';
  const fields=['ip','preset',field];
  const supplied=Object.hasOwn(body,'sensitivity');
  if(!exact(body,supplied?[...fields,'sensitivity']:fields) || !integer(body[field],255))fail(400,'invalid_request','Invalid music fields or intensity.');
  const sensitivity=supplied?body.sensitivity:body.preset==='sparks'?63:50;
  if(!integer(sensitivity,100))fail(400,'invalid_request','Use an integer sensitivity from 0 to 100.');
  const p=Buffer.alloc(15);p[0]=0x41;p.writeUInt32BE(row.id,1);p[5]=body[field];p[6]=sensitivity;p[7]=row.version;
  p.set([13,10],13);return p;
}
function privateIPv4(ip){
  return typeof ip==='string' && net.isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}
export function createModeTrial({env=process.env,verifyAsset=checkAsset,exchange=tcpExchange,connect,trialMs}={}) {
  const dir=env.LUMATESS_MODE_ASSET_DIR;
  const enabled=env.LUMATESS_ENABLE_MODE_TRIAL==='1' && typeof dir==='string' && path.isAbsolute(dir);
  const clockFill=env.LUMATESS_ENABLE_CLOCK_CACHE_FILL==='1';
  const verify=row=>verifyAsset(dir,{...row}); // No external verifier receives the pin object itself.
  const list=()=>enabled?catalog('legacy-trial'):{presets:[]};
  const send=createModeSender({exchange,trialMs});
  // This external source contains retail records only. Authored modes may select a
  // cached record, but never acquire a loader or borrow bytes from the bundle.
  function dispatch(job){
    const {row}=job;
    if(row.origin==='authored')return send({...job,connect});
    if(clockFill && row.mode==='clock')return send({...job,load:()=>readVerifiedAsset(dir,row),connect});
    return send({...job,verify:()=>verify(row)});
  }
  const selected=selectedModes({list,send:dispatch});
  async function start(body,live){
    if(!enabled)fail(403,'trial_disabled','Mode trial is not configured. No device request sent.');
    const row=recordFor(body);
    // Preserve tokenless direct trials for the retail presets only. Never ignore a supplied proof.
    if(row.origin==='authored' || row.requiredMinor!==undefined || Object.hasOwn(body,'selection') || Object.hasOwn(body,'verifyActiveMusic'))return selected.start(body,live);
    const ip=body.ip,p=command(body,row);
    if(!privateIPv4(ip))fail(400,'invalid_request','Select a private LAN IPv4 address. No device request sent.');
    return dispatch({body,row,p,ip});
  }
  return {...selected,start};
}

// A probe, not a saved address, scan row, client MAC, or catalog GET, selects a peer.
export function createDesktopModes({exchange=tcpExchange,connect,trialMs=8000}={}) {
  const send=createModeSender({exchange,trialMs});
  return selectedModes({list:()=>catalog('desktop-cached'),send:job=>send({...job,connect})});
}
export function createBundledModes({connect,trialMs}={}) {
  const dir=fileURLToPath(new URL('../resources/mode-pack/',import.meta.url));
  const send=createModeSender({trialMs});
  return selectedModes({list:()=>catalog('bundled'),send:job=>send({...job,load:()=>readVerifiedAsset(dir,job.row),connect})});
}
function selectedModes({list,send}) {
  const gate=createModeSelection();
  async function start({selection,...body},live=()=>true){
    return gate.withSelection(body.ip,selection,proof=>{
      const row=recordFor(body);
      const guarded=Object.hasOwn(body,'verifyActiveMusic');
      if(guarded){
        if(body.verifyActiveMusic!==true || body.cacheOnly!==true || row.mode!=='music' ||
            !Object.hasOwn(body,'intensity') || !Object.hasOwn(body,'sensitivity'))
          fail(400,'invalid_request','A Music adjustment requires both levels and cache-only selection.');
        delete body.verifyActiveMusic;
      }
      const p=command(body,row);
      // The proof is 2.x; the sender checks the same minor again on the command socket.
      if(row.requiredMinor!==undefined && row.requiredMinor!==proof.minor)
        fail(409,'unsupported_firmware',`This preset requires firmware 2.${row.requiredMinor}. No mode command sent.`);
      return send({...proof,row,body,p,guarded,current:()=>proof.current() && (!guarded || live())});
    });
  }
  return {list,start,...gate};
}
// Weather and preset starts share the exact probe generation and one in-flight action.
export function createModeSelection(){
  let current=null,active=false;
  async function probe(ip,operation){
    const entry={ip};current=entry; // Supersede the prior selection before asynchronous I/O.
    if(!privateIPv4(ip))throw new DeviceError('A private LAN IPv4 address is required.');
    const result=await operation(), d=result.device;
    let token=null;
    if(current===entry && (!Object.hasOwn(result,'ok') || result.ok===true) && d?.ipAddress===ip && (d.port==null || d.port===TITTLE_TCP_PORT) &&
       d.source==='device-status' && d.firmwareVersionHigh===2 && integer(d.firmwareVersionLow,255)){
      token=randomUUID();Object.assign(entry,{token,minor:d.firmwareVersionLow,name:d.name});
    }
    return {...result,device:{...d,modeSelection:token}};
  }
  function forget(ip){if(current?.ip===ip)current=null;}
  // Discovery updates the inventory, never the explicitly probed selection.
  function scanned(){}
  async function withSelection(ip,selection,operation){
    const entry=current;
    if(!entry?.token || selection!==entry.token || ip!==entry.ip)
      fail(403,'selection_required','Select and verify this Tittle in Settings. No mode command sent.');
    if(active)fail(409,'trial_busy','Another mode selection is in progress.');
    active=true;
    try {return await operation({ip:entry.ip,minor:entry.minor,name:entry.name,current:()=>current===entry});}
    catch(e){
      if(current===entry && e.code==='status_unverified')current=null;
      throw e;
    }finally{active=false;}
  }
  return {probe,scanned,forget,withSelection};
}

// Per-service busy guard and total deadline. Only a pinned snapshot enables a transfer.
function createModeSender({exchange,trialMs}) {
  let active=false;
  return async function send({body,row,p,ip,minor,name,guarded,verify,load,connect,current=()=>true}){
    if(active)fail(409,'trial_busy','A mode trial is already running.');
    active=true;
    let session,selected=false;
    const unverified=body.preset==='digital' || body.preset==='motion'
      ? 'Mode reply unverified. This clock can start without an acknowledgement. Check the Tittle. No retry or upload.'
      : 'Mode reply unverified. The display may have changed. No retry or upload.';
    const cap=load ? 20000 : 8000;
    const deadline=performance.now()+Math.min(trialMs ?? cap,cap);
    function expired(){return new ModeTrialError(504,selected?'mode_ack_unverified':'trial_timeout',selected?
      unverified:'Trial deadline exceeded; no mode command sent.');}
    async function step(action,limit){
      const ms=Math.floor(Math.min(limit,deadline-performance.now()));
      if(ms<1)throw expired();
      let timer;
      try {
        const value=await Promise.race([action(ms),new Promise((_,reject)=>{timer=setTimeout(()=>reject(expired()),ms);})]);
        if(performance.now()>=deadline)throw expired();
        return value;
      }finally{clearTimeout(timer);}
    }
    try {
      const data=load ? await step(load,2500) : null;
      if((load && !Buffer.isBuffer(data)) || (verify && await step(verify,2500)!==true))fail(503,'asset_unverified','Private preset failed verification. No device request sent.');
      function checkSelection(){if(!current())fail(409,'selection_changed',selected?
        'Selection changed; outcome unknown. No further packets or retry.':'Selection changed; no mode command sent.');}
      checkSelection();
      if(guarded || data || row.requiredMinor!==undefined)session=openModeSession(ip,deadline,connect);
      const request=(pkt,ms)=>session?session.exchange(pkt,{until:performance.now()+ms}):exchange(ip,TITTLE_TCP_PORT,pkt,ms);
      const status=await step(ms=>request(createDeviceStatusPacket(),ms),2500);
      let fw;
      try {fw=parseDeviceStatus(status);if(fw.firmwareVersionHigh!==2 || (minor!==undefined && fw.firmwareVersionLow!==minor))throw Error();}
      catch{fail(502,'status_unverified','Missing or unrecognized retail status; no mode command sent.');}
      if(guarded){
        // A completed upload is not a selection. Check the exact playing key on
        // the same connection immediately before the user's cache-only change.
        const refuse=()=>fail(409,'music_unverified','Tap the Music preset to apply changes.');
        checkSelection();
        if(fw.name!==name)refuse();
        const frame=await step(ms=>request(Buffer.from([0x70,5,13,10]),ms),1500);
        checkSelection();
        if(parseCurrentMode(frame)!=='Music' || frame.readUInt32BE(6)!==row.id || frame[10]!==row.version)refuse();
      }
      // Cached Clock faces have returned valid selection ACKs after 2.8 s.
      const selectionMs=row.mode==='clock'?5000:2500;
      const reply=await step(ms=>{checkSelection();selected=true;return request(p,ms);},selectionMs);
      checkSelection();
      // DEX 30563c/305774 lock actions 3/12. 304db0 dispatches those actions
      // via 306ae8 (positive: byte 1 short, 3 long == 0) or 306a84
      // (data-not-ready: byte 2 short, 4 long == 1). 304d20 also matches
      // the exact shared 0x20 data request before dispatch. Narrower than
      // retail: require a complete, canonical response on this command socket.
      const hex=Buffer.isBuffer(reply)?reply.toString('hex'):'';
      const opcode=p[0].toString(16);
      // Require the selecting opcode or the exact shared retail request on this session.
      if(data && body.cacheOnly!==true && (hex===`0000${opcode}01010d0a` || hex==='00002001010d0a')){
        const kind=row.mode;
        const packets=createPatternUploadPackets({command:'binary',data});
        for(const [i,packet] of packets.entries()){
          const expected=Buffer.from([i>>>8,i&255,0x24,0,13,10]);
          const stopped=`${kind==='clock'?'Clock':'Music'} data packet ${i+1}/${packets.length} not confirmed. Transfer stopped; no retry.`;
          let ack;
          try {ack=await step(ms=>request(packet,ms),2500);}
          catch(e){
            const timeout=e instanceof ModeTrialError && e.status===504;
            if(timeout && i===packets.length-1 && session.flushedWithoutReply(packet))
              fail(504,`${kind}_final_ack_missing`,`All ${kind} data sent; final acknowledgement not received. Check the Tittle.`);
            fail(timeout?504:502,'upload_ack_unverified',stopped);
          }
          checkSelection();
          if(!expected.equals(ack))fail(502,'upload_ack_unverified',stopped);
        }
        // The last indexed ACK is a transfer receipt, not a mode-start ACK.
        return {ok:true,preset:body.preset,modeAckVerified:false,uploadAckVerified:true,uploadPackets:packets.length,uploadBytes:data.length};
      }
      if((!data || body.cacheOnly===true) && ['0000010d0a','0001010d0a','00002001010d0a',`0000${opcode}01010d0a`].includes(hex))
        fail(409,'data_required','The Tittle requested preset data. Cached-only trial stopped; no upload or retry.');
      if(hex!=='00000d0a' && hex!==`0000${opcode}000d0a`)fail(502,'mode_ack_unverified',unverified);
      return {ok:true,preset:body.preset,modeAckVerified:true};
    } catch(e){if(e instanceof ModeTrialError)throw e;
      fail(502,selected?'mode_ack_unverified':'preflight_failed',selected?unverified:'Mode preflight failed; no mode command sent.');
    } finally{session?.close();active=false;}
  };
}
