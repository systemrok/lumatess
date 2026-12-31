// Offline provenance: Android 2.2.25 AnimationHolder/AnimationBinaryFrameHolder,
// P1 playback recovery and firmware 2.10 B0R.5 persistent record ownership.
import {tcpTraffic,notePlaybackRequest,noteOriginalSlot,notePlaybackResult} from './network-log.js';
import net from 'node:net';
import { open } from 'node:fs/promises';
import { openModeSession } from './studio-clock-session.js';
import { originalSceneId } from './studio-slots.js';
import { verifyCubeNeighbor } from './studio-neighbor.js';
import { createHash, randomUUID } from 'node:crypto';
import { directLocalRequest } from './studio-settings.js';
import { buildScene } from './studio-build.js';
import { captureTittleReads, releaseStatusReads, statusDelayMs, waitForStatus, TITTLE_TCP_PORT, parseCurrentMode, parseDeviceStatus, createDeviceStatusPacket, createFirmwareFramePage,
  createPatternStartPacket, createPatternUploadPackets } from './tittle-protocol.js';

const ROUTE = '/api/studio/device/play';
const MAX_BODY = 96 * 1024;
const PACK = new URL('../resources/factory-pack/',import.meta.url);
const ORIGINALS = new URL('../resources/originals/',import.meta.url);
// Exact shipped manifest; changing a binary and its catalog entry cannot grant playback.
// Device versions are assigned per published binary, never per installation.
// Keep legacy values 1–15 reserved on revised lanes. Bump only when the pinned
// payload changes. Native pins are checked in platforms/ios/Offline/storage.test.mjs.
export const originalVersions = Object.freeze({
  'magnetic-sand':1, 'spiral-comet':16, 'prism-tide':1, 'neon-relay':1,
  'snow-globe-at-midnight':1, 'pocket-loom':16, 'lighthouse-keeper':16, 'droplight':1,
});
const ORIGINALS_DIGEST = '44c132279241d24365d4e5c2850fa6a7d37408e98da4ae9895f1e9e6e4c95307';
const FIELDS = ['id','groupId','version','sfOpt','timeInterval','frameCount','original','bytes','sha256'];
// Pinned playback fields only: a poster update cannot authorize new native content.
const INVENTORY = '5e0f66d5988ecfd3aebb7fc38c76d088d14ed77749dc5737551376502dabd09a';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const integer = (v,min,max) => Number.isInteger(v) && v >= min && v <= max;
const fields = (obj,keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k=>Object.hasOwn(obj,k));
class PlayError extends Error {
  constructor(status,code,message) { super(message); Object.assign(this,{status,code}); }
}
function fail(status,code,message) { throw new PlayError(status,code,message); }
function privateIP(ip) {
  if (typeof ip !== 'string' || !net.isIPv4(ip)) return false;
  const [a,b] = ip.split('.').map(Number);
  return a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31;
}
async function boundedFile(url,max) {
  const f = await open(url,'r');
  try {
    const stat = await f.stat();
    if (!stat.isFile() || stat.size > max || stat.size < 1) throw Error();
    const b=Buffer.alloc(stat.size+1); let at=0;
    while(at<b.length) { const {bytesRead}=await f.read(b,at,b.length-at,at); if (!bytesRead) break; at+=bytesRead; }
    if (at!==stat.size) throw Error();
    return b.subarray(0,at);
  } finally { await f.close(); }
}
async function inventory(pack) {
  try {
    const {animations:rows}=JSON.parse(await boundedFile(new URL('manifest.json',pack),1024*1024));
    if (!Array.isArray(rows) || rows.length!==138) throw Error();
    const data=rows.sort((a,b)=>a.id-b.id).map(r=>FIELDS.map(k=>r[k]));
    if(hash(JSON.stringify(data))!==INVENTORY) throw Error();
    return new Map(rows.map(r=>[r.id,r]));
  } catch { fail(503,'factory_integrity','The bundled Factory playback inventory is unavailable or failed verification.'); }
}
async function factoryOriginal(row,pack) {
  const name=`originals/${row.id}.${row.groupId===3?'frames.json':'bin'}`;
  try {
    if(name!==row.original) throw Error();
    const data=await boundedFile(new URL(name,pack),64*1024);
    if (data.length!==row.bytes || hash(data)!==row.sha256) throw Error();
    return data;
  } catch { fail(503,'factory_integrity','The selected Factory original failed size or SHA-256 verification.'); }
}
// APK 2.2.25 CompressUtil.compressData: first least frequent byte is the
// escape; short literal escapes and 7/15-bit run-minus-one lengths. Each RGB
// page is independent and ends with four FF bytes (not a generic RLE stream).
function compressPage(page) {
  const histogram=new Uint16Array(256);
  for(const b of page) histogram[b]++;
  let escape=0;
  for(let b=1;b<256;b++) if(histogram[b]<histogram[escape]) escape=b;
  const out=[escape];
  for(let start=0;start<page.length;) {
    const value=page[start]; let end=start+1;
    while(end<page.length && page[end]===value) end++;
    const count=end-start;
    if(count<=3) {
      if(value===escape) out.push(escape,count-1);
      else for(let n=0;n<count;n++) out.push(value);
    } else {
      out.push(escape);
      if(count-1>=128) out.push(128|((count-1)>>>8));
      out.push((count-1)&255,value);
    }
    start=end;
  }
  out.push(255,255,255,255);
  return Buffer.from(out);
}
function encodeFrames(original,count) {
  try {
    const rows=JSON.parse(original);
    if(!Array.isArray(rows) || rows.length!==count || count>84) throw Error();
    return Buffer.concat(rows.map((r,index)=>{
      if(r.order!==index || !Array.isArray(r.pixels) || r.pixels.length>512) throw Error();
      const seen=new Set();
      for(const p of r.pixels) {
        if(!integer(p.index,0,511) || seen.has(p.index) || ![p.red,p.green,p.blue].every(b=>integer(b,0,255))) throw Error();
        seen.add(p.index);
      }
      return compressPage(createFirmwareFramePage(r,{background:'#000000'}));
    }));
  } catch {fail(503,'factory_integrity','Invalid Factory frame count, order or RGB source.');}
}

function validateRequest(body) {
  if(body && (Object.hasOwn(body,'brightnessKey') || Object.hasOwn(body,'resumeTicket'))){
    const key=Object.hasOwn(body,'resumeTicket')?'resumeTicket':'brightnessKey';
    const {[key]:token,...rest}=body;
    if(!fields(body,['ip','originalSlug','brightness','cacheOnly',key]) || body.cacheOnly!==true ||
        key==='resumeTicket' && body.brightness===0 ||
        typeof token!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(token))
      fail(400,'invalid_request','Invalid animation adjustment or restore request. Nothing sent.');
    return validateRequest(rest);
  }
  if(body && Object.hasOwn(body,'brightness') && (Object.hasOwn(body,'id') || Object.hasOwn(body,'originalSlug'))){
    const {brightness,...rest}=body;
    if(!integer(brightness,0,255))fail(400,'invalid_request','Brightness must be an integer from 0 to 255.');
    return validateRequest(rest);
  }
  if(body?.cacheOnly===true && (Object.hasOwn(body,'id') || Object.hasOwn(body,'originalSlug'))){
    const {cacheOnly,...fields}=body;return validateRequest(fields);
  }
  if (fields(body,['ip','originalSlug']) && privateIP(body.ip) &&
      typeof body.originalSlug==='string' && /^[a-z][a-z0-9-]{0,63}$/.test(body.originalSlug)) return;
  if ((fields(body,['ip','sceneId','revision']) || fields(body,['ip','sceneId','revision','replacement'])) && privateIP(body.ip) &&
      typeof body.sceneId==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.sceneId) &&
      typeof body.revision==='string' && /^[0-9a-f]{64}$/.test(body.revision) &&
      (!Object.hasOwn(body,'replacement') || typeof body.replacement==='string' && body.replacement.length>0 && body.replacement.length<=2048)) return;
  if (!(fields(body,['ip','id']) || fields(body,['ip','source'])) || !privateIP(body.ip) ||
      (Object.hasOwn(body,'id') ? !integer(body.id,1,0xffffffff) : typeof body.source!=='string'))
    fail(400,'invalid_request','Send only a private LAN IPv4 address and one numeric Factory id or scene source string.');
}
function resolveBinding(raw,ip,digest,rows) {
  if (raw) {
    try {
      if (typeof raw!=='string' || raw.length>64*1024) throw Error();
      const list=JSON.parse(raw), slots=new Set(), identities=new Set(); let binding;
      if (!Array.isArray(list) || list.length>256) throw Error();
      for (const b of list) {
        if (!fields(b,['ip','id','version','sha256']) || !privateIP(b.ip) || !integer(b.id,1,0xffffffff) || rows.has(b.id) ||
          !integer(b.version,1,255) || typeof b.sha256!=='string' || !/^[0-9a-f]{64}$/.test(b.sha256)) throw Error();
        const slot=`${b.ip}:${b.id}`, identity=`${b.ip}:${b.sha256}`;
        if(slots.has(slot) || identities.has(identity)) throw Error();
        slots.add(slot); identities.add(identity);
        if(b.ip===ip && b.sha256===digest) binding=b;
      }
      if (binding) return binding;
    } catch { fail(503,'invalid_bindings','Invalid or conflicting server-side native scene bindings.'); }
  }
  fail(409,'scene_unbound',`The owner has not configured a native slot and version on this device for the compiled animation (SHA-256 ${digest}). No device request was sent.`);
}

async function bodyJSON(req) {
  if (Number(req.headers['content-length'])>MAX_BODY) fail(413,'body_too_large','Maximum JSON body is 96 KiB.');
  const chunks=[]; let n=0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    n+=chunk.length; if(n>MAX_BODY) fail(413,'body_too_large','Maximum JSON body is 96 KiB.'); chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
  catch { fail(400,'invalid_request','Invalid UTF-8 JSON.'); }
}

export async function handleDevicePlay(req,res,configuredPlayback=false, player=play) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json; charset=utf-8');
  try {
    if (req.url!==ROUTE || !(directLocalRequest(req) || configuredPlayback)) fail(403,'local_only','Device playback is not enabled for this address. Open Lumatess directly on localhost or use the server’s enabled playback origin.');
    if(req.method!=='POST') {res.setHeader('Allow','POST');fail(405,'method','Use POST.');}
    if(!req.headers.origin) fail(403,'local_only','A matching Origin header is required for device playback.');
    if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json') fail(415,'content_type','Send application/json.');
    const body=await bodyJSON(req);
    if(res.destroyed) return;
    const result=await player(body,()=>!res.destroyed);
    res.end(JSON.stringify(result));
  } catch (e) {
    if(res.destroyed) return;
    res.statusCode=e instanceof PlayError ? e.status : 500;
    if(res.statusCode===413) res.setHeader('Connection','close');
    res.end(JSON.stringify({ok:false,code:e instanceof PlayError?e.code:'internal',error:e instanceof PlayError?e.message:'Playback failed.',...(e instanceof PlayError && e.code==='replacement_required'?{choices:e.choices??[]}: {})}));
  }
}

// One bounded connection per command, just as in the recovered P1 sequence.
// The older sendTcpPacket accepts the first TCP segment, not an entire response.
export function tcpExchange(host,port,packet,ms,connect=options=>net.createConnection(options)) {
  return new Promise((resolve,reject)=>{
    const deadline=performance.now()+ms;
    const socket=connect({host,port,family:4});
    const log=tcpTraffic(socket,'playback',host,port);
    const receive=captureTittleReads('TCP');
    // Selection and indexed uploads are reached only after status verified this
    // fixed target in the same playback (or cached-mode) request.
    const preflight=packet[0]===0x60 ? [] : null;
    const max=packet[0]===0x60 ? 128 : 7;
    const min=packet[0]===0x60 ? 27 : (packet[0]===0x34 || packet[0]===0x41) ? 4 : 6;
    let data=Buffer.alloc(0);
    let sent=false,settled=false;
    function finish(error) {
      if(settled)return;
      settled=true;clearTimeout(timer);socket.destroy(); if(error) reject(error); else resolve(data);
    }
    function timeout(){log('timeout');finish(new PlayError(504,'timeout','Device response timed out.'));}
    const timer=setTimeout(timeout,ms);
    socket.once('error',()=>finish(new PlayError(502,'device_io','Device connection failed.')));
    socket.once('connect',function write(){
      if(settled || socket.destroyed)return;
      if(!(performance.now()<deadline))return timeout();
      if(preflight && statusDelayMs(host)){
        waitForStatus(host,deadline).then(write,timeout);
        return;
      }
      log('send',packet.length);
      // A delayed connect callback can run before an already overdue timer.
      if(!(performance.now()<deadline))return timeout();
      sent=true;socket.write(packet);
    });
    socket.on('data',part=>{
      if(!sent)return finish(new PlayError(502,'invalid_reply','Unexpected data before request.'));
      if(!preflight)receive?.(part);
      log('receive',part.length);
      if(data.length+part.length>max) return finish(new PlayError(502,'invalid_reply','Oversized device reply.'));
      data=Buffer.concat([data,part]);
      preflight?.push(part);
      if(data.length>=min && data.at(-2)===13 && data.at(-1)===10){
        if(preflight)releaseStatusReads(receive,preflight,data);
        finish();
      }
    });
    socket.once('end',()=>finish());
  });
}
const NEED_DATA=Buffer.from('00002001010d0a','hex');
const CACHED=Buffer.from('000020000d0a','hex');
async function transmit(ip,plan,exchange,known) {
  const {id,version,frameCount,timeInterval,kind,sha256,data}=plan;
  const start=createPatternStartPacket({mode:'emoji',animationId:id,version,frameCount,timeInterval,intensity:plan.brightness,sfOpt:0});
  const packets=createPatternUploadPackets({command:kind==='factory-frames'?'frame':'binary',data});
  if (kind==='factory-frames') {
    // Android AnimationBinaryFrameHolder.getPacket uses the checksum of the
    // entire compressed stream for EACH packet, unlike the proven 0x24 path.
    const sum=data.reduce((s,b)=>(s+b)&255,0);
    for(const packet of packets) packet[packet.length-3]=sum;
  }
  const deadline=performance.now()+60000;
  let stage='status',session,until=deadline;
  async function send(p,limit) {
    const now=performance.now(),cutoff=Math.min(until,now+limit);
    const ms=Math.floor(cutoff-now);
    if(ms<=0) fail(504,'timeout','Playback deadline exceeded.');
    if(plan.adjust && !plan.live())fail(409,'selection_changed','Selection cancelled.');
    let timer;
    try {
      if(!plan.adjust || exchange!==tcpExchange)return await exchange(ip,TITTLE_TCP_PORT,p,ms);
      // Bind status, mode read and the one permitted selection to the same TCP
      // stream. A disconnect, extra bytes or timeout cannot trigger a reconnect.
      session??=openModeSession(ip,deadline);
      const reply=await Promise.race([session.exchange(p,{until:cutoff,live:plan.live,expectOff:plan.restoring}),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(new PlayError(504,'timeout','Device response timed out.')),ms);})]);
      if(!(performance.now()<cutoff))fail(504,'timeout','Playback deadline exceeded.');
      return reply;
    } catch(e) {
      if(e instanceof PlayError)throw e;
      if(plan.adjust && !plan.live())fail(409,'selection_changed','Selection cancelled.');
      if(!(performance.now()<cutoff))fail(504,'timeout','Playback deadline exceeded.');
      fail(502,'device_io','Device connection failed.');
    } finally {clearTimeout(timer);}
  }
  try {
    const status=await send(createDeviceStatusPacket(),3500);
    let firmware;
    try { firmware=parseDeviceStatus(status).firmwareVersionLabel; }
    catch { fail(502,'invalid_reply','Missing or invalid Tittle firmware status.'); }
    const result={ok:true,kind,id,version,firmware,sha256,uploadPackets:0,uploadBytes:0};
    if(plan.beforeSelect) await plan.beforeSelect();
    if(plan.adjust){
      until=Math.min(deadline,performance.now()+3500);
      const mode=await send(Buffer.from([0x70,5,13,10]),1500);
      const verified=plan.restoring ? Buffer.from('70051000000000ffffffffff0d0a','hex').equals(mode) :
        parseCurrentMode(mode)==='Animation' && mode.readUInt32BE(6)===id && mode[10]===version;
      if(!verified)fail(409,'animation_unverified','Cannot verify the current mode. No selection sent.');
      // Recheck the slot and peer after the asynchronous read. No pending write.
      await plan.beforeSelect();
    }
    stage='select';
    const selection=await send(start,3500);
    if(CACHED.equals(selection)) {
      if(plan.adjust)return {...result,outcome:'selected-cached',...(plan.restoring?{darkVerified:true}:{activeVerified:true}),
        ...(!plan.managed.known ? {cacheUnverified:true} : {})};
      // A cache hit only acknowledges a key; sending bytes against an existing
      // same-version record risks appending sectors. Never blindly re-upload.
      if(kind==='scene' && !(plan.managed ? plan.managed.known : known.has(`${ip}:${id}:${version}:${sha256}`))) {
        // The Tittle accepted this published key. This is not a digest readback.
        if(plan.managed?.reserveCache && !plan.cacheOnly)
          return {...result,outcome:'selected-cached',cacheUnverified:true};
        fail(409,'unverified_cache','Cached scene selected; contents unverified. No upload sent.');
      }
      return {...result,outcome:'selected-cached'};
    }
    if(!NEED_DATA.equals(selection)) fail(502,'invalid_reply','Expected a recognized Tittle select response.');
    if(plan.cacheOnly) fail(409,'data_required','Animation is not cached. No upload or retry.');
    if(kind==='scene') known.delete(`${ip}:${id}:${version}:${sha256}`);
    for(const [i,p] of packets.entries()) {
      stage=`upload packet ${i+1}/${packets.length}`;
      const ack=await send(p,i===packets.length-1?15000:3500);
      if(!Buffer.from([i>>>8,i&255,p[0],0,13,10]).equals(ack)) fail(502,'invalid_reply','Missing or mismatched packet acknowledgement.');
      result.uploadBytes+=p.length-10; result.uploadPackets++;
    }
    if(kind==='scene' && !plan.managed) known.add(`${ip}:${id}:${version}:${sha256}`);
    return {...result,outcome:'uploaded'};
  } catch(e) {
    if(e instanceof PlayError && stage!=='status') e.message+=` Stopped at ${stage}; the device may have changed. No retry was sent.`;
    throw e;
  } finally {session?.close();}
}

export async function confirmedOriginalSlug(slots,ip,mac,id,version) {
  const receipt=await slots.confirmedOriginal(ip,mac,id,version);
  if (!receipt) return;
  const manifest=await boundedFile(new URL('manifest.json',ORIGINALS),65536);
  if (hash(manifest)!==ORIGINALS_DIGEST) return;
  return JSON.parse(manifest).animations.find(row=>row.sha256===receipt.sha256 && originalSceneId(row.slug)===receipt.sceneId)?.slug;
}
async function bundledOriginal(slug,root) {
  try {
    const manifest=await boundedFile(new URL('manifest.json',root),65536);
    if(hash(manifest)!==ORIGINALS_DIGEST) throw Error();
    const row=JSON.parse(manifest).animations.find(r=>r.slug===slug);
    if(!row) fail(404,'not_found','Unknown Lumatess Original.');
    const data=await boundedFile(new URL(`${slug}/animation.bin`,root),4096);
    if(data.length!==row.bytes || hash(data)!==row.sha256) throw Error();
    return {row,data,sceneId:originalSceneId(slug)};
  } catch(e) {if(e instanceof PlayError) throw e; fail(503,'originals_integrity','The bundled Lumatess Original failed verification. Nothing sent.');}
}

// Live exclusion is independent of persistent receipts. Separate player instances
// in this controller must not interleave selections/chunks for the same Tittle.
const activePlayback=new Set();
export function createPlayer({pack=PACK, originals=ORIGINALS, bindings=process.env.LUMATESS_STUDIO_SCENE_BINDINGS, exchange=tcpExchange, library, slots, verifyNeighbor=verifyCubeNeighbor}={}) {
  let busy=false; const known=new Set();
  // A single volatile, one-use permit for the last checked selection. It is not
  // a durable content receipt. A new gallery command supersedes it.
  let permit=null;
  return async function(body,live=()=>true) {
    validateRequest(body);
    notePlaybackRequest(body);
    const target=body.ip;
    if(busy || activePlayback.has(target)) fail(409,'busy','Another Lumatess device playback is in progress.');
    busy=true;activePlayback.add(target);
    try {
      const restoring=body.resumeTicket!==undefined;
      if(restoring && (!permit || permit.ticket!==body.resumeTicket || permit.ip!==target || permit.slug!==body.originalSlug))
        fail(409,'unverified_cache','On unavailable. Select the animation again.');
      const operation=restoring?permit.operation:body.brightnessKey;
      permit=null; // Consume before any I/O, including failure and cancellation.
      const rows=await inventory(pack);
      let plan;
      async function managedPlan(request,beforeSelect,originalSlug) {
        if(!slots) fail(503,'library_unavailable','The server slot manager is unavailable. Nothing sent.');
        const published=originalSlug ? originalVersions[originalSlug] : undefined;
        const prepare=()=>slots.prepare(request,rows,bindings===''?undefined:bindings,originalSlug,published);
        const managed=await prepare();
        if (originalSlug) noteOriginalSlot(managed.id,managed.version);
        const adjust=operation!==undefined;
        const eligible=slot=>adjust ? slot.previousKey===operation && (!restoring || !slot.known) : slot.known;
        if(body.cacheOnly && !eligible(managed)) fail(409,'unverified_cache','No confirmed slot for this animation. Nothing sent.');
        return {id:managed.id,version:managed.version,managed,adjust,restoring,live,beforeSelect:async()=>{
          if(beforeSelect) await beforeSelect();
          if(!await verifyNeighbor(body.ip,managed.macAddress)) fail(409,'cube_identity','Cannot verify this Tittle’s address. No selection or upload sent. Open Settings → Probe and select.');
          if(body.cacheOnly){
            // A selecting command cannot overwrite storage. Recheck ownership after
            // preflight, but never open a pending upload transaction for a resume.
            const fresh=await prepare();
            if(!eligible(fresh) || fresh.id!==managed.id || fresh.version!==managed.version || fresh.macAddress!==managed.macAddress)
              fail(409,'unverified_cache','Animation slot changed. Nothing selected.');
          }else await managed.begin();
        }};
      }
      if (Object.hasOwn(body,'id')) {
        const row=rows.get(body.id);if(!row) fail(404,'not_found','Unknown Factory animation.');
        const original=await factoryOriginal(row,pack);
        const frames=row.groupId===3;
        plan={id:row.id,version:row.version,frameCount:row.frameCount,timeInterval:Math.min(255,row.timeInterval),
          kind:frames?'factory-frames':'factory-binary',sha256:row.sha256,data:frames?encodeFrames(original,row.frameCount):original};
      } else if (body.originalSlug) {
        const {row,data,sceneId}=await bundledOriginal(body.originalSlug,originals);
        const req={ip:body.ip,sceneId,title:row.title,revision:row.sha256,sha256:row.sha256};
        plan={...await managedPlan(req,undefined,body.originalSlug),kind:'scene',frameCount:1,timeInterval:255,sha256:row.sha256,data};
      } else if (body.sceneId) {
        if (!library || !slots) fail(503,'library_unavailable','The server library is unavailable. Nothing sent.');
        async function current() {
          const scene=await library.get(body.sceneId);
          if(!scene) fail(404,'not_found','Saved animation not found.');
          if(scene.revision!==body.revision) fail(409,'stale_scene','This saved animation changed. Reopen it before playing.');
          return scene;
        }
        const scene=await current();
        let data;try {data=buildScene(scene.source,{allowProgram:false});}catch{fail(422,'invalid_scene','Scene is not eligible for device playback.');}
        const sha256=hash(data);
        // Old approvals remain exact-digest only. They never seed the managed pool.
        let legacy;
        try {legacy=resolveBinding(bindings,body.ip,sha256,rows);}catch(e){if(e.code!=='scene_unbound') throw e;}
        if (legacy && !Object.hasOwn(body,'replacement')) {
          plan={id:legacy.id,version:legacy.version,beforeSelect:current};
        } else {
          plan=await managedPlan({...body,title:scene.title,sha256},current);
        }
        Object.assign(plan,{kind:'scene',frameCount:1,timeInterval:255,sha256,data});
      } else {
        let data;try {data=buildScene(body.source,{allowProgram:false});} catch {fail(422,'invalid_scene','Scene is not eligible for device playback.');}
        const sha256=hash(data), {id,version}=resolveBinding(bindings,body.ip,sha256,rows);
        plan={kind:'scene',id,version,frameCount:1,timeInterval:255,sha256,data};
      }
      if(slots && plan.kind==='scene' && !plan.managed) await slots.checkLegacy(body.ip,rows,bindings);
      const result=await transmit(body.ip,{...plan,brightness:body.brightness ?? 180,cacheOnly:body.cacheOnly===true},exchange,known);
      if(plan.adjust && result.cacheUnverified===true && live()){
        permit={ticket:randomUUID(),ip:target,slug:body.originalSlug,operation};
        result.resumeTicket=permit.ticket;
      }
      notePlaybackResult(result);
      if(plan.managed && !body.cacheOnly) {
        try {
          if(result.cacheUnverified) await plan.managed.reserveCache();
          else await plan.managed.complete();
        } catch {fail(503,'receipt_failed','The device acknowledged playback, but Lumatess could not confirm its receipt on disk. Do not retry automatically.');}
      }
      if(body.originalSlug && !body.cacheOnly && plan.managed.brightnessKey)
        result.brightnessKey=plan.managed.brightnessKey;
      return body.originalSlug ? {...result,originalSlug:body.originalSlug} : result;
    } catch(e) {
      if(body.sceneId && e.code==='scene_unbound') throw Object.assign(new PlayError(409,'replacement_required','The owner must designate a replaceable slot for this device. No device command was sent.'),{choices:[]});
      // The library/slot modules use typed operational errors; do not expose filesystem diagnostics.
      if (!(e instanceof PlayError) && Number.isInteger(e.status) && e.status>=400 && e.status<=599) {
        const safe=new PlayError(e.status,typeof e.code==='string'?e.code:'library_error',e.message);
        if(safe.code==='replacement_required') safe.choices=e.choices;
        throw safe;
      }
      throw e;
    } finally {activePlayback.delete(target);busy=false;}
  };
}
const play=createPlayer();
