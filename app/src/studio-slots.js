import fs from 'node:fs/promises';
import path from 'node:path';
import {isIPv4} from 'node:net';
import {resolveCubeNeighbor} from './studio-neighbor.js';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';

function fail(status,code,message,extra) {
  throw Object.assign(new Error(message),{status,code},extra);
}
const validMac=v=>typeof v==='string' && v.length===17 && /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(v) &&
  v!=='00:00:00:00:00:00' && !(parseInt(v.slice(0,2),16)&1);
const integer=(x,min,max)=>Number.isSafeInteger(x) && x>=min && x<=max;
const validIp=v=>typeof v==='string' && isIPv4(v) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(v);
const validId=v=>integer(v,1,0xffffffff);
const digest=v=>typeof v==='string' && v.length===64 && /^[0-9a-f]+$/.test(v);
const uuid=v=>typeof v==='string' && v.length===36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const text=(v,n)=>typeof v==='string' && v.trim().length>0 && v.length<=n && !/[\x00-\x1f\x7f]/.test(v);
const validScene=r=>uuid(r.sceneId) && text(r.title,256) && digest(r.sha256) &&
  (integer(r.revision,0,Number.MAX_SAFE_INTEGER) || text(r.revision,256));
const key=r=>`${r.ip}:${r.id}`;
// Stable per-title lanes; do not reorder or recycle the assignments. Additional banks
// are only for conflicts observed in the trusted catalog, configuration or receipts.
const originals=['magnetic-sand','spiral-comet','prism-tide','neon-relay','snow-globe-at-midnight',null,null,null, /* retired IDs: never reuse */ 'pocket-loom','lighthouse-keeper','droplight'];
const originalBase=0x4c4f0001;
export function originalSceneId(slug) {
  // Content-independent v8 UUID, disjoint from editable v4 scenes.
  const h=createHash('sha256').update('lumatess/originals/'+slug).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-8${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
// The digest on an unverified row describes the request, NOT the stored bytes.
// Only automatic Original lanes can be reserved this way; never a user slot.
function automaticOriginal(r) {
  const offset=r.id-originalBase;
  const slug=originals[offset%256];
  return offset>=0 && offset<256*256 && !!slug && r.baseVersion===0 &&
    r.sceneId===originalSceneId(slug) && r.revision===r.sha256;
}
function pendingError() {
  fail(409,'slot_pending','A previous transfer is unresolved. Save the logs, quit Lumatess and request an offline receipt check. Do not retry or clear app data.');
}
function originalSlot(slug,request,macAddress,slots,legacy,factory,entries){
  const lane=typeof slug==='string'?originals.indexOf(slug):-1,{ip,sceneId,title}=request;
  if(lane<0 || !validMac(macAddress)) fail(409,'cube_identity','Cannot identify this Tittle. Nothing sent. Open Settings → Probe and select.');
  if([...slots,...entries].some(s=>(s.ip===ip)!==(s.macAddress===macAddress))) fail(409,'authority_changed','Device identity changed. No animation was sent.');
  const own=entries.find(r=>r.ip===ip && r.sceneId===sceneId);
  if(own && slots.some(s=>key(s)===key(own))) return slots.filter(s=>key(s)===key(own)); // Earlier owner-approved install.
  const occupied=new Set([...slots,...legacy,...entries.filter(r=>r!==own)].filter(s=>s.ip===ip).map(s=>s.id));
  for(let bank=0;bank<256;bank++){
    const id=originalBase+lane+256*bank;
    if((own && id!==own.id) || factory.has(id) || occupied.has(id)) continue;
    return [{ip,macAddress,id,version:0,available:true,label:title}];
  }
  fail(409,'original_id_conflict','No conflict-free ID available for this Original. No animation was sent.');
}
function fields(v,keys) {
  return v!==null && typeof v==='object' && !Array.isArray(v) && Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
}
function configList(raw,code) {
  if(raw===undefined) return [];
  if(typeof raw==='string' && raw.length<=128*1024) try {
    const list=JSON.parse(raw); if(Array.isArray(list) && list.length<=256) return list;
  } catch { /* report a sanitized configuration error */ }
  fail(503,code,'Malformed slot configuration.');
}
function authority(pool,rawLegacy,factoryRows,entries) {
  if(!(factoryRows instanceof Map) || [...factoryRows].some(([id,row])=>!validId(id) || row?.id!==id))
    fail(503,'factory_integrity','Missing or malformed verified factory inventory.');
  const slots=configList(pool,'invalid_pool'),legacy=configList(rawLegacy,'invalid_bindings');
  const ids=new Set(),pins=new Map(),ips=new Map();
  for(const s of slots) {
    if(!fields(s,['ip','macAddress','id','version','available','label']) || !validIp(s.ip) || !validMac(s.macAddress) ||
      !validId(s.id) || factoryRows.has(s.id) || typeof s.available!=='boolean' || !integer(s.version,s.available?0:1,255) ||
      !text(s.label,256) || ids.has(key(s)) || pins.has(s.ip) && pins.get(s.ip)!==s.macAddress || ips.has(s.macAddress) && ips.get(s.macAddress)!==s.ip)
      fail(503,'invalid_pool','Invalid, conflicting or reserved managed slot configuration.');
    ids.add(key(s));pins.set(s.ip,s.macAddress);ips.set(s.macAddress,s.ip);
  }
  for(const r of entries) ids.add(key(r)); // Retiring a pool row does not retire its receipt.
  const hashes=new Set();
  for(const b of legacy) {
    if(!fields(b,['ip','id','version','sha256']) || !validIp(b.ip) || !validId(b.id) || !integer(b.version,1,255) || !digest(b.sha256) ||
      ids.has(key(b)) || factoryRows.has(b.id) || hashes.has(`${b.ip}:${b.sha256}`))
      fail(503,'invalid_bindings','Invalid or conflicting legacy bindings.');
    ids.add(key(b));hashes.add(`${b.ip}:${b.sha256}`);
  }
  return slots;
}
function selectSlot({slots,entries,request,secret,published,cacheable=()=>false}) {
  const {ip,sceneId,title,sha256,revision,replacement}=request;
  const authorized=slots.filter(s=>s.ip===ip);
  for(const s of authorized) for(const r of entries) {
    if(r.ip===ip && r.macAddress!==s.macAddress || r.macAddress===s.macAddress && r.ip!==ip ||
       key(r)===key(s) && r.baseVersion!==s.version)
      fail(409,'authority_changed','Slot identity or version changed; reconcile before use.');
  }
  // An interrupted bundled transfer is history, not a live lock. Only a new
  // explicit selection can elicit a request to start again at packet zero.
  if(entries.some(r=>r.ip===ip && r.state==='pending' && !cacheable(r))) pendingError();
  if(entries.some(r=>r.ip===ip && r.state==='unverified' && r.sceneId===sceneId && !cacheable(r)))
    fail(409,'unverified_slot','This animation is reserved because its stored copy could not be verified. Choose a different animation.');
  const candidates=authorized.map(slot=>({slot,old:entries.find(r=>key(r)===key(slot))}));
  const owner=entries.find(r=>r.ip===ip && r.sceneId===sceneId);
  const own=candidates.find(c=>c.old && c.old===owner);
  if(owner && !own) fail(409,'authority_changed','This scene’s managed slot is no longer approved.');
  const free=candidates.find(c=>!c.old && c.slot.available && c.slot.version<255);
  const options=candidates.filter(c=>c.old?.state!=='unverified' && (c.old?.version??c.slot.version)<255 && (c.old || !c.slot.available));
  const ttl=5*60*1000;
  const token=(c,expires)=>expires+'.'+createHmac('sha256',secret)
    .update(JSON.stringify([ip,sceneId,title,sha256,revision,c.slot,c.old??null,expires])).digest('base64url');
  let pick=own??free,expires;
  if(replacement!==undefined) {
    const match=typeof replacement==='string' && /^(\d{13})\.[A-Za-z0-9_-]{43}$/.exec(replacement);
    expires=match?Number(match[1]):0;
    pick=!pick && expires>Date.now() && expires<=Date.now()+ttl && options.find(c=>token(c,expires)===replacement);
    if(!pick) fail(409,'stale_replacement','That replacement choice is stale. Request fresh choices.');
  }
  if(!pick && options.length) {
    expires=Date.now()+ttl;
    const labels=options.map(c=>c.old?.title??c.slot.label);
    const choices=options.map((c,i)=>({label:labels.indexOf(labels[i])!==labels.lastIndexOf(labels[i]) ?
      `${labels[i]} (${c.slot.label})` : labels[i],token:token(c,expires)}));
    if(new Set(choices.map(o=>o.label)).size!==choices.length)
      fail(503,'ambiguous_labels','Assign distinct administrator slot labels before replacement.');
    fail(409,'replacement_required','Choose which named slot to replace.',{choices});
  }
  if(!pick) fail(409,'scene_unbound','No approved slot is available on this device.');
  const {slot,old}=pick;
  const known=Boolean(old && old.sceneId===sceneId && old.sha256===sha256 && old.state==='confirmed' &&
    (published===undefined || old.version===published));
  const version=published ?? ((old?.version??slot.version)+(known?0:1));
  const samePayload=old && cacheable(old) && old.sceneId===sceneId && old.sha256===sha256;
  if(published!==undefined && (version<=slot.version || (old?.version===version && !known && !samePayload)))
    fail(409,'authority_changed','This animation version conflicts with an existing record. Nothing sent.');
  if(version>255) fail(409,'version_exhausted','Slot version exhausted; no version wrap is allowed.');
  return {slot,known,version};
}

const storeError=()=>fail(503,'invalid_ledger','Lumatess could not validate the animation records. Save the logs, quit Lumatess and request a receipt check. Do not clear app data.');
const conflict=()=>fail(409,'stale_plan','Slot state changed. Prepare a fresh plan.');
const checksum=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const receiptFields=['ip','macAddress','id','baseVersion','version','sceneId','title','sha256','revision','operation','state'];
export function validateLedger(doc) {
  if(!fields(doc,['schema','entries','checksum']) || doc.schema!==1 || !Array.isArray(doc.entries) ||
    !doc.entries.length || doc.entries.length>4096 || checksum(doc.entries)!==doc.checksum) storeError();
  const ids=new Set(), owners=new Set(),operations=new Set(),ips=new Map(),pins=new Map();
  for(const r of doc.entries) {
    if(!fields(r,receiptFields) || !validIp(r.ip) || !validMac(r.macAddress) || !validId(r.id) || !validScene(r) ||
      !integer(r.baseVersion,0,254) || !integer(r.version,r.baseVersion+1,255) || !uuid(r.operation) ||
      (!['pending','confirmed'].includes(r.state) && !(r.state==='unverified' && automaticOriginal(r))) ||
      ids.has(key(r)) || owners.has(`${r.ip}:${r.sceneId}`) ||
      operations.has(r.operation) || pins.has(r.ip) && pins.get(r.ip)!==r.macAddress || ips.has(r.macAddress) && ips.get(r.macAddress)!==r.ip) storeError();
    ids.add(key(r));owners.add(`${r.ip}:${r.sceneId}`);operations.add(r.operation);pins.set(r.ip,r.macAddress);ips.set(r.macAddress,r.ip);
  }
}
async function flush(file,mode) {
  const handle=await fs.open(file,mode);try {await handle.sync();} finally {await handle.close();}
}
const flushDir=async d=>{if(process.platform!=='win32') await flush(d,'r');};
// Local persistent filesystem, one Studio server/configuration per data directory.
// All writers must honor the lock. Never remove/restore the ledger, bypass a
// managed-slot receipt, or reclaim a leftover lock online. A fresh data
// directory cannot distinguish a lost ledger from a genuinely new installation.
function ledger(dataDir) {
  const dir=path.join(dataDir,'studio-slots'),file=path.join(dir,'ledger.json');
  const lock=path.join(dataDir,'.studio-slots.lock');
  async function load() {
    try {
      try {if(!(await fs.lstat(dir)).isDirectory()) storeError();}
      catch(e) {if(e.code==='ENOENT') return {raw:null,entries:[]}; throw e;}
      const st=await fs.lstat(file);if(!st.isFile() || st.size>4*1024*1024) storeError();
      const raw=new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(file));
      const doc=JSON.parse(raw);validateLedger(doc);return {raw,entries:doc.entries};
    } catch {storeError();}
  }
  async function save(entries,first) {
    const doc={schema:1,entries,checksum:checksum(entries)};validateLedger(doc);
    const body=JSON.stringify(doc);if(Buffer.byteLength(body)>4*1024*1024) storeError();
    if(first) {await fs.mkdir(dir,{mode:0o700});await flushDir(dataDir);}
    const temp=path.join(dir,randomUUID()+'.tmp');
    const f=await fs.open(temp,'wx',0o600);
    try {
      try {await f.writeFile(body);await f.sync();} finally {await f.close();}
      await fs.rename(temp,file);await flush(file,'r+');await flushDir(dir);
    } finally {await fs.rm(temp,{force:true});}
  }
  async function mutate(fn) {
    try {
      await fs.mkdir(dataDir,{recursive:true,mode:0o700});
      try {await fs.mkdir(lock,{mode:0o700});}
      catch(e) {if(e.code==='EEXIST') fail(409,'slot_busy','Slot ledger locked. Do not retry a device operation.');throw e;}
      try {
        const snap=await load();await save(fn(snap),snap.raw===null);
      } finally {await fs.rmdir(lock);}
    } catch(e) {if(e.status) throw e;storeError();}
  }
  return {load,mutate};
}

export function createSlotManager(dataDir,options={}) {
  // A manager restart invalidates every outstanding choice without storing tokens.
  const secret=randomBytes(32),store=ledger(dataDir);
  const poolConfig=()=>options.pool===undefined?process.env.LUMATESS_STUDIO_SLOT_POOL:options.pool;
  return {async confirmedOriginal(ip,mac,id,version) {
    // Diagnostic read only: never resolve a neighbor or allocate a slot here.
    if (!validIp(ip) || !validMac(mac) || !validId(id) || !integer(version,1,255)) return;
    const {entries}=await store.load();
    const hit=entries.find(r=>r.ip===ip && r.macAddress===mac && r.id===id && r.version===version &&
      r.state==='confirmed' && r.revision===r.sha256 && r.sceneId[14]==='8');
    if (hit) return {sceneId:hit.sceneId,sha256:hit.sha256};
  },async checkLegacy(ip,factoryRows,legacyBindings) {
    const {entries}=await store.load();
    authority(poolConfig(),legacyBindings,factoryRows,entries);
    if(entries.some(r=>r.ip===ip && r.state==='pending')) pendingError();
  },async prepare(input,factoryRows,legacyBindings,originalSlug,published) {
    const request={...input};
    const keys=['ip','sceneId','title','sha256','revision'];
    if(!(fields(request,keys) || fields(request,[...keys,'replacement'])) || !validIp(request.ip) || !validScene(request))
      fail(400,'invalid_request','Invalid managed scene identity.');
    const auto=originalSlug!==undefined;
    if(auto ? !integer(published,1,255) : published!==undefined)
      fail(409,'authority_changed','No valid published version for this animation. Nothing sent.');
    if(auto && Object.hasOwn(request,'replacement')) fail(400,'invalid_request','Originals never request a replacement slot.');
    const mac=auto?await (options.resolveMac??resolveCubeNeighbor)(request.ip):null;
    const getSlots=entries=>{
      const slots=authority(poolConfig(),legacyBindings,factoryRows,entries);
      return auto?originalSlot(originalSlug,request,mac,slots,configList(legacyBindings,'invalid_bindings'),factoryRows,entries):slots;
    };
    const snapshot=await store.load(),slots=getSlots(snapshot.entries);
    // Do not relax custom slots or operator-assigned pools, even for an Original.
    const automatic=auto && request.sceneId===originalSceneId(originalSlug) && request.sha256===request.revision;
    const cacheable=row=>automatic && automaticOriginal(row) && !factoryRows.has(row.id) &&
      !configList(poolConfig(),'invalid_pool').some(s=>key(s)===key(row));
    const {slot,known,version}=selectSlot({slots,entries:snapshot.entries,request,secret,published,cacheable});
    const {ip,id,macAddress}=slot,{sceneId,title,sha256,revision}=request;
    const record={ip,macAddress,id,baseVersion:slot.version,version,sceneId,title,sha256,revision,operation:randomUUID(),state:'pending'};
    // Bind interactive brightness to the last exact Original operation. A key
    // never proves payload contents or authorizes a general cache-only resume.
    const previous=snapshot.entries.find(r=>key(r)===key(record) && r.macAddress===macAddress &&
      r.sceneId===sceneId && r.sha256===sha256 && r.version===version && r.state!=='pending' && cacheable(r));
    let phase='prepared';
    async function finish(state) {
      if(phase!=='pending') conflict();phase='finishing';
      await store.mutate(snap=>{
        const rows=getSlots(snap.entries);
        if(!rows.some(r=>JSON.stringify(r)===JSON.stringify(slot))) conflict();
        const pending=snap.entries.find(r=>key(r)===key(record));
        if(JSON.stringify(pending)!==JSON.stringify(record)) conflict();
        return snap.entries.map(r=>r===pending?{...r,state}:r);
      });
      phase=state;
    }
    return Object.freeze({id,version,known,macAddress,
      brightnessKey:cacheable(record)?record.operation:undefined, previousKey:previous?.operation,
      async begin(){
      if(phase!=='prepared') conflict();phase='starting';
      await store.mutate(snap=>{
        if(snap.raw!==snapshot.raw) conflict();
        const current=selectSlot({slots:getSlots(snap.entries),entries:snap.entries,request,secret,published,cacheable});
        if(JSON.stringify(current.slot)!==JSON.stringify(slot) || current.version!==version || current.known!==known) conflict();
        return snap.entries.filter(r=>key(r)!==key(record)).concat(record);
      });
      phase='pending';
    },
      complete:()=>finish('confirmed'),
      reserveCache:!known && cacheable(record) ? ()=>finish('unverified') : undefined
    });
  }};
}
