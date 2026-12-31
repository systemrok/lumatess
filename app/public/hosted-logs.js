import {pageEnvironment,observePage,weatherLookupFields,operationFields,operationTag,matchingPlayback,playbackDetail,playbackRequest,probeIdentity,acknowledgement,modeFieldLabels,dismissLogsOnBackdrop,validatedProbeReply,devicePostOperations,receiveOptions,receivedReplyRow,logHistory} from './mode-log-fields.js';
// Hosted console: history is scoped to this page, never a shared server log.
const LIMIT = 10000;
const clean = value => typeof value === 'string' ? value.replace(/[\p{C}\p{Zl}\p{Zp}|]/gu, ' ').slice(0,128) : '';
function localTime(time) {
  const d = new Date(time), pad = (n, width=2) => String(n).padStart(width,'0');
  if (!Number.isFinite(d.getTime())) return '';
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(),3)}`;
}
function inventoryLine(e, app) {
  const t = localTime(e?.time);
  if (!t) return '';
  if (e.operation === 'Startup') return `${t} | Startup | ${app} ${clean(e.version)} (build ${e.build}) | ${clean(e.platform)} ${clean(e.os)} ${clean(e.arch)} | Node ${clean(e.node)}${e.electron ? ' | Electron '+clean(e.electron) : ''}`;
  if (e.operation === 'Interface') return `${t} | Interface | ${clean(e.interface)} | ${clean(e.family)} ${clean(e.address)}${e.internal === true ? ' (internal)' : ''}`;
  if (e.operation === 'Interfaces') return `${t} | Interfaces | ${clean(e.outcome)}`;
  return '';
}

const steps = new Set(['status','current mode','device info','command','broadcast','callback','playback','mode exchange']);
const outcomes = new Set(['requested','HTTP result','write attempt','received','socket error','timeout',
  'Unrecognized or incomplete mode reply','Cube replied; current mode not reported','Validated short mode reply',
  ...['Lamp','Lamp (off)','Clock','Music','Mood lighting','Animation','Paint'].map(s=>'Current mode: '+s)]);
const count = n => Number.isSafeInteger(n) && n>=0;
function eventRow(e,operation,reply,tag,label,identity) {
  if (!e || e.operation!==operation || !['send','receive','timeout','error','local'].includes(e.direction) || !outcomes.has(e.outcome)) return;
  const t=localTime(e.time);
  if (!t) return;
  const ip=typeof e.peer==='string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(e.peer) && e.peer.split('.').every(n=>+n<=255) ? e.peer : '';
  const text=[t,...operationFields(tag,label,[e.direction.toUpperCase(),operation]),steps.has(e.step) && e.step,
    ['UDP','TCP'].includes(e.protocol) && e.protocol,ip && (Number.isInteger(e.port) && e.port>0 && e.port<=65535 ? `${ip}:${e.port}` : ip),
    /^\d{1,3}\.\d{1,3}$/.test(e.firmware) && `firmware ${e.firmware}`,count(e.bytes) && `${e.bytes} B`,e.outcome,...modeFieldLabels(e),
    (count(e.code) || (typeof e.code==='string' && /^E[A-Z0-9]{1,20}$/.test(e.code))) && String(e.code),
    e.outcome==='HTTP result' && label && matchingPlayback(operation,identity,e.playback)===label && acknowledgement(e.playbackOutcome,operation),
    typeof e.prefixMatched==='boolean' && `70 05 prefix: ${e.prefixMatched?'yes':'no'}`,
    typeof e.endsCRLF==='boolean' && `ends in CRLF: ${e.endsCRLF?'yes':'no'}`].filter(Boolean).join(' | ');
  // Older servers include only the parser-validated probe frame in a typed event.
  const hex=reply && operation==='Probe' && e.step==='current mode' && e.direction==='local' &&
    validatedProbeReply(e.replyHex);
  return {text,hex};
}
async function diagnosticBody(response) {
  try { return await response.clone().json(); }
  catch { return undefined; } // Keep only the request identity and HTTP status.
}
export async function installHostedLogs(doc) {
  const win = doc.defaultView;
  if (win.location.origin !== doc.documentElement.dataset.hostedLogOrigin) return;
  const res = await win.fetch('api/logs/startup',{mode:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3000)});
  if (!res.ok) return;
  const data = await res.json();
  if (data?.app !== 'Lumatess' || !Number.isSafeInteger(data.build) || typeof data.version !== 'string' || !Array.isArray(data.startup) || !Number.isSafeInteger(data.capacity) || data.capacity <= 0) return;
  const pinned = data.startup.slice(0,LIMIT).map(e => inventoryLine(e,data.app)).filter(Boolean);
  if (!pinned.length) return;
  const start=data.startup[0];
  if (start?.operation==='Startup' && localTime(start.time)) {
    pinned[0]=`${localTime(start.time)} | Startup | Lumatess Web v${data.version} (build ${data.build})`;
    const environment=pageEnvironment(win).lines('Web',start.environment);
    pinned.splice(1,0,...environment);
  }
  const node = (parent, tag, text='') => {const n=doc.createElement(tag); n.textContent=text; parent.append(n); return n;};
  const btn = (parent, text, click) => {const b=node(parent,'button',text); b.type='button'; b.addEventListener('click',click); return b;};
  const root = doc.getElementById('device');
  const bar = node(root,'div'); bar.className='action-row';
  const open = btn(bar,'Logs',()=>{copy.textContent='Copy log'; render(); dialog.showModal();});
  open.setAttribute('aria-haspopup','dialog');
  const dialog = node(root,'dialog'); dialog.className='tool-card'; dialog.setAttribute('aria-label','Logs');
  dismissLogsOnBackdrop(dialog);
  dialog.style.cssText='box-sizing:border-box;width:min(80rem,96vw);max-width:96vw;max-height:94vh';
  node(dialog,'h2','Logs');
  const enabled=false;

  let discarded=0, serial=0;
  const rows=logHistory(Math.max(0,Math.min(LIMIT,data.capacity)-pinned.length));
  const field=node(dialog,'textarea'); field.readOnly=true; field.setAttribute('aria-label','Log entries');
  field.style.cssText='box-sizing:border-box;width:100%;height:min(60vh,40rem);font-family:ui-monospace,monospace;resize:vertical';
  function render() {
    const lines=pinned.slice();
    if (discarded+rows.omitted) lines.push(`Earlier events omitted: ${discarded+rows.omitted}`);
    for (const r of rows) {
      const hex=validatedProbeReply(r.hex);
      lines.push(r.text+(hex ? ' | Reply: '+hex.match(/../g).join(' ') : ''));
    }
    field.value=lines.join('\n');
  }
  const actions=node(dialog,'div'); actions.className='action-row';
  const copy=btn(actions,'Copy log',async()=>{
    field.focus({preventScroll:true}); field.select();
    try {
      if (!doc.execCommand('copy')) await win.navigator.clipboard.writeText(field.value);
      copy.textContent='Copied'; copy.focus({preventScroll:true});
    } catch { copy.textContent='Copy unavailable — use Ctrl+C or ⌘C'; }
  });

  btn(actions,'Close',()=>dialog.close());
  dialog.addEventListener('close',()=>{field.value='';});

  observePage(doc,fields=>{
    rows.append({text:[localTime(Date.now()),...fields].join(' | ')});
    if(dialog.open)render();
  });
  const urls=new Map(Object.entries(devicePostOperations).map(([route,op])=>[new URL('api/'+route,win.location.href).href,op]));
  const current=new URL('api/studio/weather/current',win.location.href);
  function recordWeather(response,tag){
    const fields=weatherLookupFields(response);
    if(!fields.length)return;
    rows.append({text:[localTime(Date.now()),...operationFields(tag,null,fields)].join(' | ')});
    if(dialog.open)render();
  }
  const fetch=win.fetch.bind(win);
  win.fetch=async function(input,init) {
    // Only allowlisted playback fields can enter the request-local identity.
    const request=input instanceof Request ? input : null;
    let op;
    const method=(init?.method ?? request?.method ?? 'GET').toUpperCase();
    if(method==='GET'){
      let url;
      try{url=new URL(request?.url ?? input,doc.baseURI);}catch{return fetch(input,init);}
      const response=await fetch(input,init);
      if(url.origin===current.origin && url.pathname===current.pathname)recordWeather(response);
      return response;
    }
    if (method==='POST') {
      try { op=urls.get(new URL(request?.url ?? input,doc.baseURI).href); } catch { /* Delegate validation to fetch. */ }
    }
    if (!op) return fetch(input,init);
    const tag=operationTag(++serial), identity=playbackRequest(op,init?.body);
    const reply=op==='Probe' && enabled;
    const options=enabled ? receiveOptions(input,init) : {...init,headers:new Headers(init?.headers ?? request?.headers),redirect:'error'};
    options.headers.set('X-Lumatess-Log',reply?'reply':'events');
    let response;
    try {response=await fetch(input,options);}
    catch (error) {
      rows.append({text:[localTime(Date.now()),...operationFields(tag,playbackDetail(op,identity),['HTTP error',op,'No result'])].filter(Boolean).join(' | ')});
      if (dialog.open) render();
      throw error;
    }
    if(op==='Weather')recordWeather(response,tag);
    // Leave the original response and all control success/failure logic untouched.
    diagnosticBody(response).then(body=>{
      const allowed=enabled, log=body?.networkLog;
      const events=Array.isArray(log?.events) ? log.events : [];
      const reported=events.find(e=>e?.operation===op && e.playback)?.playback ?? probeIdentity(events.find(e=>probeIdentity(e)));
      const label=playbackDetail(op,identity,reported);
      if (events.length) {
        if (count(log.discarded)) discarded+=log.discarded;
        const legacy=allowed && reply && !Object.hasOwn(body,'receivedReplies');
        for (const event of events) rows.append(eventRow(event,op,legacy,tag,label,identity));
      } else if (identity || body===undefined) {
        const status=count(response.status) && response.status<=599 ? response.status : 'Unknown status';
        rows.append({text:[localTime(Date.now()),...operationFields(tag,label,[response.ok?'HTTP result':'HTTP error',op,status])].join(' | ')});
      }
      if (allowed) rows.append(receivedReplyRow(body?.receivedReplies,[localTime(Date.now()),...operationFields(tag,label,['RECEIVE',op])].filter(Boolean).join(' | ')));
      if (dialog.open) render();
    }).catch(()=>{});
    return response;
  };
  return {picker(outcome,name,address) {
    const text=[localTime(Date.now()),'LOCAL','Discover','Network interface',outcome,clean(name),clean(address)].filter(Boolean).join(' | ');
    rows.append({text});
    if (dialog.open) render();
  }};
}
