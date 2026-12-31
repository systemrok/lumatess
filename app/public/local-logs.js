import * as logFields from './mode-log-fields.js';
const {pageEnvironment,observePage,networkTransitions,weatherLookupFields,operationFields,operationTag,playbackLabel,matchingPlayback,playbackRequest,acknowledgement,dismissLogsOnBackdrop,validatedProbeReply,devicePostOperations,receiveOptions,receivedReplyRow,logHistory}=logFields;

function localTime(date = new Date()) {
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

// Match only known first-party operations. Never retain the URL, query, headers,
// request/response bodies, peer inventory, exception messages or selection proofs.
const readOperations = {interfaces:'Network interfaces','studio/weather/current':'Weather observation',
  'studio/weather/cities':'Weather city search'};
const capacity = 512;
const wireSteps = new Set(['status','device info','current mode','command','playback','mode exchange']);
const wireOutcomes = new Map(Object.entries({send:'write attempt',receive:'received',error:'socket error',timeout:'timeout'}));
function appendTransport(header,op,append) {
  if (!header || header.length>4096) return;
  let trace;
  try { trace=JSON.parse(header); } catch { return; }
  if (!Array.isArray(trace?.events) || trace.events.length>32) return;
  if (Number.isSafeInteger(trace.omitted) && trace.omitted>0) append([`Earlier transport events omitted: ${trace.omitted}`,op]);
  for (const row of trace.events) {
    if (!Array.isArray(row) || row.length!==7) continue;
    const [time,direction,step,protocol,peer,port,bytes]=row;
    if (!Number.isSafeInteger(time) || !Number.isFinite(new Date(time).getTime()) || !wireOutcomes.has(direction) ||
        !wireSteps.has(step) || protocol!=='TCP' || port!==9999 || typeof peer!=='string' ||
        !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(peer) || !peer.split('.').every(n=>+n<=255) ||
        !(bytes===null || (Number.isSafeInteger(bytes) && bytes>=0))) continue;
    append([direction.toUpperCase(),op,step,protocol,`${peer}:${port}`,...(bytes===null?[]:[`${bytes} B`]),wireOutcomes.get(direction)],undefined,new Date(time));
  }
}
function observeOperations(doc, standalone, append, beginReceive, probeRows) {
  const win=doc.defaultView, fetch=win.fetch.bind(win), base=new URL('api/',win.location.href);
  const routes=new Map();
  for (const [path,op] of Object.entries(readOperations)) routes.set('GET '+new URL(path,base).href,{op});
  for (const [path,label] of Object.entries(devicePostOperations)) {
    routes.set('POST '+new URL(path,base).href,{op:label==='Weather'?'Weather start':label,devicePost:true});
  }
  function identify(input,init) {
    try {
      const req=input instanceof Request ? input : null;
      const url=new URL(req ? req.url : input,doc.baseURI);
      if (url.origin!==win.location.origin || url.username || url.password || url.hash) return;
      const method=(init?.method ?? req?.method ?? 'GET').toUpperCase();
      if (url.search) {
        if (method!=='GET' || !['studio/weather/current','studio/weather/cities'].some(p=>url.pathname===base.pathname+p)) return;
        url.search='';
      }
      return routes.get(method+' '+url.href);
    } catch { /* Leave invalid requests to the adapter. */ }
  }
  // Transport metadata is independent of consent to capture inbound bytes.
  const source=standalone?'Adapter':'HTTP';
  let serial=0;
  // The verified native Lamp has no fetch response. Consume its one-way RC receipt
  // in the same serial space; no device action, replay or persistent setup record.
  const nativeLamp=standalone && win.location.origin==='https://offline.lumatess.invalid' && beginReceive?.('Lamp');
  if (nativeLamp) {
    win.addEventListener('lumatess-verified-lamp',event=>{
      const tag=operationTag(++serial);
      nativeLamp(event.detail,operationFields(tag,null,['RECEIVE','Lamp']));
    },{once:true});
  }
  win.fetch=(input,init)=>{
    const route=identify(input,init);
    if (!route) return fetch(input,init);
    const {op,devicePost}=route;
    const tag=devicePost ? operationTag(++serial) : '';
    const request=playbackRequest(op,init?.body);
    const receive=devicePost && beginReceive?.(op);
    const transport=!standalone && devicePost && op!=='Discover' && Boolean(beginReceive);
    let options=receive && !standalone ? receiveOptions(input,init) : init;
    if (transport) {
      const headers=new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set('X-Lumatess-Transport','1');
      options={...options,headers,mode:'same-origin',redirect:'error'};
    }
    return fetch(input,options).then(r=>{
      if(op==='Weather observation' || op==='Weather start'){
        const fields=weatherLookupFields(r);
        if(fields.length)append(operationFields(tag,null,fields));
      }
      let info;
      try {
        const value=r.headers?.get('X-Lumatess-Playback');
        info=r.logPlayback ?? (value && value.length<=256 ? JSON.parse(value) : undefined);
      } catch { /* Optional metadata cannot turn success into failure. */ }
      // Pinned HTTP and older hosted Android servers return the assigned key only
      // in the existing Original receipt. Read a clone; never hold up the control.
      if (request?.originalSlug && !standalone && !info && r.ok && !transport) {
        const time=new Date();
        const record=body=>{
          const receipt=body?.ok===true && body.kind==='scene' && body.error===undefined &&
            body.code===undefined && body.factoryOutcome===undefined &&
            {kind:'Animation',originalSlug:body.originalSlug,id:body.id,version:body.version};
          const label=matchingPlayback(op,request,receipt) || playbackLabel(request);
          append(operationFields(tag,label,['HTTP result',op,r.status]),undefined,time);
        };
        try {r.clone().json().then(record,()=>record(null));} catch {record(null);}
        return r;
      }
      const match=matchingPlayback(op,request,info);
      const label=match || playbackLabel(request);
      const suffix=[tag,label].filter(Boolean);
      if (op==='Probe') probeRows.set(r,suffix);
      if (transport) appendTransport(r.headers.get('X-Lumatess-Transport'),op,
        (fields,reply,time)=>append(operationFields(tag,label,fields),reply,time));
      const fields=[source+(r.ok?' result':' error'),op,r.status];
      if (standalone && Object.hasOwn(r,'localLogOutcome') && r.localLogOutcome) fields.push(r.localLogOutcome);
      if (standalone && Object.hasOwn(r,'localNativeStatus')) fields.push(`Native status ${r.localNativeStatus}`);
      const ack=r.ok && match && acknowledgement(info?.outcome,op);
      if (ack) fields.push(ack);
      append(operationFields(tag,label,fields));
      if (receive) receive(r,operationFields(tag,label,['RECEIVE',op]));
      if (standalone) Reflect.deleteProperty(r,'receivedReplies');
      return r;
    },error=>{append(operationFields(tag,playbackLabel(request),[source+' error',op,'No result'])); throw error;});
  };
}

// Keep only the public Discover columns shared by server and handset. Never
// copy the response object (which can also contain route or adapter metadata).
const interfaceKinds = new Set(['Wi-Fi','Ethernet','Ethernet (Hyper-V)','Ethernet (LAN bridge)']);
function interfaceLines(list, source) {
  const prefix=`${localTime()} | ${source} Discover interface`;
  if (!Array.isArray(list)) return [prefix+'s | Unavailable'];
  const rows=new Set();
  for (const nic of list) {
    if (!interfaceKinds.has(nic?.kind) || typeof nic.address!=='string' || nic.address.length>15 ||
        !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(nic.address) ||
        !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(nic.address) ||
        !nic.address.split('.').every(n=>+n<=255)) continue;
    const name=typeof nic.interface==='string' ? nic.interface.slice(0,64).replace(/[\p{C}\p{Z}|]+/gu,' ').trim() : '';
    rows.add([prefix,nic.kind,name || 'Unnamed',nic.address].join(' | '));
    if (rows.size>32) return [...rows].slice(0,32).concat(prefix+'s | List limited');
  }
  return rows.size ? [...rows] : [prefix+'s | None available'];
}

// Android re-creates its offline document on return. Keep these native rows
// separate from page events: another snapshot replaces rather than replays them.
const setupEvents=new Set(`ENTRY_OPEN ENTRY_CANCELLED WIFI_BLOCKED WIFI_OBSERVED ENTRY_RESTORED SETTINGS_OPEN
  SETTINGS_UNAVAILABLE PERMISSION_REQUESTED PERMISSION_GRANTED PERMISSION_DENIED WIFI_CHECK
  WIFI_MANUAL_REQUIRED WIFI_CHECK_INTERRUPTED INPUT_RADIO_INVALID INPUT_NETWORK_INVALID
  INPUT_SECRET_INVALID CONNECT_REQUESTED CONNECT_BLOCKED SEND_BUSY SEND_REUSED SEND_CANCELLED
  SEND_TIMEOUT SEND_FAILED SEND_RECHECK BROADCAST_BIND BROADCAST_START REPORT_RECEIVED REPORT_EARLY
  REPORT_CONFLICT REPORT_FLOOD VERIFY_FIRST VERIFY_RECONNECT VERIFY_SECOND VERIFY_MISMATCH VERIFY_UNSUPPORTED
  SMART_REPLY_HEADER SMART_REPLY_NAME SMART_REPLY_SEPARATOR SMART_REPLY_MAC SMART_REPLY_IP SMART_REPLY_TERMINATOR
  FINISH_CHECK FINISH_REPLY_MISMATCH RECEIPT_UNCONFIRMED RECEIPT_COMPLETE RECEIPT_NOT_SENT
  RECEIPT_NO_REPORT RECEIPT_REPORTED RECEIPT_MULTIPLE RECEIPT_VERIFIED_NOT_SENT HANDOFF_UNAVAILABLE
  LISTENER_OPEN DETAILS_CONNECT DETAILS_CHECK DETAILS_WRITTEN DETAILS_NOT_SENT DETAILS_PARTIAL
  DETAILS_ACK DETAILS_NO_REPLY DETAILS_UNEXPECTED DETAILS_TIMEOUT REPORT_WAIT REPORT_TIMEOUT
  REPORT_NONE PURPLE_PROMPT PURPLE_CONFIRMED PURPLE_WAIT FINISH_CONNECT FINISH_TIMEOUT FINISH_REPLY_EOF FINISH_REPLY_PARTIAL FINISH_READ_LOST FINISH_NOT_SENT
  FINISH_ACKNOWLEDGED FINISH_UNCONFIRMED HOME_CONTINUE HOME_CHECK HOME_TIMEOUT HOME_BLOCKED
  HOME_NO_REPORT HOME_RECOVERY_OFFERED HOME_RECOVERY_REQUESTED HOME_RECOVERY_VERIFIED HOME_DISCOVERY HOME_SCAN HOME_NO_RESPONSES HOME_INVALID_REPLIES HOME_NO_PAIR HOME_CONFLICT HOME_INVALID_ROW HOME_ROUTE_FILTERED HOME_SCAN_LIMIT HOME_SCAN_ERROR HOME_IDENTITY_FAILED HOME_NOT_UNIQUE HOME_IDENTITY HOME_VERIFIED HOME_CANCELLED
  HOME_CHANGED HOME_FAILED SEND_PENDING_INPUT SEND_CANCEL_REQUESTED RECEIPT_UNKNOWN HANDOFF_PUBLISHED
  HANDOFF_NETWORK_UNPROVEN HANDOFF_NETWORK_CHANGED HANDOFF_IDENTITY_MISMATCH HANDOFF_PROVEN
  HANDOFF_PROOF_FAILED HANDOFF_TIMEOUT HANDOFF_CANCELLED HANDOFF_STALE SELECT_CHECK LAMP_CHECK
  SAVE_CHECK SAVE_FAILED SAVE_VERIFIED SELECT_FAILED SELECT_VERIFIED LAMP_NOT_SENT LAMP_UNCONFIRMED
  LAMP_ACKNOWLEDGED LAMP_NATIVE_ACK ENTRY_BLOCKED SELECT_TIMEOUT LAMP_TIMEOUT SELECT_REJECTED
  LAMP_REJECTED HANDOFF_REVOKED
  HANDOFF_NETWORK_CHECK HANDOFF_NETWORK_VERIFIED HANDOFF_IDENTITY_CHECK
  SELECT_NETWORK_CHECK SELECT_NETWORK_VERIFIED SELECT_IDENTITY_CHECK SELECT_IDENTITY_VERIFIED
  SELECT_IDENTITY_MISMATCH SELECT_NETWORK_RECHECK SELECT_NETWORK_FAILED
  SELECT_SETTLE SELECT_CONNECT SELECT_STATUS_READ SELECT_NEIGHBOR_CHECK SELECT_DEVICE_INFO_READ SELECT_RETRY
  SELECT_SETTLE_TIMEOUT SELECT_CONNECT_TIMEOUT SELECT_STATUS_TIMEOUT SELECT_NEIGHBOR_TIMEOUT SELECT_DEVICE_INFO_TIMEOUT SELECT_ROUTE_TIMEOUT
  LAMP_NETWORK_CHECK LAMP_NETWORK_VERIFIED LAMP_IDENTITY_CHECK LAMP_IDENTITY_VERIFIED
  LAMP_IDENTITY_MISMATCH LAMP_NETWORK_RECHECK LAMP_NETWORK_FAILED
  REPORT_POLL_FAILED REPORT_POLL_MIXED REPORT_ACCEPT_EMPTY
  REPORT_ACCEPT_STOPPED REPORT_ACCEPT_ABORTED REPORT_ACCEPT_FAILED
  REPORT_ENDPOINT_REJECTED REJOIN_CHECK_ONLY REJOIN_REPORT_UNCERTAIN
  REPORT_LISTENER_LOST REPORT_LISTENER_UNCERTAIN REPORT_PEER_OPEN REJOIN_NO_ACK
REJOIN_BAD_ACK REJOIN_READER_ACTIVE REJOIN_REPORT_PENDING REJOIN_REPORT_UNCHECKED
REJOIN_NO_WINDOW REJOIN_RADIO_INVALID REJOIN_LINK_UNPROVEN REJOIN_CLEANUP_FAILED
REJOIN_NOT_WRITTEN REJOIN_SPENT REJOIN_FOCUS_LOST REJOIN_VISIT_ENDED
REPORT_OPEN_SOCKET REPORT_OPEN_NETWORK REPORT_OPEN_OPTION REPORT_OPEN_BIND REPORT_OPEN_LISTEN REPORT_OPEN_RETRY
AP_NETWORK_LOST AP_LINK_LOST REJOIN_CHECK REJOIN_BLOCKED REJOIN_VERIFIED REJOIN_EXPIRED REJOIN_CANCELLED FINISH_REQUESTED REPORT_REARMED REPORT_ADDRESS_CHANGED REPORT_CYCLE_EXPIRED FINISH_WRITTEN FINISH_REPLY_STARTED RECOVERY_LAMP_REQUESTED RECOVERY_LAMP_SKIPPED`.split(/\s+/));
const setupReasons=new Set(`NETWORK_ACCESS LOCATION_ACCESS LOCATION_OFF NO_WIFI MULTIPLE_WIFI VPN NOT_DEFAULT HOME_BAND
  SETUP_HOTSPOT UNKNOWN_BAND CROSS_IDENTITY
  UNSUPPORTED_IDENTITY PENDING NO_INFO BLOCKED SSID_HIDDEN WRONG_SSID BSSID_HIDDEN SOURCE
  MULTIPLE_SOURCE SOURCE_CONFLICT SUBNET SOURCE_MISMATCH GATEWAY ROUTE CHANGED CANCELLED UNAVAILABLE`.split(/\s+/));
function setupLines(snapshot) {
  if (typeof snapshot!=='string' || snapshot.length>16384) return [];
  const rows=snapshot.split('\n'), lines=[];
  if (rows[0]==='OMITTED') { rows.shift(); lines.push('Earlier setup events omitted'); }
  if (rows.length>128) return [];
  const attempts={AP:0,SMART:0},active={AP:0,SMART:0};
  for (const row of rows) {
    const [prefix,name,radio,mhz,...extra]=row.split('|');
    const match=/^(\d{13}) (AP|SMART) ([A-Z_]+)(?: ([A-Z_]+))?$/.exec(prefix);
    if (!match || !setupEvents.has(match[3]) || extra.length) continue;
    const [,time,method,event,reason]=match;
    const fields=[localTime(new Date(Number(time))),'Setup',method==='AP'?'AP':'Smart',event];
    if (event.startsWith('REPORT_OPEN_') && event!=='REPORT_OPEN_RETRY') {
      if (method!=='AP' || reason || radio!==undefined || !/^(?:0|[1-9]\d{0,3})$/.test(name) || +name>4095) continue;
      fields.push('errno: '+(name==='0'?'unavailable':name));
    } else if (event==='HOME_SCAN') {
      // Native sends, observed callbacks and rejects. No address or free text.
      const count=value=>/^(?:[0-9]|[12]\d|3[0-2])$/.test(value);
      if (method!=='AP' || reason || !/^[0-3]$/.test(name) || !count(radio) || !count(mhz) || +mhz>+radio) continue;
      fields.push('Sends: '+name,'Replies: '+radio,'Rejected: '+mhz);
    } else if (event==='WIFI_OBSERVED') {
      if (reason || radio===undefined || name.length>32 || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) continue;
      if (radio && (!/^[\da-f][02468ace](?::[\da-f]{2}){5}$/i.test(radio) ||
          /^(00|02)(:00){5}$/.test(radio))) continue;
      if (name) fields.push('SSID: '+name);
      if (radio) fields.push('BSSID: '+radio);
      if (mhz!==undefined) {
        if (method!=='SMART' || !/^(?:0|[1-9]\d{0,4})$/.test(mhz)) continue;
        const f=Number(mhz);
        const band=f>=2400 && f<=2500?'2.4 GHz':f>=5160 && f<=5885 && f%5===0?'5 GHz':
          f===5935 || (f>=5955 && f<=7115 && (f-5955)%20===0)?'6 GHz':'unsupported';
        fields.push(f?`${f} MHz (${band})`:'Frequency unknown');
      }
    } else if (name!==undefined || (reason && !setupReasons.has(reason))) continue;
    if (reason) fields.push(reason);
    // Number only starts present in this retained snapshot. A native ACK and
    // its terminal summary are not two attempts. Never invent a clipped start.
    if (event==='ENTRY_OPEN') {
      active[method]=++attempts[method];
      lines.push(`${fields[0]} | Session | ${fields[2]} attempt ${active[method]} started`);
    }
    lines.push(fields.join(' | '));
    if (active[method] && (event==='LAMP_ACKNOWLEDGED' || event==='ENTRY_CANCELLED')) {
      lines.push(`${fields[0]} | Session | ${fields[2]} attempt ${active[method]} ${event==='ENTRY_CANCELLED'?'cancelled':'completed'}`);
      active[method]=0;
    }
  }
  return lines;
}

// A page-owned viewer: no discovery, storage or native calls.
export function installLocalLogs(doc) {
  const edition = doc.documentElement.dataset.helpEdition;
  if (edition !== 'android' && edition !== 'web') return;
  const standalone = edition === 'android' && doc.documentElement.dataset.androidStandalone === 'true';
  const platform = standalone ? 'Android standalone' : edition === 'android' ? 'Android hosted' : 'Web';
  const version = doc.querySelector('.app-version')?.textContent;
  const code = doc.documentElement.dataset.androidBuild;
  const build = edition === 'android' && /^[1-9][0-9]{0,9}$/.test(code) ? ` (build ${code})` : '';
  const started=new Date(),page=pageEnvironment(doc.defaultView,started);
  const startup = `${localTime(started)} | Startup | Lumatess ${platform}${/^v\d{1,3}\.\d{1,3}\.\d{1,3}(?:-rc\.\d{1,3}|-beta\.\d{1,3}(?:\.rc\.\d{1,3}|\.[1-9]\d{0,2})?)?$/.test(version) ? ' '+version : ''}${build}`;
  const panel = doc.createElement('div');
  panel.className = 'action-row';
  panel.innerHTML = `<button type="button" aria-haspopup="dialog">Logs</button>
    <dialog class="tool-card local-logs" aria-label="Logs"><h2>Logs</h2>
      <textarea readonly aria-label="Log entries"></textarea>
      <div class="action-row"><button type="button">Copy log</button><button type="button">Close</button></div>
    </dialog>`;
  const [open, copy, close] = panel.querySelectorAll('button');
  const dialog = panel.querySelector('dialog'), field = panel.querySelector('textarea');
  doc.getElementById('device').append(panel);
  const captureReplies=false;
  
  dismissLogsOnBackdrop(dialog);
  
  
  const source=standalone?'Handset':'Server';
  let interfaces=[`${localTime()} | ${source} Discover interfaces | Pending`];
  const rows=logHistory(capacity);
  let setup=[],diagnostics=page.lines(platform),changes=[];
  if (standalone && doc.defaultView.location.origin==='https://offline.lumatess.invalid') {
    const refresh=()=>{
      try {
        setup=setupLines(doc.defaultView.lumatessSetupLog);
        
        if (dialog.open) render();
      } catch { /* An unavailable snapshot cannot block the page log. */ }
    };
    const environment=()=>{
      let info;
      try { info=doc.defaultView.lumatessDiagnostics; } catch { /* Optional native snapshot. */ }
      diagnostics=page.lines(platform,info);
      
      changes=networkTransitions(info);
      
      if(dialog.open)render();
    };
    doc.defaultView.addEventListener('lumatess-setup-log',refresh);
    doc.defaultView.addEventListener('lumatess-diagnostics',environment);
    refresh();environment();
  }
  function render() {
    const lines=[startup,...diagnostics,...interfaces,...changes,...setup];
    if (rows.omitted) lines.push(`Earlier events omitted: ${rows.omitted}`);
    for (const row of rows) lines.push(row.text);
    field.value=lines.join('\n');
  }
  function append(fields,reply,time) {
    const text=[localTime(time),...fields].join(' | ');
    rows.append({text:reply ? text+' | Reply: '+reply.match(/../g).join(' ') : text});
    if (dialog.open) render();
  }
  function beginReceive(op) {
    if (!captureReplies) return;
    return async (response,fields)=>{
      try {
        const value=standalone ? response.receivedReplies : (await response.clone().json())?.receivedReplies;
        rows.append(receivedReplyRow(value,[localTime(),...fields].join(' | ')));
        if (dialog.open) render();
      } catch { /* Non-JSON and unreadable responses never change control behavior. */ }
    };
  }
  // Bind the optional legacy probe row to this response, even across concurrent requests.
  const probeRows=new WeakMap();
  observeOperations(doc,standalone,append,edition==='web' || standalone ? beginReceive : undefined,probeRows);
  open.onclick = () => { render(); copy.textContent='Copy log'; dialog.showModal(); };
  close.onclick = () => dialog.close();
  dialog.addEventListener('close', () => { field.value=''; });
  copy.onclick = () => {
    field.focus({preventScroll:true}); field.select();
    try {
      // Copy during the user's gesture; never request clipboard permissions.
      if (!doc.execCommand('copy')) throw Error();
      copy.textContent='Copied'; copy.focus({preventScroll:true});
    } catch { copy.textContent='Copy unavailable — select and copy the log'; }
  };
  observePage(doc,append);
  const views = new Map(['Lamp','Clock','Music','Animation','Weather','Settings'].map(name=>[name.toLowerCase(),name]));
  return {
    setupHandoff(reason) {
      if (standalone && ['handoff-hidden','handoff-route','handoff-view','handoff-busy','handoff-command',
        'handoff-selection','handoff-preference','handoff-identity','handoff-expired','handoff-used','handoff-error'].includes(reason))
        append(['Setup','Device handoff',reason]);
    },
    setupSaveFailure(stage) {
      if (standalone && ['INVENTORY_CONFLICT','INVENTORY_FULL','INVENTORY_READ','INVENTORY_WRITE','INVENTORY_READBACK'].includes(stage))
        {append(['Setup','Save detail',stage]);}
    },
    startupInterfaces(list,serverEnvironment) {
      if (!standalone) diagnostics=page.lines(platform,serverEnvironment);
      interfaces=interfaceLines(list,source);
      if (dialog.open) render();
    },
    // Compatibility with older servers and the original Android probe path.
    beginProbe() {
      if (!captureReplies) return;
      let fields=[];
      const capture=(value,hasReceivedReplies)=>{
        if (edition==='web' && hasReceivedReplies) return;
        const hex=validatedProbeReply(value);
        if (hex) append([...fields,source,'Probe'],hex);
      };
      capture.bindResponse=response=>{fields=probeRows.get(response) ?? [];};
      return capture;
    },
    view(route) { if (views.has(route)) append(['View',views.get(route)]); },
    weather(available) { append(['Weather preview',available?'Observation available':'Observation unavailable']); },
  };
}