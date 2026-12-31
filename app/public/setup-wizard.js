import {desktopTimeline,weatherLookupFields,operationFields,operationTag,playbackDetail,probeIdentity,acknowledgement,modeFieldLabels,dismissLogsOnBackdrop} from './mode-log-fields.js';
import {formatRadio,setupTiming,smartCheckAddress} from './studio-completion.js';
const titles = {smart:'Smart setup', ap:'AP setup'};
const windowsPrepareMs = 18000;
const apVisitMs = 245000;
const verifyingAP = 'Verifying connection to Tittle-AP…';
const apIssues = {
  'lookup-timeout':['Windows took too long to check Wi-Fi','Stay connected to Tittle-AP and retry the check.'],
  'lookup-failed':['Windows couldn’t check Wi-Fi','Check that Wi-Fi is on and retry.'],
  'wrong-ap':['Reconnect to Tittle-AP','Join Tittle-AP in Wi-Fi settings. Stay connected even without internet.'],
  'adapter-changed':['Wi-Fi connection changed','Check that you’re still connected to the intended Tittle-AP.'],
  'ap-conflict':['Multiple hotspot connections','Keep only one Wi-Fi adapter connected to Tittle-AP.'],
  'address':['Waiting for an IP address','Give Windows a moment to obtain a hotspot address, then retry.'],
  'bad-gateway':['Unexpected hotspot gateway','Check that you joined the intended Tittle-AP.'],
  'port-busy':['Setup port in use','Close the other app using the setup port, then retry.'],
  'bind-failed':['Couldn’t open the reply port','Check the hotspot connection, then retry.'],
  'ap-connect-failed':['Couldn’t reach your Tittle','Check that Tittle-AP is still connected, then retry.']
};
async function api(path, body, signal) {
  const winCheck = path==='setup/ap-prepare' || path==='setup/ap-preflight';
  const timeout = path==='setup/claim-device' ? 30000 : winCheck ? windowsPrepareMs : 15000;
  const options = {cache:'no-store', mode:'same-origin', redirect:'error', signal:AbortSignal.timeout(timeout)};
  if (signal) options.signal = AbortSignal.any([signal, options.signal]);
  if (body !== undefined) Object.assign(options, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const response = await fetch(`api/${path}`, options);
  if (!response.ok) throw Object.assign(Error('Request failed.'), {status:response.status});
  const data = await response.json();
  if (!data || data.ok === false) throw Error('Invalid response.');
  return data;
}
function node(parent, tag, text = '', cls = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = cls;
  parent.append(el);
  return el;
}
function passwordVisibility(input,toggle,signal){
  const doc=input.ownerDocument;
  function update(show){
    toggle.checked=show;
    const type=show?'text':'password';
    if(input.type===type)return;
    const {selectionStart,selectionEnd,selectionDirection}=input;
    input.type=type;
    input.setSelectionRange(selectionStart,selectionEnd,selectionDirection);
    // Chromium can reset the selection when it paints the new input type.
    // Never refocus, retain text, or delay remasking.
    doc.defaultView.requestAnimationFrame?.(()=>{
      if(!signal.aborted && input.isConnected && input.type===type && doc.activeElement===toggle &&
          input.selectionStart===0 && input.selectionEnd===0)
        input.setSelectionRange(selectionStart,selectionEnd,selectionDirection);
    });
  }
  const hide=()=>update(false);
  toggle.addEventListener('change',()=>update(toggle.checked && !doc.hidden && doc.hasFocus()),{signal});
  doc.defaultView.addEventListener('blur',hide,{signal});
  // A visible, focused notification must not undo a choice made before typing.
  // Never restore visibility on return: only the checkbox can reveal the field.
  doc.addEventListener('visibilitychange',()=>{
    if(doc.hidden || !doc.hasFocus())hide();
  },{signal});
  signal.addEventListener('abort',hide,{once:true});
}
function button(parent, label, action, cls = '') {
  const el = node(parent, 'button', label, cls);
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
}
const validIp = v => typeof v === 'string' && /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(v) && v.split('.').every(s => +s <= 255);
const validMac = v => typeof v==='string' && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(v) && v !== '00:00:00:00:00:00' && !(parseInt(v.slice(0,2),16) & 1);
const outcomes = {
  idle:['Nothing sent','Check your 2.4 GHz Wi-Fi and app permissions.'],
  silence:['No reply','Your Tittle may have received the Wi-Fi details. Check Discover before trying again.'],
  unverified:['Tittle not verified','We couldn’t verify the device, so we didn’t finish setup. Check Discover.'],
  stopped:['Setup stopped','We found a Tittle but didn’t send the finish command. Check Discover before trying again.'],
  'recovery-unmatched':['Check your Tittle','We couldn’t verify the same Tittle on your home Wi-Fi. Use Discover in Settings. Don’t repeat setup.'],
  'smart-unconfirmed':['Finish not confirmed','The final step may have worked. Don’t repeat setup. If the waterfall has stopped, check the address in Settings with Probe and select. A connection alone doesn’t confirm setup.'],
  unconfirmed:['No confirmation','Your Tittle didn’t confirm the final step. Check Discover. Don’t repeat setup.'],
  interrupted:['Setup interrupted','Your Tittle may have received the Wi-Fi details. Check Discover.'],
  ambiguous:['More than one Tittle responded','Setup stopped. Put just one Tittle in setup mode, then try again.'],
  'confirmed-conflict':['Setup confirmed','Conflicting replies prevented verification. Nothing was saved. Use Discover in Settings. Don’t repeat setup.'],
  unmatched:['Setup confirmed','We couldn’t verify your Tittle on your home network. Use Discover in Settings. Don’t repeat setup.'],
  incomplete:['Finish acknowledged','Your Tittle confirmed the final step, but its address report was incomplete. Nothing was saved. Reconnect to your home Wi-Fi and use Discover in Settings. Don’t repeat setup.'],
  'save-failed':['Setup confirmed','We couldn’t save your Tittle. Use Discover in Settings to add it. Don’t repeat setup.']
};
const followup = {
  ok:'Your Tittle should now glow green.',
  'select-failed':'Your Tittle is saved but couldn’t be selected. No Lamp command was sent. Use Probe and select in Settings.',
  'lamp-not-sent':'Your Tittle is selected, but the connection changed before the Lamp command was sent.',
  'lamp-unconfirmed':'The Lamp command wasn’t confirmed. Check your Tittle. Don’t repeat setup.',
  stale:'The connection check didn’t finish. Check your Tittle in Settings. Don’t repeat setup.'
};
const bytes = value => new TextEncoder().encode(value).length;
const validName = value => typeof value==='string' && value.trim() && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value);
const validIdentity = d => d && validName(d.name) && validMac(d.macAddress) && d.macAddress!=='02:00:00:00:00:00' &&
  validIp(d.ipAddress) && ['2.5','2.10'].includes(d.firmwareVersionLabel) && d.port===9999 && d.source==='device-info';
// Render the event's local wall-clock time, including milliseconds.
function localLogTime(utc){
  const d=new Date(utc),pad=(n,width=2)=>String(n).padStart(width,'0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(),3)}`;
}
// Drafts are local UI state, never a setup ticket. A suspended machine may stop
// advancing performance.now(), so expire on either clock, never the later one.
const draftLifetime=300000;
function withinDraftWindow(draft,now,wall){
  return !!draft && now<draft.expires && wall<draft.wallExpires;
}
function radioHintModel(rows,{ssid,requested,value,edited,elapsed}){
  const none={options:[],suggestion:''};
  if(!Array.isArray(rows) || rows.length>128 || !ssid || ssid!==requested ||
      !Number.isFinite(elapsed) || elapsed<0 || elapsed>30000)return none;
  const seen=new Set();
  for(const row of rows){
    if(!validMac(row?.bssid) || row.bssid==='02:00:00:00:00:00' || seen.has(row.bssid.toLowerCase()) ||
       !Number.isInteger(row.dbm) || row.dbm < -127 || row.dbm>0)return none;
    seen.add(row.bssid.toLowerCase());
  }
  const options=[...rows].sort((a,b)=>b.dbm-a.dbm || a.bssid.localeCompare(b.bssid));
  return {options,suggestion:options.length && !value && !edited?options[0].bssid:''};
}
// An OS refusal is not a missing network. Only a completed native read can
// clear it, not focus, a typed address, or an unrelated lookup failure.
function accessRecovery(previous,status){
  // The current diagnosis chooses the help text. The denial latch only
  // protects Continue: it must never dictate which Settings pane is shown.
  const denied=status==='denied';
  const checked=['ok','recent','no-match','other-band','stale'].includes(status);
  const wifi=status==='radio-off' || status==='disconnected';
  const pane=denied?'location':wifi?'wifi':'';
  return {pane,blocked:denied || Boolean(previous.blocked && !checked)};
}
function linkProblem(data){
  if(['service-off','no-adapter','radio-off','disconnected'].includes(data.link))return data.link;
  if(data.networks.some(row=>row.ssid==='Tittle-AP'))return 'disconnected';
  if(data.networks.some(row=>row.band==='unknown'))return 'unknown-band';
  return 'unavailable';
}
function hasMacEthernet(rows){
  return Array.isArray(rows) && rows.some(row=>row?.wired===true && !row.blocked);
}
function requestAtEntry(available,link){
  return available && !['no-adapter','radio-off','service-off'].includes(link);
}
function manualEthernet(wired,link,available){
  // Windows may report a disabled adapter as absent from WLAN even when
  // the hardware inventory still lists it. An idle, enabled radio can scan.
  return wired===true && (available===false || link==='radio-off' || link==='no-adapter');
}
function entryProblem(data,wired,available){
  if(data.accessDenied===true)return 'denied';
  if(manualEthernet(wired,data.link,available))return '';
  if(!available)return 'no-adapter';
  if(['service-off','radio-off','no-adapter'].includes(data.link))return data.link;
  if(!wired && data.link==='disconnected')return 'disconnected';
  return '';
}
function nameReadProblem(status,wired,blocked){
  // A wireless sender has already been checked. Its cached list is optional.
  // Ethernet alone says nothing about WLAN access, so require a completed read.
  if(blocked || ['denied','radio-off','disconnected','service-off','changed','no-adapter'].includes(status))return true;
  return wired && !['ok','recent','no-match','other-band','stale'].includes(status);
}
function homeSuggestion(sender,networks){
  if(!sender.wired)return sender.ssid || '';
  // Ethernet is a route, not proof of the target. Never guess from scan strength.
  const names=new Set(networks.filter(n=>!n.wired && !n.blocked && n.bssid &&
    ['2.4','5','6'].includes(n.band) && n.ssid && n.ssid!=='Tittle-AP').map(n=>n.ssid));
  return names.size===1?[...names][0]:'';
}
function sameDraftLink(previous,current){
  return !previous.wired && !current.wired && Boolean(previous.ssid && previous.bssid) &&
    ['choice','interface','ssid','bssid','band'].every(k=>previous[k]===current[k]);
}
function scanMessage(status){
  switch(status){
    case 'denied':return 'Windows denied Wi-Fi access. Check Privacy & security → Location for desktop apps, then refresh.';
    case 'radio-off':return 'Turn on Wi-Fi and refresh.';
    case 'service-off':return 'Windows WLAN AutoConfig is off. Enable the service, then refresh.';
    case 'no-adapter':return 'No Wi-Fi adapter available. Enable Wi-Fi or enter the address manually.';
    case 'changed':return 'The connection changed. Check your network and reopen Smart setup.';
    case 'busy':case 'cooldown':return 'Wait five seconds before refreshing again.';
    case 'timeout':return 'The Wi-Fi scan timed out. Refresh or enter the address manually.';
    case 'other-band':return 'This Wi-Fi name was found, but not on 2.4 GHz. Check the band in your router settings.';
    case 'no-match':return 'No matching access point found. Check the Wi-Fi name, including capitalization, then refresh.';
    case 'stale':return 'No recent 2.4 GHz results. Refresh or enter the address manually.';
    case 'scan-error':case 'scan-failed':case 'notify-error':case 'list-error':case 'open-error':case 'enumerate-error':
      return 'Windows could not finish the Wi-Fi scan. Check that Wi-Fi is on and refresh. See Logs for the error code.';
    default:return 'Could not confirm a 2.4 GHz access point. Refresh or enter the address manually.';
  }
}
function matchesSender(sender,ssid,bssid){
  if(sender.wired)return true;
  if(sender.ssid && sender.ssid!==ssid)return false;
  if(!sender.bssid)return !sender.crossBand;
  const same=sender.bssid.toLowerCase()===bssid.toLowerCase();
  return sender.crossBand?!same:same;
}
// Entry evidence never authorizes a send. The hotspot route and receiver are checked
// independently after joining Tittle-AP, even when every home check succeeds.
async function windowsAPEntry(io){
  const stop=problem=>({problem});
  const blocked=row=>{
    if(['radio-off','service-off','no-adapter'].includes(row?.link))return row.link;
    return ['associated','adapter-up','disconnected','denied'].includes(row?.link)?null:'unavailable';
  };
  let row=await io.read();if(!io.live())return null;
  let reason=blocked(row);if(reason)return stop(reason);
  if(!row.readable){
    const decision=await io.access();if(!io.live())return null;
    if(decision==='denied' || decision==='pending')return stop(decision);
    row=await io.read();if(!io.live())return null;
    reason=blocked(row);if(reason)return stop(reason);
    if(row.link==='denied')return stop('denied');
    if(!row.readable && decision!=='allowed')return stop('access-unavailable');
  }
  const port=await io.port();if(!io.live())return null;
  // No usable private home Wi-Fi binding (including Ethernet-only home) is
  // inconclusive, not a hotspot failure. Never open a wildcard receiver here.
  if(!['checked','no-wifi','profile','address','ambiguous'].includes(port?.reason))
    return stop(port?.reason==='port-busy'?'port-busy':'unavailable');
  return {problem:null,ssid:typeof row.ssid==='string' && row.ssid!=='Tittle-AP'?row.ssid:''};
}

async function mount() {
  let winAPPrepare = false, winAPPreflight = false;
  const device = document.querySelector('#device');
  let smartReceiverCheck = false;
  if (!device || device.querySelector('#setup-wizard')) return;
  let hasNetworkLog=false;
  let methods, macHost=false, macWifiAutofill=false, apWifiAvailable=true;
  try {
    const caps = await (desktopTimeline(document).capabilities ?? api('setup/capabilities'));
    if (caps?.enabled !== true || caps.ok === false) return;
    hasNetworkLog = caps.networkLog === true;
    macHost = caps.host === 'mac';
    macWifiAutofill = macHost && caps.macWifiAutofill === true;
    smartReceiverCheck = !macHost && caps.smartReceiverCheck === true;
    winAPPrepare = !macHost && caps.winAPPrepare === true;
    winAPPreflight = winAPPrepare && caps.winAPPreflight === true;
    methods = caps.methods === undefined ? Object.keys(titles) : caps.methods;
    if (!Array.isArray(methods) || !methods.length || !methods.every(k => Object.hasOwn(titles,k))) return;
  } catch { return; }
  const nativeVisit=window.lumatessSmartVisit;
  // Logs are independent of provisioning. A page without the isolated desktop
  // bridge never mounts a credential form, even if it can read capabilities.
  // These local decisions may never reach the server. No form values,
  // exception messages, operation tickets or diagnostic HTTP calls.
  const {page,screens}=desktopTimeline(document);
  
  
  const attempts={smart:0,ap:0};
  const decisions={
    'radio-off':'Wi-Fi is turned off',disconnected:'Connect to your home Wi-Fi',
    'access-request':'Requesting Wi-Fi access','access-allowed':'Wi-Fi access allowed',
    'access-denied':'Wi-Fi access denied','access-unavailable':'Wi-Fi permission status unavailable',
    opened:'Setup opened', retry:'Retry requested', permissions:'Access help shown',
    'wifi-settings':'Opening Wi-Fi settings', 'app-settings':'Opening permissions',
    returned:'Returned from settings; rechecking', 'settings-failed':'Could not open settings',
    form:'Connection form shown', invalid:'Input check failed; not submitted',
    'start-refused':'Native start refused; nothing submitted', 'start-error':'Start not confirmed',
    'poll-failed':'Status check failed; requesting cancellation', 'cancel-unknown':'Cancellation unresolved',
    watch:'Finish acknowledged; waiting for Continue', 'return-home':'Return to home network requested',
    closed:'Dialog closed', 'read-failed':'Network check unavailable',
    INVENTORY_READ:'Could not read saved Tittles', INVENTORY_WRITE:'Could not write saved Tittles',
    INVENTORY_CONFLICT:'Conflicting saved identity', INVENTORY_FULL:'Saved inventory full',
    INVENTORY_READBACK:'Saved identity could not be verified',
    'home-expired':'Home network return deadline reached',
    'handoff-busy':'Device handoff unavailable at Connect; nothing submitted',
    'handoff-hidden':'Device handoff cancelled: window hidden',
    'handoff-route':'Device handoff cancelled: page changed',
    'handoff-view':'Device handoff cancelled: setup view no longer active',
    'handoff-command':'Device handoff cancelled: control state changed',
    'handoff-selection':'Device handoff cancelled: device selection or inventory changed',
    'handoff-preference':'Device handoff cancelled: saved selection changed',
    'handoff-identity':'Device handoff refused: invalid receipt identity',
    'handoff-expired':'Device handoff deadline reached',
    'handoff-used':'Device handoff refused: receipt already claimed',
    'handoff-error':'Device handoff interrupted by a local error',
  };
  function uiNote(code,status){
    if(!hasNetworkLog || !Object.hasOwn(titles,method))return;
    let outcome=Object.hasOwn(decisions,code)?decisions[code]:null;
    if(!outcome && method==='ap' && Object.hasOwn(apIssues,code))outcome=apIssues[code][0];
    if(!outcome && (Object.hasOwn(outcomes,code) || Object.hasOwn(followup,code)))outcome='Result: '+code;
    if(!outcome)return;
    if(Number.isInteger(status) && status>=400 && status<=599)outcome+=` (HTTP ${status})`;
    const time=new Date().toISOString();
    
    if(code==='opened')attempts[method]++;
    if(attempts[method] && (code==='opened'||code==='ok'||code==='closed')) {
      const state=code==='opened'?'started':code==='ok'?'completed':'dialog closed';
      screens.append({time,context:['Session',`${method==='ap'?'AP':'Smart'} attempt ${attempts[method]} ${state}`]});
    }
    screens.append({time,direction:'local',operation:titles[method],step:'Dialog',outcome});
  }
  let launch=null;
  if (nativeVisit) {
    const entry=document.createElement('div');
    entry.className='action-row';
    launch=button(entry,'Set up a new Tittle',launchSetup,'setup-new-tittle');
    launch.setAttribute('aria-haspopup','dialog');
    device.prepend(entry);
  }
  if (hasNetworkLog) {
    const bar=node(device,'div','','action-row');
    const log = node(device,'dialog','','tool-card');
    log.setAttribute('aria-label','Logs');
    dismissLogsOnBackdrop(log);
    log.style.cssText='box-sizing:border-box;width:min(80rem,96vw);max-width:96vw;max-height:94vh';
    node(log,'h2','Logs');

    const field = node(log,'textarea');
    field.readOnly=true; field.rows=24; field.style.cssText='box-sizing:border-box;width:100%;height:min(60vh,40rem);font-family:ui-monospace,monospace;resize:vertical'; field.setAttribute('aria-label','Log entries');
    const actions=node(log,'div','','action-row');
    const copy=button(actions,'Copy log',async()=>{
      // Use the same trusted selection-copy path as Ctrl+C, while this click is active.
      // The desktop sandbox deliberately denies the async clipboard permission.
      field.focus({preventScroll:true}); field.select();
      try {
        if (!document.execCommand('copy')) await navigator.clipboard.writeText(field.value);
        copy.textContent='Copied';copy.focus({preventScroll:true});
      } catch { copy.textContent='Copy unavailable — use Ctrl+C or ⌘C'; }
    });
    button(actions,'Close',()=>log.close());
    function renderLog(data) {
      const startup=data.startup.map(e=>{
        if(e.operation==='Startup')return `${localLogTime(e.time)} | Startup | ${data.app} ${e.version} (build ${e.build}) | ${e.platform} ${e.os} ${e.arch} | Node ${e.node}${e.electron?' | Electron '+e.electron:''}`;
        if(e.operation==='Interface')return `${localLogTime(e.time)} | Interface | ${e.interface} | ${e.family} ${e.address}${e.internal?' (internal)':''}`;
        return `${localLogTime(e.time)} | ${e.operation} | ${e.outcome}`;
      });
      const first=data.startup[0];
      if(first?.operation==='Startup'){
        const platform=first.platform==='win32'?'Windows':first.platform==='darwin'?'macOS':'Desktop';
        startup.splice(1,0,...page.lines(platform,first.environment));
      }
      const captureReplies=false;
      const timeline=[...data.events,...screens].sort((a,b)=>a.time<b.time?-1:a.time>b.time?1:0);
      const lines=timeline.map(e=>e.context ? [localLogTime(e.time),...(e.context)].join(' | ') : e.weather
        ? [localLogTime(e.time),...operationFields(operationTag(e.operationId),null,weatherLookupFields({logWeather:e.weather}))].join(' | ')
        : [localLogTime(e.time),
        ...operationFields(operationTag(e.operationId),playbackDetail(e.operation,null,e.playback??probeIdentity(e)),[e.direction.toUpperCase(),e.operation]),e.step,e.protocol,
        e.peer && (e.port?`${e.peer}:${e.port}`:e.peer),e.ssid,e.firmware?`firmware ${e.firmware}`:null,e.bytes!=null?`${e.bytes} B`:null,e.outcome,...modeFieldLabels(e),e.interface,e.address,e.code,
        acknowledgement(e.playbackOutcome,e.operation)||null,
        typeof e.prefixMatched==='boolean'?`70 05 prefix: ${e.prefixMatched?'yes':'no'}`:null,
        typeof e.endsCRLF==='boolean'?`ends in CRLF: ${e.endsCRLF?'yes':'no'}`:null,
        captureReplies && e.replyHex?`Reply: ${e.replyHex.match(/../g).join(' ')}`:null].filter(v=>v!=null).join(' | '));
      if(data.omittedReplyBytes>0)lines.unshift(`Earlier reply bytes omitted: ${data.omittedReplyBytes}`);
      const omitted=(data.discarded||0)+screens.omitted;
      field.value=[...startup,...(omitted?[`Earlier events omitted: ${omitted}`]:[]),...lines].join('\n');
    }
    let visit=0;
    log.addEventListener('close',()=>{visit++;field.value='';});
    button(bar,'Logs',async()=>{
      
      const id=++visit; copy.textContent='Copy log';copy.disabled=true;field.value='Loading…';log.showModal();
      try {
        const data=await api('setup/network-log');
        if (!log.open || id!==visit) return;
        renderLog(data);
        copy.disabled=false;
        
        
      } catch {if (log.open && id===visit) field.value='Could not read the local log.';}
    }).setAttribute('aria-haspopup','dialog');
  }
  if(!launch)return;
  const dialog=node(device,'dialog','','tool-card');
  dialog.id='setup-wizard';dialog.setAttribute('aria-labelledby','setup-wizard-title');
  const label=node(dialog,'p','','setup-label');
  const title=node(dialog,'h2');title.id='setup-wizard-title';title.tabIndex=-1;
  const main=node(dialog,'div','','setup-body');
  const status=node(dialog,'p','','panel-status');status.setAttribute('role','status');
  const actions=node(dialog,'div','','setup-actions');
  node(dialog,'style',`
    #setup-wizard{width:min(29rem,94vw);max-height:94dvh;border-radius:20px;background:var(--bg);color:var(--fg);padding:22px;overflow:auto}
    #setup-wizard::backdrop{background:#03080bc9}
    #setup-wizard h2{font-size:26px;line-height:1.16;letter-spacing:-.03em;margin:8px 0 14px;outline:none}
    #setup-wizard p{margin:0;color:#bfcccf} #setup-wizard .setup-label{color:var(--accent);font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase}
    #setup-wizard .setup-body,#setup-wizard .setup-actions{display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr)}
    #setup-wizard .setup-actions{gap:5px;margin-top:18px} #setup-wizard button{min-height:46px;border-radius:12px;white-space:normal}
    #setup-wizard .setup-actions button:not(.primary){background:transparent;border-color:transparent;color:var(--mut)}
    #setup-wizard .setup-actions button.secondary{color:var(--accent)}
    #setup-wizard .setup-option{display:grid;align-items:center;grid-template-columns:24% 1fr auto;gap:12px;text-align:left;padding:14px;background:var(--paper)}
    #setup-wizard .setup-option:first-child{border-color:#6fb8ac;background:#182d30;color:var(--accent)}
    #setup-wizard .setup-option small{display:block;color:#bfcccf;font-size:14px;font-weight:400}
    #setup-wizard .setup-option:disabled{opacity:1;border-color:var(--line);background:var(--bg);color:var(--mut);cursor:not-allowed}
    #setup-wizard .setup-option:disabled .setup-cue{opacity:.45}
    #setup-wizard .setup-data,#setup-wizard .smart-network{overflow-wrap:anywhere}
#setup-wizard .smart-network bdi{font-weight:650;white-space:pre-wrap}
    #setup-wizard .smart-radios{display:grid;gap:8px;min-width:0}
    #setup-wizard .smart-radios details{min-width:0;overflow-wrap:anywhere}
    #setup-wizard .smart-radios details[open] .field{margin:8px 0}
    #setup-wizard .smart-radios select[hidden]{display:none}
    #setup-wizard .smart-radios button{justify-self:start;color:var(--accent);padding:5px 10px;max-width:100%}
    #setup-wizard .setup-summary{display:flex;align-items:center;justify-content:space-between;gap:10px}
    #setup-wizard .setup-actions{display:flex;flex-wrap:wrap;flex-direction:row-reverse;align-items:center;gap:6px}
    #setup-wizard .setup-actions button:last-child:not(.primary,.secondary){margin-right:auto}
    #setup-wizard .setup-actions button{max-width:100%;padding-inline:13px}
    #setup-wizard .setup-pair{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:8px}
    #setup-wizard .setup-cue{max-width:160px;width:100%;margin:auto}
    #setup-wizard .receipt-image{width:min(148px,100%);aspect-ratio:381/334;justify-self:center;border-radius:12px}
    #setup-wizard .receipt-check{position:absolute;right:3px;bottom:3px;border-radius:50%;background:var(--accent);color:#10171c;font-size:21px;font-weight:bold;width:32px;line-height:32px;text-align:center;z-index:1}
    #setup-wizard ol{margin:0;padding-left:24px} #setup-wizard li{padding-left:5px;margin:9px 0} #setup-wizard li::marker{color:var(--accent);font-weight:600}
    #setup-wizard .setup-data{display:grid;gap:8px;background:var(--paper);border:1px solid var(--line);padding:14px;border-radius:14px}
    #setup-wizard .ap-inline-ready{display:grid;gap:8px;min-width:0}
    #setup-wizard .ap-inline-ready:empty{display:none}
    #setup-wizard .ap-inline-ready details{grid-area:auto}
    #setup-wizard summary{color:var(--accent);cursor:pointer;padding:6px 0} #setup-wizard .setup-data b{white-space:pre-wrap;unicode-bidi:isolate}
    #setup-wizard dl{margin:0;display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px 12px}
    #setup-wizard dt{color:var(--mut)} #setup-wizard dd{margin:0;text-align:right;unicode-bidi:isolate}
    #setup-wizard .field{display:grid;margin:0;gap:6px} #setup-wizard :is(input,select){width:100%;min-width:0;min-height:44px;border-radius:10px}
    #setup-wizard .show-password{display:flex;align-items:center;gap:10px;min-height:44px;margin:-6px 0;color:var(--fg);cursor:pointer}
    #setup-wizard .show-password input{width:20px;height:20px;min-height:0;flex:none;margin:0;accent-color:var(--accent)}
    #setup-wizard .setup-warn,#setup-wizard .panel-status:not(:empty){color:#f3d5a7;background:#2b2620;border-radius:12px;padding:13px;font-size:14px}
    #setup-wizard .panel-status:not(:empty){margin-top:10px} #setup-wizard .panel-status:empty{display:none}
    #setup-wizard .setup-hint{text-align:center;font-size:14px;color:var(--mut)} #setup-wizard progress{width:100%;accent-color:var(--accent)}

    /* The editor assigns all details to grid-area:source. In Smart setup that
       creates implicit columns, even in a grid with one explicit track. */
    #setup-wizard.smart-setup{padding:clamp(15px,3vw,22px);font:15px/1.45 'Segoe UI',system-ui,sans-serif;--mut:#b1c2c5}
    #setup-wizard.smart-setup .setup-label{text-transform:none}
    #setup-wizard.smart-setup .setup-actions{display:grid}
    #setup-wizard.smart-setup .setup-actions button[hidden]{display:none}
    #setup-wizard.smart-setup .setup-actions button{width:100%;margin:0;padding:7px 10px;font:inherit;font-weight:600;text-align:center}
    #setup-wizard.smart-setup .setup-data,#setup-wizard.smart-setup .smart-radios{grid-template-columns:minmax(0,1fr)}
    #setup-wizard.smart-setup .setup-data{gap:5px;padding:12px 14px;border-radius:11px}
    #setup-wizard.smart-setup .setup-data bdi{font-weight:700;white-space:pre-wrap}
    #setup-wizard.smart-setup .smart-radios{gap:12px}
    #setup-wizard.smart-setup .smart-radios:empty{display:none}
    #setup-wizard.smart-setup details{grid-area:auto;border:0;padding:0;color:var(--mut)}
    #setup-wizard.smart-setup summary{font:inherit;font-weight:600;padding:0}
    #setup-wizard.smart-setup details[open]>summary{margin-bottom:10px}
    #setup-wizard.smart-setup .setup-hint{text-align:start;font:inherit}
    #setup-wizard.smart-setup .location-options{margin:0;padding-inline-start:1.4em;line-height:1.55}
    #setup-wizard.smart-setup .auto-selected{color:var(--accent)}
    #setup-wizard.smart-setup .auto-selected::before{content:'✓ '}
    #setup-wizard.smart-setup .field{font:inherit}
    #setup-wizard.smart-setup .field input{margin:0;background:var(--paper);border-color:var(--line);padding:10px 14px}
    #setup-wizard .ssid-picker{position:relative;min-width:0}
    #setup-wizard .ssid-picker .field input{padding-inline-end:48px}
    #setup-wizard .ssid-toggle[hidden],#setup-wizard .ssid-options[hidden]{display:none}
    #setup-wizard .ssid-toggle{position:absolute;right:0;bottom:0;width:44px;height:44px;min-height:44px;background:none;border:0;color:var(--accent);padding:0}
    #setup-wizard .ssid-toggle::after{content:'';display:inline-block;width:9px;height:9px;border:solid currentColor;border-width:0 2px 2px 0;transform:translateY(-2px) rotate(45deg)}
    #setup-wizard .ssid-options{position:absolute;inset:calc(100% + 4px) 0 auto;z-index:2;max-height:min(200px,35dvh);overflow:auto;overscroll-behavior:contain;background:var(--paper);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 22px #0006}
    #setup-wizard .ssid-options [role=option]{padding:11px 14px;min-height:44px;cursor:pointer;white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:isolate}
    #setup-wizard .ssid-options [aria-selected=true],#setup-wizard .ssid-options [role=option]:hover{background:var(--accent);color:#10171c}
    #setup-wizard.smart-setup .setup-warn{background:none;border:0;color:#ffd393;padding:0}
    @media(max-width:450px){#setup-wizard.smart-setup{font-size:14px}#setup-wizard.smart-setup h2{font-size:23px}}
  `);
  let method,job,ticket,step=0,controller,timer,deadline,waterfall,receiptImage,homeHint='';
  let pendingReturn,beginning,cancelling=false,unresolved=false,spent=false,revoked=false,unknownStart=false;
  let inlineAP;
  let draft,draftTimer,homeNetwork='';
  let access={},requestedAccess=false;
  function forgetDraft(){
    clearTimeout(draftTimer);
    draft=undefined;
  }
  function expireDraft(){
    forgetDraft();
    if(!dialog.open || job || ticket || beginning || revoked)return;
    choose();status.textContent='Wi-Fi details expired. Choose a setup method to enter them again.';
  }
  function requireDraft(){
    if(draft?.method===method && withinDraftWindow(draft,performance.now(),Date.now()))return true;
    expireDraft();return false;
  }
  function saveDraft(sender,ssid,bssid,password){
    const now=performance.now();
    const expires=draft?.expires ?? now+draftLifetime;
    const wallExpires=draft?.wallExpires ?? Date.now()+draftLifetime;
    draft={method,sender,ssid,bssid,password,expires,wallExpires};
    clearTimeout(draftTimer);
    draftTimer=setTimeout(expireDraft,Math.min(expires-now,wallExpires-Date.now()));
  }
  // A typed, definitely-unsent Windows failure can restore the draft only
  // after a fresh hotspot check. Never extend the original preparation window.
  function holdForUnsentRetry(){
    const ttl=120000;
    draft.expires=Math.min(draft.expires,performance.now()+ttl);
    draft.wallExpires=Math.min(draft.wallExpires,Date.now()+ttl);
    clearTimeout(draftTimer);
    draftTimer=setTimeout(forgetDraft,Math.min(draft.expires-performance.now(),draft.wallExpires-Date.now()));
  }
  const cleanups=[];
  const live=token=>dialog.open && token===step;
  const current=(target,token)=>live(token) && target===job && !revoked;
  function clear(){
    inlineAP=null;
    delete dialog.dataset.apReturn;
    ++step;controller?.abort();clearTimeout(timer);pendingReturn=null;
    for(const cleanup of cleanups.splice(0))cleanup();
    for(const input of main.querySelectorAll('input'))input.value='';
    main.replaceChildren();actions.replaceChildren();status.textContent='';
  }
  function screen(text,number){
    clear();controller=new AbortController();label.textContent=titles[method] || 'Settings';
    dialog.classList.toggle('smart-setup',method==='smart');
    const inline=method==='ap' && (winAPPrepare || macHost);
    if(number)label.textContent+=` · ${inline && number>2?number-1:number} of ${method==='ap' && !inline?6:5}`;
    title.textContent=text;title.focus();dialog.scrollTop=0;return step;
  }
  function cue(parent,colors){
    const box=node(parent,'div','',colors.length===1?'setup-cue':'setup-sequence');
    cleanups.push(waterfall(box,colors));
  }
  function field(name,type='text',parent=main){
    const wrap=node(parent,'label',name,'field');
    const input=node(wrap,type==='select'?'select':'input');
    if(type!=='select')input.type=type;
    input.autocomplete='off';input.spellcheck=false;input.setAttribute('autocapitalize','none');return input;
  }
  function pairs(parent,items){
    const dl=node(parent,'dl');
    for(const [key,value] of items){node(dl,'dt',key);node(dl,'dd',value);}
  }
  function cancelButton(text='Cancel'){button(actions,text,close);}
  function waiting(text,number){screen(text,number);node(main,'progress').setAttribute('aria-label',text);cancelButton();return step;}
  async function launchSetup(event){
    if(!event.isTrusted || dialog.open || cancelling)return;
    dialog.showModal();method=null;job=null;revoked=false;spent=false;
    if(unknownStart)return done('interrupted');
    const token=screen('Set up a new Tittle');cancelButton('Close');
    try{({waterfall,receiptImage}=await import('./setup-waterfall.js'));}
    catch{if(live(token))status.textContent='Setup images are unavailable. Reopen Lumatess.';return;}
    if(live(token))choose();
  }
  function choose(){
    forgetDraft();
    homeHint='';homeNetwork='';
    apWifiAvailable=true;
    access={};requestedAccess=false;
    method=null;job=null;const token=screen('Set up a new Tittle');
    let smartCopy;
    for(const key of Object.keys(titles))if(methods.includes(key)){
      const smart=key==='smart';
      const option=button(main,'',event=>{
        if(!live(token) || !event.isTrusted || option.disabled)return;
        method=key;uiNote('opened');
        if(smart)void checkSmart();else void homeDetails();
      },'setup-option');
      cue(option,[smart?'white':'yellow']);const copy=node(option,'span');
      node(copy,'b',titles[key]);
      const hint=node(copy,'small');
      const arrow=node(option,'span','›');arrow.setAttribute('aria-hidden','true');
      if(smart){
        smartCopy=hint;
        hint.textContent=(smartReceiverCheck || macWifiAutofill)?'Use Wi-Fi or Ethernet.':'Use your 2.4 GHz Wi-Fi.';
      }else hint.textContent='Connect directly to your Tittle’s hotspot.';
      if(!smart && winAPPrepare){
        // Query only for this chooser visit. A failed association lookup or
        // denied location access says nothing about wireless hardware.
        option.disabled=true;hint.textContent='Checking for a Wi-Fi adapter…';
        void api('setup/ap-wifi-presence',undefined,controller.signal).catch(()=>null).then(data=>{
          if(!live(token))return;
          apWifiAvailable=data?.apWifiAvailable!==false;
          option.disabled=!apWifiAvailable;
          arrow.hidden=option.disabled;
          hint.textContent=option.disabled?'Requires a Wi-Fi adapter':'Connect directly to your Tittle’s hotspot.';
          if(option.disabled && smartCopy)smartCopy.textContent='Use Ethernet.';
        });
      }
    }
    node(main,'p','Already on your network? Use Discover in Settings.','setup-hint');cancelButton('Close');
  }
  // Only an instruction or a failed check arms a passive foreground read. The
  // credential, send, FIN and result screens clear this hook on entry.
  function onReturn(check){pendingReturn={check,token:step,left:!document.hasFocus()};}
  function left(){
    // Abandon a pending Mac read, not the draft. A return gets a fresh check.
    if(macHost && inlineAP?.checking && live(inlineAP.token) && !beginning && !ticket)prepare();
    if(pendingReturn)pendingReturn.left=true;
  }
  function returned(){
    if(draft && !ticket && !beginning && !requireDraft())return;
    const pending=pendingReturn;
    if(!pending?.left || !live(pending.token) || document.hidden || !document.hasFocus())return;
    const {token}=pending;
    pending.left=false;
    clearTimeout(timer);timer=setTimeout(()=>{
      if(!live(token) || document.hidden || !document.hasFocus())return;
      if(pendingReturn===pending){pendingReturn=null;uiNote('returned');void pending.check();}
    },350);
  }
  window.addEventListener('blur',left);window.addEventListener('focus',returned);
  document.addEventListener('visibilitychange',()=>document.hidden?left():returned());
  async function openSettings(token,check,permissions){
    if(!live(token))return;
    if(method==='smart' && (document.hidden || !document.hasFocus() || (draft && !requireDraft())))return;
    onReturn(check);
    uiNote(permissions?'app-settings':'wifi-settings');
    try{if(await lifetime(permissions?nativeVisit.permissions():nativeVisit.wifi())===true)return;}catch{}
    if(!live(token))return;
    uiNote('settings-failed');
    status.textContent=permissions?'Open Location settings, allow Wi-Fi access, then return here.':'Open Wi-Fi settings manually, then return here.';
    if(!actions.querySelector('[data-retry]'))retry(check);
  }
  function settings(text,check,permissions=false,cls='primary'){
    const token=step;
    return button(actions,text,event=>{if(event.isTrusted)void openSettings(token,check,permissions);},cls);
  }
  function retry(check,cls='primary'){
    const token=step;
    const action=button(actions,'Retry',()=>{if(live(token)){uiNote('retry');void check();}},cls);action.dataset.retry='';
  }
  function smartHelp(reason,check,decision=accessRecovery(access,reason),wired=draft?.sender?.wired===true){
    access=decision;
    const permissions=access.pane==='location';
    const preferences=macHost?'System Settings':'Settings';
    if(permissions){
      uiNote('permissions');
      screen(macHost?'Enable Location Services':'Allow location access',draft?2:undefined);
      if(macHost){
        node(main,'p','In System Settings → Privacy & Security → Location Services, turn on Location Services and allow Lumatess to check Wi-Fi.');
      }else{
        node(main,'p','Windows requires location access to find nearby Wi-Fi networks. Lumatess doesn’t request your coordinates.');
        node(main,'p','In Settings → Privacy & security → Location, turn on:');
        const list=node(main,'ul','','location-options');
        for(const label of ['Location services','Let apps access your location','Let desktop apps access your location'])node(list,'li',label);
      }
      settings(macHost?'Open Location Services':'Open Location settings',check,true);
    }else if(access.pane==='wifi'){
      const off=reason==='radio-off';uiNote(off?'radio-off':'disconnected');
      screen(off?'Turn on Wi-Fi':'Connect to your home Wi-Fi',draft?2:undefined);
      if(wired){
        if(draft){
          const message=node(main,'p','Turn on Wi-Fi so Lumatess can find the 2.4 GHz access point for ');
          node(message,'bdi',draft.ssid);message.append('.');
        }else node(main,'p','Turn on Wi-Fi to find nearby 2.4 GHz networks.');
        node(main,'b','Keep Ethernet connected.');
        node(main,'p','You don’t need to join a Wi-Fi network.');
      }else if(off)node(main,'p','Turn on Wi-Fi and connect '+(macHost?'this Mac':'this PC')+' to your home network.');
      else {
        node(main,'p','Choose your home network in '+preferences+' → Wi-Fi, not Tittle-AP.');
        node(main,'p','If you have separate Wi-Fi names, choose the 2.4 GHz network.');
      }
      settings('Open Wi-Fi settings',check);
    }else{
      const unknown=reason==='unknown-band';
      screen(unknown?'Check your Wi-Fi connection':'Check your network',draft?2:undefined);
      node(main,'p',unknown?'We couldn’t confirm which Wi-Fi band you’re using. Connect to a known 2.4 GHz home network or cancel and choose AP setup.':
        reason==='service-off'?'Windows WLAN AutoConfig is off. Enable the service and try again.':
        reason==='no-adapter'?'No Wi-Fi adapter is available. Check your network connection.':
        reason==='pending'?'Finish the location permission request, then retry.':
        reason==='cooldown' || reason==='busy'?'Wait a few seconds, then retry the Wi-Fi check.':
        reason==='timeout'?'Wi-Fi search timed out. Try again in a moment.':'Couldn’t verify your network. Check the connection and try again.');
      if(unknown)settings('Open Wi-Fi settings',check);
      retry(check);cancelButton();onReturn(check);return;
    }
    // Show the instructions until the user chooses Settings. Only the return check is automatic.
    node(main,'p',wired && !permissions?'We’ll search again when you return.':'We’ll check again when you return.','setup-hint');
    retry(check,'secondary');cancelButton();onReturn(check);
  }
  function permission(check,automatic=false){
    uiNote('permissions');
    const token=screen('Allow Wi-Fi access');
    node(main,'p',macHost?'Allow Lumatess to check your Wi-Fi network in System Settings → Privacy & Security → Location Services.':'Allow Lumatess to check your Wi-Fi network. Turn on Location services and allow desktop apps to access your location.');
    if(!job)node(main,'p','Nothing sent.','setup-hint');
    retry(check);settings('App permissions',check,true,'secondary');
    if(!macHost && apWifiAvailable)settings('Wi-Fi settings',check,false,'secondary');
    cancelButton();onReturn(check);
    let reads=0;
    async function followDecision(){
      if(!live(token) || document.hidden || !document.hasFocus())return;
      const state=await macPermission();if(!live(token))return;
      if(state==='allowed')void check();
      else if(state==='undecided' && ++reads<30)timer=setTimeout(followDecision,3000);
    }
    if(automatic)timer=setTimeout(followDecision,3000);
  }
  async function macPermission(){
    if(!macWifiAutofill)return 'allowed';
    try{return (await api('setup/mac-wifi-autofill',{},controller.signal)).state;}catch{return 'unavailable';}
  }
  function wrongWifi(check,ap=false,reason){
    const issue=ap && winAPPrepare && Object.hasOwn(apIssues,reason) ? apIssues[reason] : null;
    screen(issue?issue[0]:ap?'Couldn’t verify Tittle-AP':smartReceiverCheck?'Check your network':'Check your Wi-Fi');
    node(main,'p',issue?issue[1]:ap?'Make sure you’re connected to Tittle-AP, even if it has no internet access.':
      smartReceiverCheck?'Connect to your 2.4 GHz Wi-Fi or use a Private Ethernet connection on the same network. Check Logs for details.':
      'Connect to your 2.4 GHz Wi-Fi, not Tittle-AP.');
    if(!ap && apWifiAvailable)node(main,'p','If the Wi-Fi band can’t be verified, switch to a known 2.4 GHz connection or use AP setup.');
    const hint=ap && winAPPrepare && draft ? 'Nothing sent. Retry checks the connection only. Review your details, then choose Send Wi-Fi details to Tittle.' : 'Nothing sent.';
    node(main,'p',hint,'setup-hint');retry(check);if(apWifiAvailable)settings(ap?'Open Wi-Fi settings':'Wi-Fi settings',check,false,'secondary');
    if(!macHost && ap)settings('App permissions',check,true,'secondary');cancelButton();onReturn(check);
  }
  function apEntryHelp(reason){
    const panels={
      'radio-off':['Turn on Wi-Fi','Turn on Wi-Fi so this PC can join Tittle-AP later. You can keep Ethernet connected.'],
      'denied':['Allow location access','Windows needs location access to verify the Tittle hotspot. In Privacy & security → Location, allow location access for desktop apps.'],
      'access-unavailable':['Check location access','Windows couldn’t confirm Wi-Fi access. Check Location settings, then retry.'],
      'port-busy':['Setup port in use','Close the other app using the setup port, then retry.'],
      'no-adapter':['Wi-Fi adapter required','Connect or enable a Wi-Fi adapter to use the Tittle hotspot.'],
      'service-off':['Wi-Fi service is off','Enable Windows WLAN AutoConfig, then retry.'],
      'pending':['Check location access','Finish the Windows permission request, then retry.'],
      'unavailable':['Couldn’t check Wi-Fi','Return to Lumatess and retry the check. No Wi-Fi details have been sent.']
    };
    const [heading,body]=panels[reason] || panels.unavailable;screen(heading);node(main,'p',body);
    if(reason==='radio-off' || reason==='no-adapter')settings('Open Wi-Fi settings',homeDetails);
    if(reason==='denied' || reason==='access-unavailable')settings('Open Location settings',homeDetails,true);
    retry(homeDetails);cancelButton();onReturn(homeDetails);
  }
  async function homeDetails(){
    const token=waiting('Checking Wi-Fi…');
    if(winAPPreflight){
      const foreground=()=>live(token) && !document.hidden && document.hasFocus();
      if(!foreground())return apEntryHelp('unavailable');
      const read=path=>api(path,{},controller.signal).catch(()=>null);
      const result=await windowsAPEntry({live:foreground,read:()=>read('setup/ap-entry'),
        access:async()=>{
          uiNote('access-request');status.textContent='If Windows asks, allow location access so Lumatess can verify the hotspot.';
          try{return await nativeVisit.requestWifiAccess();}catch{return 'unavailable';}
        },port:()=>read('setup/ap-preflight')});
      if(!live(token))return;
      if(!result || !foreground())return apEntryHelp('unavailable');
      if(result.problem)return apEntryHelp(result.problem);
      homeHint=result.ssid;return details();
    }
    // Resolve access while the user is still at home, before asking for the
    // physical button sequence. The hotspot check also revalidates access.
    if(macWifiAutofill){
      const state=await macPermission();if(!live(token))return;
      if(state!=='allowed')return permission(homeDetails,state==='undecided');
    }
    let data;
    try{data=await api('setup/ap-home-hint',{},controller.signal);}catch{}
    // Resolve the passive suggestion before mounting the editable form.
    if(!live(token))return;
    if(typeof data?.ssid==='string' && data.ssid!=='Tittle-AP')homeHint=data.ssid;
    details();
  }
  function passwordWarning(){
    node(main,'p',"Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area",'setup-warn');
  }
  function summary(name){
    const card=node(main,'div','','setup-data setup-summary');
    const info=node(card,'div');node(info,'b',name);node(info,'p','Home Wi-Fi · 2.4, 5 or 6 GHz');
  }
  function prepare(){
    const token=screen('Prepare your Tittle',method==='smart'?3:2);
    if(method==='smart'){
      cue(main,['white']);const list=node(main,'ol');
      node(list,'li','Turn on your Tittle.');
      node(list,'li','Hold the power button for 5 seconds. Release when you see the white waterfall animation.');
      const network=node(main,'p','Home Wi-Fi · 2.4 GHz: ','smart-network');
      node(network,'bdi',draft.ssid);
      passwordWarning();
      connectButton(token);
    }else{
      node(main,'p','Start with your Tittle turned on.');const pair=node(main,'div','','setup-pair');
      cue(pair,['white']);node(pair,'span','→').setAttribute('aria-hidden','true');cue(pair,['yellow']);
      const list=node(main,'ol');
      node(list,'li','Hold the power button for 5 seconds. Release when you see the white waterfall animation.');
      node(list,'li','Hold again for 3 seconds. Release when you see the yellow waterfall animation.');
      node(list,'li','Join Tittle-AP in Wi-Fi settings. Stay connected without internet, then return here.');

      const settingsButton=settings('Open Wi-Fi settings',checkAP);onReturn(checkAP);
      if(winAPPrepare || macHost){
        const slot=node(main,'div','','ap-inline-ready');
        const send=connectButton(token,'Send Wi-Fi details to Tittle');send.disabled=true;
        inlineAP={token,slot,send,settingsButton,checking:false};
      }
    }
    cancelButton();
  }
  async function checkAP(){
    if(!requireDraft())return;
    // Recovery cannot reuse a previous hotspot check.
    if((winAPPrepare || macHost) && !inlineAP)prepare();
    const panel=inlineAP;
    if(panel?.checking)return;
    const token=panel?panel.token:waiting('Checking Wi-Fi…');
    if(panel){panel.checking=true;panel.send.disabled=true;status.textContent=macHost?'Checking your connection to Tittle-AP…':verifyingAP;}

    if(macWifiAutofill){
      const state=await macPermission();if(!live(token))return;
      if(state!=='allowed')return permission(checkAP,state==='undecided');
    }
    let ready=false,reason,hotspot;
    try{
      const result=winAPPrepare?await api('setup/ap-prepare',{},controller.signal):await api('setup/ap-check',undefined,controller.signal);
      ready=result.ready===true;reason=result.reason;hotspot=result;
    }catch(error){
      if(!live(token))return;
      if(winAPPrepare){
        reason=error?.name==='TimeoutError'?'lookup-timeout':'lookup-failed';
        uiNote(reason,error?.status);
      }
    }
    if(!live(token))return;
    if(!ready)return wrongWifi(checkAP,true,reason);
    if(!requireDraft())return;
    if(!panel)screen('Connect your Tittle',3);
    const info=node(panel?.slot ?? main,'div','','setup-data');
    node(info,'b','Tittle-AP');node(info,'p','Connected to the temporary hotspot');
    const rows=[];
    if(validMac(hotspot.bssid))rows.push(['Hotspot BSSID',hotspot.bssid]);
    if(validIp(hotspot.localIp))rows.push(['Local IP address',hotspot.localIp]);
    if(rows.length){
      const more=node(info,'details');node(more,'summary','Network details');pairs(more,rows);
    }
    if(panel){
      node(panel.slot,'p','After sending, keep Lumatess in front until prompted.');
      pendingReturn=null;panel.checking=false;status.textContent='';panel.settingsButton.remove();
      actions.querySelector('[data-retry]')?.remove();panel.send.disabled=false;
      return;
    }
    connectButton(step);cancelButton();
  }
  function pendingMacAccess(){
    const token=screen('Enable Location Services',draft?2:undefined);
    node(main,'p','Allow location access when macOS asks so Lumatess can check Wi-Fi. You can review access in System Settings → Privacy & Security → Location Services.');
    retry(checkSmart);settings('Open Location Services',checkSmart,true,'secondary');
    cancelButton();onReturn(checkSmart);
    // The native owner survives a late decision. These are passive reads:
    // the native adapter has already spent its single request for this run.
    let reads=0;
    async function follow(){
      if(!live(token) || document.hidden || !document.hasFocus())return;
      const state=await macPermission();if(!live(token) || document.hidden || !document.hasFocus())return;
      if(state!=='undecided')return checkSmart();
      if(++reads<30)timer=setTimeout(follow,3000);
    }
    timer=setTimeout(follow,3000);
  }
  async function requestWindowsAccess(check){
    if(document.hidden || !document.hasFocus())return smartHelp('unavailable',check);
    const token=screen('Check location access',draft?2:undefined);
    node(main,'p','Windows may ask for location access because nearby Wi-Fi networks can reveal your location.');
    node(main,'p','If prompted, allow access so Lumatess can check Wi-Fi.');
    cancelButton();uiNote('access-request');
    let state;
    try{state=await nativeVisit.requestWifiAccess();}catch{state='unavailable';}
    if(!live(token) || (draft && !requireDraft()))return;
    if(state==='pending')return smartHelp('pending',check);
    requestedAccess=true;
    if(state==='allowed')uiNote('access-allowed');
    else if(state==='denied')uiNote('access-denied');
    else uiNote('access-unavailable');
    // A WinRT capability failure is not proof of a WLAN denial. The next
    // read must still verify the link; a grant alone never supplies an address.
    const resume=()=>state==='denied'?smartHelp('denied',check):check();
    if(document.hidden || !document.hasFocus()){
      onReturn(resume);pendingReturn.left=true;retry(resume);return;
    }
    return resume();
  }
  async function checkSmart(){
    if(draft && !requireDraft())return;
    if(document.hidden || !document.hasFocus())return smartHelp('unavailable',checkSmart);
    const token=waiting(macWifiAutofill?'Checking your network…':'Checking Wi-Fi…');
    async function inventory(){
      try{return await api('setup/smart-networks',undefined,controller.signal);}
      catch(error){if(live(token))uiNote('read-failed',error?.status);}
    }
    // Read the native sender inventory before asking for Wi-Fi access. An
    // Ethernet-only Mac needs neither Core Location consent nor a Wi-Fi join.
    let data=await inventory();
    if(!live(token))return;
    if(document.hidden || !document.hasFocus() || !data)return smartHelp('unavailable',checkSmart);
    if(macWifiAutofill && !hasMacEthernet(data?.networks)){
      const state=await macPermission();if(!live(token))return;
      if(['disabled','denied','restricted'].includes(state))return smartHelp('denied',checkSmart);
      if(state==='undecided')return pendingMacAccess();
      if(state!=='allowed')return smartHelp('unavailable',checkSmart);
      data=await inventory();if(!live(token))return;
    }
    const rows=data?.networks;
    if(!Array.isArray(rows) || !rows.every(n=>n && validIp(n.localIp) && validName(n.interface) &&
      typeof n.choice==='string' && /^[a-f0-9]{64}$/.test(n.choice)) || new Set(rows.map(n=>n.choice)).size!==rows.length)
      return smartHelp('unavailable',checkSmart);
    function log(event,row){
      
      if(Number.isSafeInteger(data.pickerLog))void api('setup/picker-log',{picker:data.pickerLog,event,index:rows.indexOf(row)}).catch(()=>{});
    }
    const networks=rows.filter(n=>!n.blocked && n.ssid!=='Tittle-AP' && (n.wired===true ||
      (n.band==='2.4' && !n.crossBand) || (['5','6'].includes(n.band) && n.crossBand===true && n.ssid && validMac(n.bssid))));
    const wired=networks.some(n=>n.wired);
    // A quick Smart click can cancel the chooser's hardware probe. Keep
    // hardware presence separate from the current Smart radio state.
    if(smartReceiverCheck && wired && !networks.some(n=>!n.wired) && winAPPrepare){
      const presence=await api('setup/ap-wifi-presence',undefined,controller.signal).catch(()=>null);
      if(!live(token))return;
      apWifiAvailable=presence?.apWifiAvailable!==false;
    }
    if(smartReceiverCheck && !requestedAccess && requestAtEntry(apWifiAvailable,data.link))return requestWindowsAccess(checkSmart);
    const problem=entryProblem(data,wired,apWifiAvailable);
    if(problem)return smartHelp(problem,checkSmart,undefined,wired);
    if(!networks.length)return smartHelp(linkProblem(data),checkSmart);
    log('displayed',networks.length===1?networks[0]:null);
    async function inspect(sender){
      if(!sender)return;
      if(document.hidden || !document.hasFocus())return smartHelp('unavailable',checkSmart);
      const macWired=macWifiAutofill && sender.wired===true;
      const generation=waiting(macWired?'Checking Ethernet…':'Checking Wi-Fi…');log('confirmed',sender);
      if(smartReceiverCheck || macWired){
        let ready=false;
        try{ready=(await api('setup/smart-prepare',{choice:sender.choice},controller.signal)).ready===true;}catch{}
        if(!live(generation))return;
        if(!ready){
          
          screen('Check your network');
          node(main,'p',macWired?'Check your Ethernet connection and allow Lumatess to use the local network.':'Couldn’t open the reply port on a Private network. Check your connection and allow Lumatess on Private networks only.');
          retry(checkSmart);if(!sender.wired)settings('Open Wi-Fi settings',checkSmart,false,'secondary');
          cancelButton();onReturn(checkSmart);return;
        }
      }
      // A fresh, observed association proves Windows permitted a Wi-Fi read.
      // A wired preflight alone cannot clear an earlier scan refusal.
      if(!sender.wired && sender.ssid && validMac(sender.bssid))access.blocked=false;
      if(draft){
        if(!requireDraft())return;
        if(sameDraftLink(draft.sender,sender)){
          draft.sender=sender;return accessPoint(true);
        }
        forgetDraft();
      }
      let names=[];
      if((macWired && sender.manualOnly===true) || (smartReceiverCheck && manualEthernet(sender.wired,data.link,apWifiAvailable))){
        if(access.blocked)return smartHelp('denied',checkSmart);
        // Keep this choice local to the verified sender and its draft. The
        // manual target never changes the network pin or enables AP setup.
        sender={...sender,manualOnly:true};
      }else if(apWifiAvailable && (smartReceiverCheck || macWifiAutofill)){
        if(document.hidden || !document.hasFocus())return smartHelp('unavailable',checkSmart);
        let report;
        try{report=await api('setup/smart-radios',{choice:sender.choice,mode:'names'},controller.signal);}catch{}
        if(!live(generation))return;
        const reason=report?.status || 'unavailable';
        // Mac Ethernet never uses a scan as connection evidence. An
        // unavailable suggestion must not cause a permission prompt or retry.
        if(macWired && !['ok','recent','no-match'].includes(reason)){
          sender={...sender,manualOnly:true};
        }else{
          access=accessRecovery(access,reason);
          if(nameReadProblem(reason,sender.wired,access.blocked))
            return smartHelp(reason,checkSmart,access,sender.wired===true);
        }
        if(['ok','recent'].includes(reason) && Array.isArray(report.names))names=report.names;
      }else if(access.blocked)return smartHelp('denied',checkSmart);
      if(document.hidden || !document.hasFocus())return smartHelp('unavailable',checkSmart);
      homeHint=homeSuggestion(sender,networks);
      const input=details(sender);
      if(names.length)namePicker(input,names);
    }
    if(networks.length===1)return inspect(networks[0]);
    const mixed=networks.some(n=>n.wired);
    const generation=screen(mixed?'Choose your network':'Choose your Wi-Fi');
    const picker=field(mixed?'Network interface':'Connected Wi-Fi adapter','select');node(picker,'option','Choose an adapter…').value='';
    for(const n of networks)node(picker,'option',`${n.wired?'Ethernet · '+n.interface:n.ssid || n.interface} · ${n.localIp}`).value=n.choice;
    const selected=()=>networks.find(n=>n.choice===picker.value);
    const next=button(actions,mixed?'Continue':'Check Wi-Fi',()=>{if(live(generation))void inspect(selected());},'primary');next.disabled=true;
    picker.addEventListener('change',()=>{next.disabled=!selected();log('selected',selected());});cancelButton();
  }
  // Use an explicit list instead of relying on the host's datalist popup.
  // The arrow always shows all names, including when Wi-Fi was prefilled.
  function namePicker(input,names){
    const label=input.parentElement,wrap=document.createElement('div');
    wrap.className='ssid-picker';label.replaceWith(wrap);wrap.append(label);
    const toggle=button(wrap,'',()=>{input.focus();if(list.hidden)show('');else hide();},'ssid-toggle');
    toggle.tabIndex=-1;toggle.setAttribute('aria-label','Choose a nearby Wi-Fi network');
    const list=node(wrap,'div','','ssid-options');list.id='setup-wifi-names';
    list.setAttribute('role','listbox');list.setAttribute('aria-label','Nearby 2.4 GHz networks');
    const placeholder=input.placeholder;
    input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');
    input.setAttribute('aria-controls',list.id);
    let index=-1;
    function hide(){
      list.hidden=true;index=-1;input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded','false');
    }
    function chooseName(name){
      hide();input.focus();
      if(input.value!==name){input.value=name;input.dispatchEvent(new Event('input',{bubbles:true}));}
    }
    function show(filter){
      hide();list.replaceChildren();
      for(const name of names){
        if(!name.toLowerCase().includes(filter.toLowerCase()))continue;
        const item=node(list,'div',name);item.id=list.id+'-'+list.childElementCount;
        item.setAttribute('role','option');item.setAttribute('aria-selected','false');item.dir='auto';
        item.addEventListener('click',()=>chooseName(name));
      }
      if(list.childElementCount){list.hidden=false;input.setAttribute('aria-expanded','true');}
    }
    function update(values){
      hide();list.replaceChildren();names=values;
      toggle.hidden=!names.length;
      input.placeholder=names.length?'Choose or type a Wi-Fi name':placeholder;
    }
    update(names);
    wrap.addEventListener('mousedown',event=>{if(event.target!==input)event.preventDefault();});
    input.addEventListener('blur',hide);
    input.addEventListener('input',event=>{if(event.isTrusted && !event.isComposing)show(input.value);});
    input.addEventListener('keydown',event=>{
      if(event.isComposing || !names.length)return;
      const down=event.key==='ArrowDown';
      if(down || event.key==='ArrowUp'){
        event.preventDefault();if(list.hidden)show('');
        const items=list.children;
        if(index>=0)items[index].setAttribute('aria-selected','false');
        index=down?(index+1)%items.length:index<=0?items.length-1:index-1;
        items[index].setAttribute('aria-selected','true');
        input.setAttribute('aria-activedescendant',items[index].id);items[index].scrollIntoView({block:'nearest'});
      }else if(event.key==='Enter' && index>=0){
        event.preventDefault();chooseName(list.children[index].textContent);
      }else if(event.key==='Escape' && !list.hidden){event.preventDefault();event.stopPropagation();hide();}
    });
    return update;
  }
  function radioNotice(hint,message,automatic=false){
    hint.classList.toggle('auto-selected',automatic);
    hint.textContent=message;
  }
  function radioPicker(sender,token,radio,area,advanced,update,search){
    const hint=node(area,'p','','setup-hint');hint.setAttribute('role','status');
    area.prepend(hint);
    const controls=node(advanced,'div','','smart-radios');
    advanced.insertBefore(controls,radio.parentElement);
    const select=node(controls,'select');select.setAttribute('aria-label','2.4 GHz access point');select.hidden=true;
    const refresh=button(controls,'Refresh access points',event=>{
      if(event.isTrusted && !document.hidden && document.hasFocus())void lookup(true);
    },'secondary');
    const requested=draft.ssid;
    const remedies=node(area,'div','','smart-radios');
    area.insertBefore(remedies,advanced);
    const reselect=()=>{
      if(!valid() || document.hidden || !document.hasFocus())return;
      draft.bssid=edited?radio.value:undefined;draft.manual=edited;
      void openSettings(token,checkSmart,false);
    };
    let edited=Boolean(draft.manual),seenAt=0,recentMatch=false;
    const valid=()=>live(token) && requireDraft() && draft.ssid===requested && draft.sender===sender;
    const explanation=document.createElement('p');
    function reset(){select.hidden=true;select.replaceChildren();explanation.remove();}
    function selection(count,recent){
      if(recent){
        radioNotice(hint,'Selected a recent 2.4 GHz match. Check it in Advanced Wi-Fi settings.');
        return;
      }
      radioNotice(hint,sender.wired?'Selected automatically':'2.4 GHz access point selected automatically.',true);
      if(count>1){
        explanation.textContent=`${count} matching access points found. We selected the strongest signal at this ${macHost?'Mac':'PC'}.`;
        remedies.append(explanation);
      }
    }
    radio.addEventListener('input',()=>{
      edited=true;select.value='';explanation.remove();
      radioNotice(hint,radio.value?'Using a manually entered address.':
        select.hidden?'Enter an address or refresh access points.':'Enter an address or choose Automatic.');
    });
    select.addEventListener('change',event=>{
      if(!event.isTrusted || !valid() || !select.value || refresh.disabled)return;
      if(performance.now()-seenAt>30000){reset();radioNotice(hint,'Refresh to check these access points again.');return;}
      edited=select.value!=='auto';
      radio.value=edited?select.value:select.options[1].value;
      draft.manual=edited;update(false);
      if(edited){explanation.remove();radioNotice(hint,'Using the selected access point.');}
      else selection(select.options.length-1,recentMatch);
    });
    async function lookup(active,allowDelay=true,initial=false){
      if(!valid() || refresh.disabled || (sender.wired && !active))return;
      if(!edited)radio.value='';
      reset();refresh.disabled=true;update(true);
      title.textContent='Select an access point';controls.append(refresh);remedies.replaceChildren();
      const started=performance.now();
      radioNotice(hint,'Looking for 2.4 GHz access points…');
      let report;
      try{report=await api('setup/smart-radios',{choice:sender.choice,ssid:requested,refresh:active},controller.signal);}catch{}
      if(!valid())return;
      if(macWifiAutofill && !sender.wired && report?.status==='unavailable'){
        const state=await macPermission();if(!valid())return;
        if(['denied','disabled','restricted'].includes(state))report={status:'denied',radios:[]};
      }
      const foreground=!document.hidden && document.hasFocus();
      // A quick return from Settings can precede the service's scan cooldown.
      // Wait once for the original limit, never re-open Settings from a timer.
      const unavailable=initial && macHost && !sender.wired && report?.status==='unavailable';
      if(active && foreground && allowDelay && (report?.status==='cooldown' || unavailable)){
        hint.textContent=unavailable?'Access points aren’t available yet. Checking again shortly…':'Waiting a few seconds to check Wi-Fi again…';
        const owner=controller.signal;
        const detach=()=>{window.removeEventListener('blur',cancel);document.removeEventListener('visibilitychange',visibility);owner.removeEventListener('abort',cancel);};
        const cancel=()=>{clearTimeout(retryTimer);detach();if(!live(token))return;
          refresh.disabled=false;advanced.open=true;hint.textContent='Refresh to check Wi-Fi again.';update(false);};
        const visibility=()=>{if(document.hidden)cancel();};
        const retryTimer=timer=setTimeout(()=>{
          detach();if(!valid())return;
          refresh.disabled=false;
          if(!document.hidden && document.hasFocus())void lookup(true,false);
          else {advanced.open=true;hint.textContent='Refresh to check Wi-Fi again.';update(false);}
        },unavailable?Math.max(0,5000-(performance.now()-started)):5000);
        if(unavailable){window.addEventListener('blur',cancel);document.addEventListener('visibilitychange',visibility);}
        owner.addEventListener('abort',cancel,{once:true});
        return;
      }
      refresh.disabled=false;
      const result=radioHintModel(report?.radios,{ssid:draft.ssid,requested,value:radio.value,edited,elapsed:performance.now()-started});
      const reason=report?.status;
      const invalidHit=['ok','recent'].includes(reason) && !result.options.length;
      if(macHost && sender.wired && !result.options.length){
        advanced.open=true;
        hint.textContent='Enter the 2.4 GHz access point address from your router settings.';
        update(false);return;
      }
      access=accessRecovery(access,invalidHit?'invalid':reason);
      if(access.pane || access.blocked || reason==='changed' || reason==='timeout'){
        draft.bssid=edited?radio.value:undefined;draft.manual=edited;
        const recheck=sender.wired || reason==='timeout'?()=>accessPoint(true):checkSmart;
        if(reason==='timeout' && !access.blocked){
          screen('Wi-Fi search timed out',2);
          node(main,'p','The search didn’t finish. Try again in a moment.');
          retry(recheck);cancelButton();return;
        }
        // Never loop on an outdated station or turn an incomplete check into
        // permission help. A changed wireless link needs a fresh inventory.
        return smartHelp(reason,recheck,access);
      }
      if(!foreground){
        advanced.open=true;hint.textContent='Refresh to check Wi-Fi again.';update(false);return;
      }
      if(!result.options.length){
        if(['no-match','other-band','no-adapter'].includes(reason)){
          const missing=reason==='no-adapter';
          title.textContent=missing?'Enter the access point':'No 2.4 GHz match';
          if(!sender.wired && !missing){
            node(remedies,'p','If your 2.4 GHz network has a different name, connect to that network.');
            button(remedies,'Open Wi-Fi settings',event=>{if(event.isTrusted)reselect();},'secondary');
          }
          // Keep Refresh reachable without requiring technical knowledge.
          remedies.append(refresh);
        }
        hint.textContent=scanMessage(report?.status)+(edited && radio.value?' Your entry was kept.':'');
        if(!radio.value)advanced.open=true;
        update(false);return;
      }
      seenAt=started;recentMatch=report.status==='recent';
      node(select,'option','Automatic · strongest signal here').value='auto';
      for(const item of result.options){
        node(select,'option',`${requested} · ${item.bssid.toUpperCase()} · ${item.dbm} dBm`).value=item.bssid.toUpperCase();
      }
      select.hidden=false;
      if(result.suggestion){
        radio.value=result.suggestion.toUpperCase();select.value='auto';
        selection(result.options.length,recentMatch);
      }else{
        select.value=radio.value.toUpperCase();
        hint.textContent='Your entry was kept. Choose Automatic to use the strongest signal here.';
      }
      update(false);
    }
    if(search || access.blocked)void lookup(true,true,true);
    else hint.textContent='Using the selected 2.4 GHz access point.';
  }
  function details(sender){
    uiNote('form');
    const token=screen(sender?'Your home Wi-Fi':'Your Wi-Fi',1);
    if(!sender)node(main,'p','Enter your 2.4 GHz home Wi-Fi details first');
    else if(macHost && sender.wired)node(main,'p','Use Ethernet only on a trusted network. Keep it connected and enter your home Wi-Fi name.');
    else if(sender.manualOnly)node(main,'p','Keep Ethernet connected. Type your 2.4 GHz home Wi-Fi name.');
    else node(main,'p',sender.wired?'Choose or type your home Wi-Fi name. Keep Ethernet connected.':'Check the Wi-Fi name, then enter your password.');
    const ssid=field('Wi-Fi name (SSID)');
    ssid.value=draft?.ssid ?? (sender?.ssid || homeHint);
    homeHint='';
    const password=field('Wi-Fi password','password');
    password.setAttribute('autocorrect','off');
    const visibility=node(main,'label','','show-password');
    const toggle=node(visibility,'input');toggle.type='checkbox';toggle.autocomplete='off';
    node(visibility,'span','Show password');
    passwordVisibility(password,toggle,controller.signal);
    // Entry itself is untimed. Clear an unattended password without losing
    // the network fields. Edits after Continue still share the draft deadline.
    let idleTimer,secretUntil,expiredPassword=false;
    function clearIdleSecret(){
      if(!live(token) || !secretUntil)return;
      password.value='';secretUntil=undefined;expiredPassword=true;proceed.disabled=true;
      status.textContent='Password cleared after inactivity. Enter it again to continue.';
    }
    function armIdleExpiry(){
      clearTimeout(idleTimer);
      secretUntil=undefined;expiredPassword=false;enable();
      if(password.value && !draft){
        secretUntil={expires:performance.now()+draftLifetime,wallExpires:Date.now()+draftLifetime};
        idleTimer=setTimeout(clearIdleSecret,draftLifetime);
      }
    }
    password.addEventListener('input',armIdleExpiry);
    cleanups.push(()=>clearTimeout(idleTimer));
    if(draft){
      password.value=draft.password;
      // The form now owns the text; only the original expiry is retained.
      delete draft.password;
    }
    passwordWarning();
    function invalid(input,message){uiNote('invalid');status.textContent=message;input?.focus();}
    const proceed=button(actions,'Continue',event=>{
      if(!event.isTrusted || !live(token) || job || ticket || beginning || revoked || document.hidden || !document.hasFocus())return;
      if(draft && !requireDraft())return;
      if(secretUntil && !withinDraftWindow(secretUntil,performance.now(),Date.now()))return clearIdleSecret();
      const network=ssid.value;
      if(!network || network==='Tittle-AP' || !network.trim() || bytes(network)>32 || /[\0\r\n\uD800-\uDFFF]/u.test(network))
        return invalid(ssid,'Enter your home Wi-Fi name (1–32 bytes).');
      if(sender?.ssid && sender.ssid!==network)return invalid(ssid,'Use the Wi-Fi name of the connected network.');
      if(expiredPassword)return invalid(password,'Enter your Wi-Fi password again.');
      const size=bytes(password.value);
      if((size && (size<8 || size>63)) || /[\0\r\n\uD800-\uDFFF]/u.test(password.value))return invalid(password,'Use 8–63 bytes, or leave blank for an open network.');
      const keep=sender && draft?.ssid===network && draft.manual;
      saveDraft(sender,network,keep?draft.bssid:undefined,password.value);
      if(sender){draft.manual=Boolean(keep);return accessPoint(true);}
      prepare();
    },'primary');
    const openWifi=sender?.ssid?button(actions,'Open Wi-Fi settings',event=>{
      if(event.isTrusted && live(token) && sender.ssid!==ssid.value)void openSettings(token,checkSmart,false);
    },'primary'):null;
    if(openWifi)openWifi.hidden=true;
    const enable=()=>{proceed.disabled=expiredPassword || password.disabled || !ssid.value.trim();};
    let clearedForChange=false;
    ssid.addEventListener('input',()=>{
      // Changing the target must never carry a secret to another network.
      if(password.value){
        password.value='';clearTimeout(idleTimer);secretUntil=undefined;expiredPassword=false;
        clearedForChange=true;
        toggle.checked=false;password.type='password';
      }
      const mismatch=Boolean(sender?.ssid && ssid.value && sender.ssid!==ssid.value);
      password.disabled=toggle.disabled=mismatch;
      if(openWifi){openWifi.hidden=!mismatch;proceed.hidden=mismatch;}
      status.textContent=mismatch?'Connect to this Wi-Fi network in Settings, then return here.':
        expiredPassword?'Enter your Wi-Fi password again.':clearedForChange?'Network changed. Enter the new password, or leave it blank for an open network.':'';
      if(mismatch)onReturn(checkSmart);else pendingReturn=null;
    });
    password.addEventListener('input',()=>{clearedForChange=false;status.textContent='';});
    ssid.addEventListener('input',enable);enable();
    if(!sender && !draft){
      let edited=false;
      ssid.addEventListener('input',()=>{edited=true;});
      const updateNames=namePicker(ssid,[]);
      async function readNames(refresh){
        if(!winAPPrepare && !macWifiAutofill)return [];
        try{
          const data=await api('setup/ap-names',{refresh},controller.signal);
          if(Array.isArray(data.names))return data.names;
        }catch{} // Optional suggestions must never block manual entry.
        return [];
      }
      const check=button(actions,'Check Wi-Fi',async()=>{
        if(!live(token) || check.disabled || document.hidden || !document.hasFocus())return;
        check.disabled=true;
        const [names,data]=await Promise.all([readNames(true),api('setup/ap-home-hint',{},controller.signal).catch(()=>null)]);
        if(!live(token))return;
        check.disabled=false;
        if(document.hidden || !document.hasFocus())return;
        updateNames(names);
        // A late suggestion must not replace an edit or change a password's target.
        if(edited || password.value || expiredPassword)return;
        if(data?.ssid && typeof data.ssid==='string' && data.ssid!=='Tittle-AP'){
          ssid.value=data.ssid;enable();status.textContent='';
        }else status.textContent=names.length?'Choose or type your home Wi-Fi name.':'Enter the name of your home Wi-Fi manually.';
      },'secondary');
      check.disabled=true;
      void readNames(false).then(names=>{
        if(!live(token))return;
        check.disabled=false;
        if(!document.hidden && document.hasFocus())updateNames(names);
      });
    }
    cancelButton();
    return ssid;
  }
  function accessPoint(search){
    if(method!=='smart' || !requireDraft())return;
    const {sender,ssid}=draft;
    const manualOnly=sender.wired && sender.manualOnly===true;
    const token=screen('Select an access point',2);
    if(manualOnly)title.textContent='Enter the access point';
    const card=node(main,'div','','setup-data');node(card,'bdi',ssid);
    node(card,'p',sender.wired?'2.4 GHz · Using Ethernet':'Your Tittle uses 2.4 GHz Wi-Fi.');
    if(manualOnly)node(card,'p','Enter the 2.4 GHz BSSID from your router settings, not the Ethernet address.');
    const more=node(main,'details');node(more,'summary','Network details');
    if(sender.wired){
      pairs(more,[['Network interface',sender.interface],['Local IP address',sender.localIp],['Ethernet',macHost?'Wired connection':'Private network']]);
    }else{
      pairs(more,[['Connected access point (BSSID)',sender.bssid || 'Not available'],['Local IP address',sender.localIp],['Interface',sender.interface]]);
      if(sender.crossBand){
        node(more,'p',`${macHost?'This Mac':'This PC'} is connected at ${sender.band} GHz.`);
        node(main,'p','Both bands must use the same Wi-Fi name and password.');
      }
      if(!sender.ssid || !sender.bssid)node(main,'p','Check your router settings. We can’t verify both Wi-Fi details automatically. Use Discover in Settings after setup.');
    }
    const area=node(main,'div','','smart-radios');
    const advanced=node(area,'details');node(advanced,'summary','Advanced Wi-Fi settings');
    const radio=field('Access point address (BSSID)','text',advanced);
    if(sender.wired)advanced.append(more);
    radio.value=draft.bssid ?? (sender.crossBand?'':sender.bssid || '');
    let pending=false;
    function update(waiting){
      pending=waiting;
      proceed.disabled=pending || access.blocked || !validMac(radio.value) || radio.value==='02:00:00:00:00:00';
    }
    function invalid(message){
      advanced.open=true;uiNote('invalid');status.textContent=message;radio.focus();
    }
    radio.addEventListener('beforeinput',event=>{
      const at=radio.selectionStart;
      if(at!==radio.selectionEnd)return;
      // Include the adjacent digit when deleting an automatic separator.
      if(event.inputType==='deleteContentBackward' && at>=2 && radio.value[at-1]===':')radio.setSelectionRange(at-2,at);
      if(event.inputType==='deleteContentForward' && radio.value[at]===':')radio.setSelectionRange(at,at+2);
    });
    radio.addEventListener('input',()=>{
      const edit=formatRadio(radio.value,radio.selectionStart);
      if(!edit){status.textContent='Use 12 hexadecimal digits for the BSSID.';return;}
      radio.value=edit.text;radio.setSelectionRange(edit.caret,edit.caret);status.textContent='';
    });
    radio.addEventListener('input',()=>{draft.manual=true;update(pending);});
    const proceed=button(actions,'Continue',event=>{
      if(!event.isTrusted || !live(token) || pending || access.blocked || document.hidden || !document.hasFocus() || !requireDraft())return;
      const bssid=radio.value;
      if(!validMac(bssid) || bssid==='02:00:00:00:00:00')return invalid('Check the 2.4 GHz access point address (BSSID) in your router settings.');
      if(sender.crossBand && bssid.toLowerCase()===sender.bssid.toLowerCase())return invalid('Choose the 2.4 GHz access point, not the current connection.');
      if(!matchesSender(sender,ssid,bssid))return invalid('Use the BSSID of the connected 2.4 GHz network.');
      draft.bssid=bssid;prepare();
    },'primary');
    cancelButton();update(false);
    if(sender.crossBand || (sender.wired && !manualOnly)){
      radioPicker(sender,token,radio,area,advanced,update,search);
    }else{
      advanced.open=!radio.value;
      const note=node(area,'p','','setup-hint');note.setAttribute('role','status');
      area.prepend(note);
      const connected=node(area,'p','Your '+(macHost?'Mac':'PC')+' is already connected to this access point.');
      area.insertBefore(connected,advanced);
      function describeAddress(){
        const automatic=Boolean(radio.value && !draft.manual && sender.bssid && !sender.wired);
        connected.hidden=!automatic;
        radioNotice(note,automatic?'2.4 GHz access point selected automatically.':radio.value?
          'Using a manually entered address.':'Enter the 2.4 GHz address from your router settings below.',automatic);
      }
      describeAddress();radio.addEventListener('input',describeAddress);
    }
  }
  function connectButton(token,label='Connect'){
    return button(actions,label,event=>{
      if(event.currentTarget.disabled)return;
      if(!event.isTrusted || !live(token) || job || ticket || beginning || revoked || !document.hasFocus() || document.hidden)return;
      if(!requireDraft())return;
      if(method==='smart' && access.blocked)return;
      // The owner may leave the form to check router settings. Arm only on
      // this explicit gesture, never on focus, a poll or a late receipt.
      if(window.lumatessBeginSetup(uiNote)!=='ok'){
        uiNote('handoff-busy');
        status.textContent=`Nothing sent. Wait for device checks to finish, then choose ${label}.`;
        return;
      }
      const {sender,ssid,bssid,password}=draft;
      homeNetwork=ssid;
      if(winAPPrepare && method==='ap')holdForUnsentRetry();else forgetDraft();
      void start({method,ssid,password,...(sender?{choice:sender.choice,bssid}:{}),confirmed:true});
    },'primary');
  }
  async function lifetime(request){
    let timeout;
    try{return await Promise.race([request,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error()),3000);})]);}
    finally{clearTimeout(timeout);}
  }
  async function releaseSmart(){
    const id=ticket;
    if(!id)return true;
    try{
      if(await lifetime(nativeVisit.revoke(id))!==true)return false;
      if(ticket===id)ticket=null;
      return true;
    }catch{return false;}
  }
  function invalidate(){
    forgetDraft();
    if(!revoked){revoked=true;window.lumatessCancelSetup();}
  }
  function unresolvedVisit(){
    uiNote('cancel-unknown');unresolved=true;invalidate();screen('Cancellation could not be confirmed');
    node(main,'p','Check cancellation here or quit Lumatess. A command already sent cannot be recalled.');
    button(actions,'Check cancellation',async()=>{
      if(cancelling)return;
      cancelling=true;
      try{if(!await releaseSmart())return;unresolved=false;done('interrupted');}
      finally{cancelling=false;}
    });
  }
  function close(){
    if(!dialog.open || cancelling || unresolved)return;
    invalidate();
    if(ticket && job && ['sending','smart-checking','ap-await-purple','ap-rejoin'].includes(job.state))return void cancelJob();
    if(ticket){
      cancelling=true;clear();
      void releaseSmart().then(ok=>{cancelling=false;if(!ok)return unresolvedVisit();dismiss();});
    }else dismiss();
  }
  function dismiss(){homeHint='';homeNetwork='';uiNote('closed');clear();dialog.close();job=null;launch.focus();}
  function accept(data){
    if(!data || typeof data.id!=='string' || !data.id || (job && data.id!==job.id))throw Error();
    const smart=['smart-checking','smart-not-sent','completed','completion-unconfirmed'];
    if(smart.includes(data.state) && (method!=='smart' || !validIp(data.ip)))throw Error();
    if(typeof data.state!=='string' || (data.state.startsWith('ap-') && method!=='ap'))throw Error();
    const attempted=job?.attempted===true || data.attempted===true;
    const apFailure=winAPPrepare && method==='ap' && data.state==='failed' && data.attempted===false &&
      !attempted && !data.ambiguous && typeof data.apFailure==='string' && Object.hasOwn(apIssues,data.apFailure)
      ? data.apFailure : undefined;
    if(attempted || data.ambiguous || (data.state!=='sending' && !apFailure))forgetDraft();
    if(data.state==='ap-rejoin' && (typeof data.prompt!=='string' || !data.prompt))throw Error();
    
    job={id:data.id,state:data.state,ip:data.ip,attempted,ambiguous:data.ambiguous===true,apFailure,prompt:data.prompt,linkChecking:data.linkChecking===true,rejoinReason:data.rejoinReason};
  }
  async function start(payload){
    const windowsAP=winAPPrepare && method==='ap';
    const token=waiting(windowsAP?verifyingAP:'Connecting to your Tittle…',4);
    let posted=false;
    try{
      const begin=beginning=nativeVisit.begin(method);
      // If the IPC result arrives after close or a timeout, revoke only its own
      // unused ticket. Never post credentials from a stale visit.
      begin.then(id=>{if(!live(token) && id)void nativeVisit.revoke(id).catch(()=>{});},()=>{});
      const id=await lifetime(begin);
      if(!live(token))return;
      if(id===false){
        uiNote('start-refused');
        choose();status.textContent='No Wi-Fi details were sent. Keep Lumatess in front and choose a setup method.';return;
      }
      if(typeof id!=='string' || !id)throw Error();
      ticket=id;payload.operation=id;
      if(!document.hasFocus())throw Error();
      posted=true;
      const pending=api('setup/start',payload,controller.signal);
      delete payload.password;delete payload.ssid;
      const data=await pending;
      if(!live(token))return;
      accept(data);
      if(job.state!=='sending' || await lifetime(nativeVisit.delivered(id))!==true)throw Error();
      if(!live(token))return;
      deadline=performance.now()+(method==='ap' ? apVisitMs : 90000);result();
    }catch(error){
      if(!live(token))return;
      forgetDraft();
      uiNote('start-error',error?.status);
      const ok=await releaseSmart();if(!live(token))return;
      if(!ok)return unresolvedVisit();
      if(!posted || [400,409,422].includes(error.status)){
        job=null;
        if(error.status===422){
          screen(smartReceiverCheck?'Network changed':'Wi-Fi changed');node(main,'p','Reconnect to your network, then check it again. No details were sent.');
          button(actions,apWifiAvailable?'Check Wi-Fi':'Check network',checkSmart,'primary');cancelButton();return;
        }
        choose();status.textContent='Nothing sent. Check your 2.4 GHz Wi-Fi and app permissions.';return;
      }
      unknownStart=true;done('interrupted');
    }finally{beginning=null;delete payload.password;delete payload.ssid;}
  }
  function done(key,device){
    forgetDraft();
    uiNote(key);
    const receipt=validIdentity(device) && (Object.hasOwn(followup,key) || key==='save-failed');
    const [heading,message]=outcomes[key] || outcomes.interrupted;
    const resultTitle=recovering()?(key==='ok'?'Tittle connected and ready':'Check your Tittle'):
      (key==='ok'?'Setup complete':'Setup confirmed');
    const token=screen(receipt?resultTitle:heading);
    if(receipt){
      label.textContent+=method==='ap' && !winAPPrepare && !macHost?' · 6 of 6':' · 5 of 5';
      const image=node(main,'div','','bloom-stage receipt-image');image.setAttribute('aria-hidden','true');
      receiptImage(image,key==='ok');
      if(key==='ok')node(image,'span','✓','receipt-check');
      const card=node(main,'div','','setup-data');node(card,'p','Tittle name');node(card,'b',device.name);
      pairs(card,[['IP address',device.ipAddress],['MAC address',device.macAddress.toUpperCase()],['Firmware',device.firmwareVersionLabel]]);
      node(main,'p',followup[key] || message,key==='ok'?'setup-hint':'setup-warn');
    }else node(main,'p',message);
    const checkIp=key==='smart-unconfirmed' && smartCheckAddress(method,job);
    if(checkIp){
      node(main,'p',`Address checked before Finish: ${checkIp}`,'setup-hint');
      // After the native visit has ended, offer the normal manual check. Never
      // start a request, change a selection, or issue another Finish here.
      button(actions,'Use address in Settings',event=>{
        if(!event.isTrusted || !live(token) || ticket || revoked || cancelling || unresolved ||
           document.hidden || !document.hasFocus() || smartCheckAddress(method,job)!==checkIp)return;
        const address=document.getElementById('connect-address');
        if(!address || address.disabled || address.closest('#device')?.hidden!==false)return;
        close();
        if(dialog.open)return;
        address.value=checkIp;
        address.focus();
      },'secondary');
    }
    button(actions,'Done',()=>{if(live(token)){close();location.hash='#lamp';}},'primary');
  }
  async function stopWith(key){
    const token=step;
    const ok=await releaseSmart();if(!live(token))return;
    if(!ok)return unresolvedVisit();done(key);
  }
  function connectionGuide(){
    cue(main,['blue','orange','purple']);
    for (const meaning of ['Blue: connecting to Wi-Fi','Orange: IP address assigned','Purple: finishing setup'])
      node(main,'div',meaning);
    node(main,'p','Illustration only. Watch the lights on your Tittle.','setup-hint');
  }
  function watch(){
    uiNote('watch');
    screen('Watch your Tittle',4);node(main,'p','Stay connected to Tittle-AP.');
    cue(main,['blue','orange','purple']);
    node(main,'p','When the purple waterfall animation ends on your Tittle, choose Continue.');
    if(macWifiAutofill && job.state==='ap-completed' && validIp(job.ip))
      node(main,'p','If your Mac uses Ethernet on the same trusted home network, keep it connected. After Continue, Lumatess checks the reported address directly. Reconnect to home Wi-Fi only if prompted.');
    if(winAPPrepare && job.state==='ap-completed' && !job.ip)
      node(main,'p','Continue lets Lumatess use Discover on a Private Ethernet connection to verify this Tittle. If none is available, reconnect to your home Wi-Fi for discovery.');
    button(actions,'Continue',returnHome,'primary');cancelButton();
  }
  const recovering=()=>method==='ap' && job?.state==='ap-recovery-offered';
  const homeFailure=()=>recovering()?'recovery-unmatched':'unmatched';
  async function returnHome(failed=false){
    if(method!=='ap' || !ticket || revoked || spent || (!recovering() && job?.state!=='ap-completed'))return;
    if(failed!==true){
      if(!failed?.isTrusted || !failed.currentTarget?.isConnected || document.hidden || !document.hasFocus())return;
      const target=job,started=performance.now(),token=waiting('Checking setup…');
      let data;
      try{data=await api('setup/ap-return',{id:target.id,operation:ticket},controller.signal);}catch{}
      if(!current(target,token))return;
      if(!Number.isInteger(data?.remainingMs) || data.remainingMs<=0)return stopWith(homeFailure());
      target.returnUntil=started+Math.min(setupTiming.home,data.remainingMs);
      // A wired computer may never leave Lumatess. Only Continue starts this check;
      // a not-ready result resumes the same bounded manual return window.
      const macReport=macWifiAutofill && target.state==='ap-completed' && validIp(target.ip);
      target.checkEthernet=(winAPPrepare || macReport) && data.checkEthernet===true;
      if(target.checkEthernet)return claim();
    }
    // An absent wired candidate is normal on a laptop. Show the original
    // Wi-Fi return screen, without a second Continue or a new deadline.
    if(failed===true && job.checkEthernet && (macHost || !job.ip)){
      job.checkEthernet=false;
      failed=false;
    }
    if(!(performance.now()<job.returnUntil))return stopWith(homeFailure());
    uiNote('return-home');
    const token=winAPPrepare?screen('Return to your home network',5):screen('Return to your home Wi-Fi',5);
    dialog.dataset.apReturn='waiting';
    const expiry=setTimeout(()=>{
      if(live(token)){delete dialog.dataset.apReturn;uiNote('home-expired');void stopWith(homeFailure());}
    },Math.ceil(job.returnUntil-performance.now()));
    cleanups.push(()=>clearTimeout(expiry));
    node(main,'p',job.checkEthernet?
      'Use Private Ethernet on the same home network and choose Retry, or reconnect to your home Wi-Fi and return to Lumatess.':
      'Reconnect to your home Wi-Fi, then return to Lumatess.');
    if(homeNetwork)summary(homeNetwork);
    if(failed===true){
      status.textContent=job.checkEthernet?'Setup confirmed. If you can’t verify the connection, close setup and use Discover in Settings. Don’t repeat setup.':
        winAPPrepare && !recovering() && !job.ip?
        'Your Tittle confirmed setup. Check your home Wi-Fi and location permissions, then choose Retry. You can also close setup and use Discover in Settings. Don’t repeat setup.':
        'Couldn’t verify your home Wi-Fi. Check your connection and location permissions.';
      retry(claim);
    }
    settings('Open Wi-Fi settings',claim,false,failed===true?'secondary':'primary');
    if(failed===true)settings('App permissions',claim,true,'secondary');
    cancelButton('Close');onReturn(claim);
  }
  async function claim(){
    const recovery=recovering();
    if(!ticket || revoked || spent || !job || job.ambiguous || (!recovery && job.state!==(method==='ap'?'ap-completed':'completed')))return;
    if(method==='ap' && (!(performance.now()<job.returnUntil) || document.hidden || !document.hasFocus()))return stopWith(homeFailure());
    const waitForWifi=winAPPrepare && method==='ap' && !job.checkEthernet && !recovery && !job.ip;
    const target=job,token=waitForWifi?waiting('Waiting for Windows to reconnect to your home Wi-Fi…',5):
      job.checkEthernet?waiting('Checking your home network…',5):waiting('Finishing setup…');
    let data;
    try{data=await api('setup/claim-device',{id:target.id,operation:ticket,...(recovery?{recovery:true}:{})},controller.signal);}catch{}
    if(!current(target,token))return;
    if(method==='ap' && data?.networkReady===false)return returnHome(true);
    spent=true;
    if(!current(target,token))return;
    if(data?.ambiguous===true)return stopWith(recovery?'recovery-unmatched':'confirmed-conflict');
    if(!data || (recovery ? data.recovery!==true : data.recovery!==undefined))return stopWith(homeFailure());
    if(!validIdentity(data?.device) || !document.hasFocus() || document.hidden ||
      (method==='smart' && data.device.ipAddress!==target.ip))return stopWith(homeFailure());
    const {name,macAddress,ipAddress,firmwareVersionLabel}=data.device;
    const device={name,macAddress,ipAddress,firmwareVersionLabel,port:9999,source:'device-info'};
    let key;
    try{key=await window.lumatessCompleteSetup(device);}catch{uiNote('handoff-error');key='stale';}
    if(!current(target,token))return;
    const released=await releaseSmart();
    if(!current(target,token))return;
    if(!released)return unresolvedVisit();
    done(key==='save-failed' || Object.hasOwn(followup,key)?key:'stale',device);
  }
  async function offerAPRetry(){
    const target=job,token=step;
    const released=await releaseSmart();
    if(!current(target,token))return;
    if(!released)return unresolvedVisit();
    job=null;
    if(!requireDraft())return;
    clearTimeout(draftTimer);
    draftTimer=setTimeout(expireDraft,Math.min(draft.expires-performance.now(),draft.wallExpires-Date.now()));
    uiNote(target.apFailure);
    wrongWifi(checkAP,true,target.apFailure);
  }
  function result(){
    if(job.state==='confirmed-conflict')return void stopWith('confirmed-conflict');
    if(job.ambiguous || job.state==='ambiguous')return void stopWith('ambiguous');
    if(macHost && method==='ap' && job.linkChecking){waiting('Checking your connection to Tittle-AP…',4);schedule();return;}
    switch(job.state){
      case 'completed':return void claim();
      case 'ap-completed':return watch();
      case 'ap-recovery-offered':return watch();
      case 'ap-rejoin':{
        const uncertain=macHost && job.rejoinReason!=='away';
        const token=screen(uncertain?'Couldn’t verify Tittle-AP':'Reconnect to Tittle-AP',4);
        dialog.dataset.apReturn='waiting';
        node(main,'p',uncertain?'If you’re still connected, choose Check again. Your Wi-Fi details won’t be sent again.':'Your Tittle may have changed Wi-Fi channels. Rejoin the same Tittle-AP, then choose Check connection. Your Wi-Fi details won’t be sent again.');
        settings('Open Wi-Fi settings',()=>{},false,'secondary');
        button(actions,uncertain?'Check again':'Check connection',async event=>{
          if(!event.isTrusted || !live(token) || revoked || !ticket || document.hidden || !document.hasFocus())return;
          const generation=waiting('Checking Tittle-AP…',4);
          try{
            const data=await api('setup/ap-rejoin',{id:job.id,operation:ticket,prompt:job.prompt},controller.signal);
            if(!live(generation))return;
            accept(data);result();
          }catch{if(live(generation))void cancelJob();}
        },'primary');cancelButton();
        break;
      }
      case 'ap-incomplete-ack':return void stopWith('incomplete');
      case 'completion-unconfirmed':return void stopWith('smart-unconfirmed');
      case 'ap-unconfirmed':case 'ap-finish-unconfirmed':return void stopWith('unconfirmed');
      case 'smart-not-sent':case 'ap-not-sent':return void stopWith('stopped');
      case 'reported':return void stopWith('unverified');
      case 'ap-await-purple':{
        const token=screen('Do you see the purple waterfall animation on your Tittle?');
        node(main,'p','Stay connected to Tittle-AP. For solid purple or any other light, choose Not yet.');
        button(actions,'Yes, finish setup',async event=>{
          if(!event.isTrusted || !live(token) || revoked || !ticket)return;
          const generation=waiting('Finishing setup…');
          try{await api('setup/ap-purple',{id:job.id,confirmed:true,...(job.prompt?{prompt:job.prompt}:{})},controller.signal);}catch{/* Only read the same status. */}
          if(live(generation)){job={...job,state:'purple-submitted'};void poll(generation);}
        },'primary');
        button(actions,'Not yet',()=>{if(live(token))status.textContent='Still waiting for your Tittle.';});cancelButton();break;
      }
      case 'sending':case 'smart-checking':{
        const connecting=job.state==='sending';
        if(connecting && method==='ap' && winAPPrepare && !job.attempted){
          waiting(verifyingAP,4);node(main,'p','Stay connected to Tittle-AP. Keep Lumatess in front.');break;
        }
        waiting(connecting?'Connecting to your Tittle…':'Finishing setup…',4);
        if(method==='ap' && connecting)connectionGuide();
        if(method==='smart' && connecting)cue(main,['white']);
        node(main,'p',method==='ap'?'Stay connected to Tittle-AP.':connecting?'Keep this screen open for up to one minute.':'Please wait.');break;
      }
      case 'timed-out':case 'sent':return void stopWith(job.attempted?'silence':'idle');
      case 'failed':
        if(job.apFailure && ticket && !revoked && !job.attempted)return void offerAPRetry();
        return void stopWith(job.attempted?'interrupted':'idle');
      case 'cancelled':return void stopWith(job.attempted?'interrupted':'idle');
      default:return void stopWith('interrupted');
    }
    schedule();
  }
  function schedule(){
    const token=step;
    if(performance.now()>=deadline)return void cancelJob();
    timer=setTimeout(()=>{if(live(token))void poll(token);},1000);
  }
  async function poll(token){
    const target=job;
    try{
      const data=await api(`setup/status?id=${encodeURIComponent(target.id)}`,undefined,controller.signal);
      if(!current(target,token))return;
      accept(data);
      const samePhase=method!=='ap' || !winAPPrepare || job.attempted===target.attempted;
      if(job.state===target.state && job.prompt===target.prompt && job.linkChecking===target.linkChecking && samePhase && !job.ambiguous)schedule();else result();
    }catch(error){if(current(target,token)){uiNote('poll-failed',error?.status);void cancelJob();}}
  }
  async function cancelJob(){
    if(cancelling)return;
    invalidate();cancelling=true;
    const target=job;
    controller.abort();clearTimeout(timer);const token=++step;
    for(const action of actions.children)action.disabled=true;
    try{
      if(!await releaseSmart())return unresolvedVisit();
      let data;
      try{data=await api('setup/cancel',{id:target.id});}
      catch{
        if(job!==target || step!==token)return;
        data=await api(`setup/status?id=${encodeURIComponent(target.id)}`);
      }
      if(job===target && step===token){
        accept(data);
        if(job.state==='confirmed-conflict')return done('confirmed-conflict');
        if(job.state==='ap-incomplete-ack')return done('incomplete');
        if(job.state==='ap-not-sent')return done('stopped');
        if(['completed','ap-completed'].includes(job.state))return done('unmatched');
        if(['completion-unconfirmed','ap-finish-unconfirmed'].includes(job.state))return done('unconfirmed');
        if(job.state==='cancelled' && !job.attempted)return dismiss();
        done(job.state==='smart-not-sent'?'stopped':'interrupted');
      }
    }catch{if(job===target && step===token)done('interrupted');}
    finally{cancelling=false;}
  }
  window.addEventListener('hashchange',()=>{
    if(dialog.open && location.hash!=='#settings' && !ticket && !job)close();
  });
  dialog.addEventListener('close',()=>{
    if(!dialog.open){forgetDraft();homeHint='';homeNetwork='';clear();}
  });
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  window.addEventListener('pagehide',()=>{
    if(!dialog.open)return;
    invalidate();void releaseSmart();dismiss();
  });
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});
else void mount();