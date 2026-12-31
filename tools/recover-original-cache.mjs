// Offline operator tool only. Do not import in the server or expose over HTTP.
// Close every writer. Use the original Windows log and the local date of selection.
// node tools/recover-original-cache.mjs DATA_DIR LOG YYYY-MM-DD [--apply-offline APPROVAL]
// A log is operator evidence, not authentication. Verify the machine, MAC and operation
// before approval. Only use the updated reader afterwards: RC10 rejects the new state.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {validateLedger} from '../app/src/studio-slots.js';

const hash=b=>createHash('sha256').update(b).digest('hex');
function requireMatch(ok,reason) {if(!ok)throw new Error(reason);}
async function read(file) {
  const st=await fs.lstat(file);
  requireMatch(st.isFile() && st.nlink===1 && st.size>0 && st.size<=4194304,'Expected a bounded regular file.');
  const bytes=await fs.readFile(file);
  requireMatch(bytes.length===st.size,'File changed during review.');
  return {bytes,mtime:Math.floor(st.mtimeMs),text:new TextDecoder('utf-8',{fatal:true}).decode(bytes)};
}
function checkLog(log,date,row,mtime) {
  const lines=log.trim().split(/\r?\n/);
  const startup=' | Startup | ';
  requireMatch(lines.filter(l=>l.includes(startup)).length===1 &&
    lines[0].slice(12).startsWith(startup+'Lumatess 1.0.0-beta.3.rc.10 (build 64) | win32 '),'Need one complete RC10/64 Windows log.');
  const title=` | Animation | ${row.title} | ID: ${row.id} | v${row.version} | `;
  const matches=lines.filter(l=>l.endsWith(title+'LOCAL | requested'));
  requireMatch(matches.length===1,'Missing or ambiguous selection.');
  const action=matches[0].split(' | ')[1];
  requireMatch(/^#\d{4}$/.test(action),'Invalid operation.');
  const tcp=` | playback | TCP | ${row.ip}:9999 | `;
  const expected=['LOCAL | requested',`SEND${tcp}5 B | write attempt`,null,
    `SEND${tcp}18 B | write attempt`,`RECEIVE${tcp}6 B | received`,'LOCAL | HTTP result | 409'];
  const i=lines.indexOf(matches[0]);
  // RC10/64: this exact post-selection 409 path requires a recognized cache ACK.
  // Reject interleaving, additional packets, partial reads and all uploads.
  requireMatch(lines.filter(l=>l.includes(` | ${action} | `)).length===expected.length,'Incomplete or extra traffic.');
  const times=expected.map((suffix,k)=>{
    const line=lines[i+k]??'',tail=line.slice(12),prefix=` | ${action}${title}`;
    const allowed=suffix?[suffix]:[27,29].map(n=>`RECEIVE${tcp}${n} B | received`);
    requireMatch(allowed.some(s=>tail===prefix+s),'Not a completed unverified cache selection.');
    const time=line.slice(0,12);
    requireMatch(/^\d\d:\d\d:\d\d\.\d{3}$/.test(time),'Missing timestamp.');
    return Date.parse(`${date}T${time}`);
  });
  requireMatch(times.every((v,j)=>Number.isFinite(v) && (!j || v>=times[j-1])) &&
    times[5]-times[0]<=60000 && times[2]<=mtime && mtime<=times[3],
    'Ledger write time does not match this selection. Leave it pending.');
  return action;
}
async function main(args) {
  const [data,log,date,mode,token]=args;
  requireMatch((args.length===3 || (args.length===5 && mode==='--apply-offline')) && /^\d{4}-\d{2}-\d{2}$/.test(date),
    'Usage: DATA_DIR LOG YYYY-MM-DD [--apply-offline APPROVAL]');
  requireMatch(!process.env.LUMATESS_STUDIO_SLOT_POOL && !process.env.LUMATESS_STUDIO_SCENE_BINDINGS,'Custom bindings require manual review.');
  const root=path.resolve(data),dir=path.join(root,'studio-slots'),file=path.join(dir,'ledger.json');
  const lock=path.join(root,'.studio-slots.lock');
  for(const p of [root,dir]) requireMatch((await fs.lstat(p)).isDirectory(),'Expected a real data directory.');
  if(mode) await fs.mkdir(lock);
  else requireMatch(!(await fs.readdir(root)).includes('.studio-slots.lock'),'Ledger is locked.');
  try {
    const input=await read(file),source=await read(log);
    const doc=JSON.parse(input.text);validateLedger(doc);
    const pending=doc.entries.filter(r=>r.state==='pending');
    const row=doc.entries.at(-1);
    requireMatch(pending.length===1 && pending[0]===row && row.version===1 && row.baseVersion===0,
      'Expected one final pending first-edition Original.');
    const action=checkLog(source.text,date,row,input.mtime);
    row.state='unverified';
    doc.checksum=hash(JSON.stringify(doc.entries));
    validateLedger(doc); // includes the automatic Original lane and scene identity
    const output=Buffer.from(JSON.stringify(doc));
    const approval=hash(JSON.stringify([file,hash(input.bytes),input.mtime,date,hash(source.bytes),hash(output)]));
    const summary={action,ip:row.ip,mac:row.macAddress,title:row.title,id:row.id,version:row.version,operation:row.operation};
    if(!mode) return {...summary,change:'Review only: reserve this title as unverified; no upload, retry or confirmation.',approval};
    requireMatch(token===approval,'Approval does not match current evidence.');
    const backup=path.join(root,`before-cache-recovery-${row.operation}.json`);
    const options={flag:'wx',mode:0o600,flush:true};
    await fs.writeFile(backup,input.bytes,options);
    requireMatch((await read(backup)).bytes.equals(input.bytes),'Backup mismatch.');
    const temp=path.join(dir,`${randomUUID()}.tmp`);
    await fs.writeFile(temp,output,options);
    try {
      const current=await read(file);
      requireMatch(current.mtime===input.mtime && current.bytes.equals(input.bytes) && (await read(temp)).bytes.equals(output),'Snapshot changed.');
      await fs.rename(temp,file);
    } finally {await fs.rm(temp,{force:true});}
    requireMatch((await read(file)).bytes.equals(output),'Check ledger and backup before restarting.');
    return {...summary,backup,state:'unverified'};
  } finally {if(mode)await fs.rmdir(lock);}
}
try {console.log(JSON.stringify(await main(process.argv.slice(2))));}
catch(e) {console.error('Recovery stopped:',e.code || (e instanceof SyntaxError?'Invalid JSON':e.message));process.exitCode=1;}
