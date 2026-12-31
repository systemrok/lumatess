// Display only bounded numeric metadata belonging to a named current-mode probe.
// Raw reply bytes have a separate, opt-in capture path.
const recordModes = new Set(['Current mode: Animation','Current mode: Clock','Current mode: Music',
  'Current mode: Mood lighting','Current mode: Paint']);
export function modeFieldLabels(e) {
  const f=e.modeFields;
  if (!f || e.operation!=='Probe' || e.step!=='current mode' || e.direction!=='local') return [];
  const labels=[];
  function add(label,value,max) {
    if (Number.isInteger(value) && value>=0 && value<=max) labels.push(`${label}: ${value}`);
  }
  if (recordModes.has(e.outcome)) {
    add('Preset ID',f.presetId,0xffffffff); add('Preset version',f.presetVersion,255);
    add('Brightness',f.brightness,255);
    if (e.outcome==='Current mode: Music') add('Mic sensitivity',f.micSensitivity,255);
    add('Frame count',f.frameCount,65535); add('Frame interval (raw)',f.frameInterval,255);
  } else if (e.outcome==='Current mode: Lamp' || e.outcome==='Current mode: Lamp (off)') {
    add('Brightness',f.brightness,255);
  }
  return labels;
}

// The three complete current-mode frame shapes accepted by the hosted viewer.
// Bound length before matching; neither a partial frame nor trailing data is safe.
export function validatedProbeReply(value) {
  return typeof value === 'string' && [20,28,40].includes(value.length) &&
    /^(?:700500ffffffffff0d0a|7005(?:[\da-f]{2}){5}ffffffffff0d0a|7005(?:[\da-f]{2}){11}ffffffffff0d0a)$/i.test(value) ? value : '';
}

// Only these Web POST operations may request server-side receive diagnostics.
export const devicePostOperations = Object.freeze({
  scan:'Discover', probe:'Probe', light:'Lamp', off:'Off', rename:'Rename',
  'studio/modes/start':'Clock / Music', 'studio/device/play':'Animation', 'studio/weather/start':'Weather'
});
export function receiveOptions(input,init) {
  const headers=new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set('X-Lumatess-Receive-Bytes','1');
  return {...init,headers,redirect:'error',cache:'no-store'};
}
const byteLimit=64*1024, recordLimit=512;
// Format only the operation's typed reply envelope. Never retain response objects.
export function receivedReplyRow(value,prefix) {
  if (!Array.isArray(value?.records) || !Number.isSafeInteger(value.omittedBytes) || value.omittedBytes<0) return;
  const lines=[]; let bytes=0, omitted=0, records=0;
  for (const record of value.records.slice(0,recordLimit)) {
    const hex=record?.hex, protocol=record?.protocol;
    if ((protocol!=='UDP' && protocol!=='TCP') || typeof hex!=='string' || hex.length%2 || /[^0-9a-f]/.test(hex)) return;
    const length=hex.length/2, keep=Math.min(byteLimit-bytes,length);
    if (keep || !length) {
      const spaced=hex.slice(0,2*keep).match(/../g)?.join(' ') ?? '';
      lines.push(`${prefix} | ${protocol==='TCP'?'TCP read':'UDP datagram'} | ${keep} B | Reply: ${spaced}`);
      bytes+=keep; records++;
    }
    omitted+=length-keep;
  }
  const notice=(label,n,unit)=>{ if (n) lines.push(`${prefix} | ${label}: ${n} ${unit}${n===1?'':'s'} omitted`); };
  notice('Capture truncated',value.omittedBytes,'byte');
  notice('Browser limit',omitted,'byte');
  notice('Browser limit',Math.max(0,value.records.length-recordLimit),'record');
  if (lines.length) return {text:lines.join('\n'),bytes,records};
}

// The first Startup line is the existing inbox identity. These rows follow it;
// never serialize arbitrary native objects, the user agent or private settings.
const absent='Unavailable';
function diagnosticValue(value,limit=140) {
  if (typeof value!=='string' || !value.trim() || value.length>limit ||
      /[|\p{C}\p{Zl}\p{Zp}]/u.test(value) ||
      /(?:https?:\/\/|Mozilla\/|\b(?:password|passwd|passphrase|psk|api[_-]?key|authorization|cookie|secret|token|access[_-]?token|serial|imei|ssid|bssid|fingerprint)\s*[:=]|\bbearer\s+\S+|\b[\da-f]{2}(?::[\da-f]{2}){5}\b)/i.test(value)) return absent;
  return value.trim();
}
function networkValue(raw) {
  const value=diagnosticValue(raw);
  // Prefix length, signal and channel are useful; an interface address is not.
  return /(?:\b\d{1,3}(?:\.\d{1,3}){3}\b|::|(?:[\da-f]{1,4}:){3})/i.test(value)?absent:value;
}
function optional(read) { try { return read(); } catch { return undefined; } }
// Scope observers to this document. These are renderer hints, never proof of a
// network route. Do not trigger reads, permission prompts or an upload here.
// The log viewer and the desktop shell share one bounded history per document.
const timelines=new WeakMap();
export function desktopTimeline(doc) {
  if (!timelines.has(doc)) {
    const screens=logHistory(256);
    const page=pageEnvironment(doc.defaultView);
    observePage(doc,context=>screens.append({time:new Date().toISOString(),context}));
    timelines.set(doc,{page,screens});
  }
  return timelines.get(doc);
}

// Deliberately project only bounded level fields. Never log a request body or selection.
export function observeMusicAdjustments(doc,record) {
  const outcomes=new Set(['Local only','Checking preset','Requested','Acknowledged','Preset unverified','Not confirmed']);
  doc.defaultView.addEventListener('lumatess-music-adjustment',({detail})=>{
    const {outcome,sensitivity,intensity}=detail || {};
    if(outcomes.has(outcome) && Number.isInteger(sensitivity) && sensitivity>=0 && sensitivity<=100 &&
        Number.isInteger(intensity) && intensity>=0 && intensity<=255)
      record(['Music adjustment',outcome,`Sensitivity ${sensitivity}`,`Brightness ${intensity}`]);
  });
}
export function observePage(doc,record) {
  optional(()=>observeMusicAdjustments(doc,record));
  const win=doc.defaultView;
  function listen(target,event,fields) {
    optional(()=>target.addEventListener(event,e=>optional(()=>{
      const value=fields(e);
      if(value)record(value);
    })));
  }
  listen(win,'offline',()=>['Network change','Browser offline hint']);
  listen(win,'online',()=>['Network change','Browser online hint']);
  listen(win,'pagehide',e=>['Lifecycle',e.persisted?'Page suspended':'Page leaving']);
  listen(win,'pageshow',e=>e.persisted && ['Lifecycle','Page restored']);
  listen(doc,'visibilitychange',()=>['Lifecycle',doc.hidden?'Background':'Foreground']);
}
function pageSession(win) {
  const bytes=new Uint8Array(4);
  if(!optional(()=>win.crypto.getRandomValues(bytes)))return absent;
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();
}
function viewport(width,height) {
  const ok=n=>Number.isInteger(n) && n>0 && n<=65535;
  if (!ok(width)||!ok(height)) return absent;
  return `${width} × ${height} CSS px · ${width===height?'Square':width>height?'Landscape':'Portrait'}`;
}
function browserSummary(win) {
  // Do not request high-entropy hints. Keep just a known engine family and major.
  const ua=optional(()=>win.navigator.userAgent);
  if (typeof ua!=='string' || ua.length>1024) return absent;
  for(const [name,pattern] of [['Edge',/\bEdg(?:A|iOS)?\/(\d{1,4})\b/],['Firefox',/\b(?:Firefox|FxiOS)\/(\d{1,4})\b/],
    ['Chrome',/\b(?:Chrome|CriOS)\/(\d{1,4})\b/],['Safari',/\bVersion\/(\d{1,4})\b.*\bSafari\//]]) {
    const match=pattern.exec(ua);
    if(match)return `${name} ${match[1]}`;
  }
  return absent;
}
function clientOS(win) {
  const family=optional(()=>win.navigator.userAgentData.platform);
  if(['Android','iOS','Windows','macOS','Linux','Chrome OS'].includes(family))return family;
  const ua=optional(()=>win.navigator.userAgent);
  if(typeof ua!=='string'||ua.length>1024)return absent;
  if(/\b(iPhone|iPad|iPod)\b/.test(ua))return 'iOS';
  if(/\bAndroid\b/.test(ua))return 'Android';
  if(/\bWindows NT\b/.test(ua))return 'Windows';
  if(/\bCrOS\b/.test(ua))return 'Chrome OS';
  if(/\bMacintosh\b/.test(ua))return 'macOS';
  return /\bLinux\b/.test(ua)?'Linux':absent;
}
function browserNetwork(win) {
  const online=optional(()=>win.navigator.onLine);
  return typeof online==='boolean'?`Browser ${online?'online':'offline'} hint`:absent;
}
// Only timestamped, bounded native observations; never splice raw log text.
export function networkTransitions(env) {
  const result=[];
  try {
    if (Array.isArray(env?.changes)) for(const row of env.changes.slice(-32)) {
      const value=networkValue(row?.value);
      if (value!==absent && typeof row.time==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(row.time))
        result.push(`${row.time} | Network change | ${value}`);
    }
  } catch { return []; }
  return result;
}
export function pageEnvironment(win,started=new Date()) {
  const pad=n=>String(n).padStart(2,'0');
  const t=`${pad(started.getHours())}:${pad(started.getMinutes())}:${pad(started.getSeconds())}.${String(started.getMilliseconds()).padStart(3,'0')}`;
  const offset=-started.getTimezoneOffset(),minutes=Math.abs(offset);
  const date=`${started.getFullYear()}-${pad(started.getMonth()+1)}-${pad(started.getDate())} UTC${offset<0?'-':'+'}${pad(Math.floor(minutes/60))}:${pad(minutes%60)}`;
  const locale=optional(()=>win.navigator.language);
  const view=viewport(optional(()=>win.innerWidth),optional(()=>win.innerHeight));
  const page=pageSession(win),browser=browserSummary(win),family=clientOS(win),network=browserNetwork(win);
  const screen=viewport(optional(()=>win.screen.width),optional(()=>win.screen.height));
  const scale=optional(()=>win.devicePixelRatio);
  const display=screen===absent?absent:screen+(Number.isFinite(scale)&&scale>0&&scale<=16?` · DPR ${+scale.toFixed(2)}`:'');
  return {lines(platform,env) {
    const read=(key,max)=>diagnosticValue(optional(()=>Object.hasOwn(env,key)?env[key]:undefined),max);
    const rows=[];
    const add=(key,value)=>rows.push(`${t} | ${key} | ${value}`);
    const web=platform==='Web'||platform==='Android hosted';
    const nativeSession=web?absent:read('Session');
    add('Device',web?absent:read('Device',80));add('OS',web?family:read('OS',80));
    add('Platform',diagnosticValue(platform,60));add('Date',date);
    add('Session',nativeSession===absent?page:nativeSession);
    if(web){
      add('Browser',browser);add('Display',display);add('Network',network);
      add('Deployment',read('Deployment'));add('Server OS',read('OS',80));
      add('Server kernel',read('OS build'));add('Server architecture',read('Architecture'));
      add('Server runtime',read('Runtime'));add('Capabilities',read('Capabilities'));
      add('Revision',read('Revision'));
    } else {
      for(const key of ['OS build','Security','Architecture','Runtime','Display','Permissions','Network','Power','Capabilities']) {
        const value=read(key);
        if(key==='Network')add(key,networkValue(value));
        else add(key,key==='Display'&&value===absent?display:value);
      }
    }
    add('Viewport',view);
    add('Locale',typeof locale==='string' && /^[a-z]{2,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Z]{2}|\d{3}))?$/.test(locale)?locale:absent);
    return rows;
  }};
}

// Keep whole operations in order. In addition to the existing event capacity,
// retain at most four full-size reply captures' worth of bytes and records.
export function logHistory(capacity) {
  const rows=[]; let head=0, size=0, omitted=0, bytes=0, records=0;
  return {
    get omitted() { return omitted; },
    append(row) {
      if (!row) return;
      if (capacity<=0) { omitted++; return; }
      bytes+=row.bytes ?? 0; records+=row.records ?? 0;
      while (size && (size===capacity || bytes>4*byteLimit || records>4*recordLimit)) {
        const old=rows[head]; bytes-=old.bytes ?? 0; records-=old.records ?? 0;
        rows[head]=undefined; head=(head+1)%capacity; size--; omitted++;
      }
      rows[(head+size)%capacity]=row; size++;
    },
    *[Symbol.iterator]() { for (let i=0;i<size;i++) yield rows[(head+i)%capacity]; }
  };
}

// Backdrop events target the modal itself, just like a click on its padding.
// Wait for a completed click/tap so the page beneath cannot receive the release.
export function dismissLogsOnBackdrop(dialog) {
  const outside = event => {
    if (event.target !== dialog) return false;
    const r = dialog.getBoundingClientRect();
    return event.clientX < r.left || event.clientX >= r.right || event.clientY < r.top || event.clientY >= r.bottom;
  };
  let startedOutside = false;
  dialog.addEventListener('pointerdown', e => { startedOutside = e.isPrimary && e.button === 0 && outside(e); });
  dialog.addEventListener('pointercancel', () => { startedOutside = false; });
  dialog.addEventListener('close', () => { startedOutside = false; });
  dialog.addEventListener('click', e => {
    const dismiss = startedOutside && outside(e);
    startedOutside = false;
    if (dismiss) { e.stopPropagation(); dialog.close(); }
  });
}

// Generated by tools/playback-log-catalog.mjs. Names never come from requests or replies.
// BEGIN playback catalog
const animations = [
  [94,165,"virgo"],
  [95,185,"pisces"],
  [96,112,"gemini"],
  [97,74,"aries"],
  [98,75,"taurus"],
  [99,80,"cancer"],
  [100,105,"leo"],
  [101,143,"libra"],
  [102,107,"scorpio"],
  [103,121,"sagittarius"],
  [104,145,"capricorn"],
  [106,125,"aquarius"],
  [2041,5,"Armchair"],
  [2074,5,"Shower"],
  [2085,5,"Cutlery"],
  [2174,4,"Space Invader"],
  [2175,4,"Tap Rhythm"],
  [2176,4,"Tron"],
  [2177,4,"Snake"],
  [2181,4,"Birthday Cake"],
  [2182,4,"Chinese New Year"],
  [2183,4,"Christmas Tree"],
  [2184,4,"Easter Egg"],
  [2185,4,"Halloween Pumpkin"],
  [2186,4,"St Patrick's Day"],
  [2187,4,"Thanksgiving Turkey"],
  [2188,4,"Growing Heart"],
  [2189,4,"Spinning Heart"],
  [2190,4,"Floating Heart"],
  [2191,4,"Kiss"],
  [2192,4,"Applaud"],
  [2193,4,"Angry"],
  [2194,4,"Crying"],
  [2197,4,"Thumb Up"],
  [2198,4,"Thumb Down"],
  [2200,4,"Like"],
  [2202,4,"Bananas"],
  [2203,4,"Beer"],
  [2204,4,"French Fries"],
  [2205,4,"Hamburger"],
  [2206,4,"Ice Cream"],
  [2207,4,"Martini"],
  [2208,4,"Noodles"],
  [2209,4,"Pizza"],
  [2210,4,"Sunny Egg"],
  [2217,4,"Bubbles"],
  [2219,4,"Colorpallets"],
  [2222,4,"Fireplace"],
  [2224,4,"Lava Lamp"],
  [2226,4,"Radiant"],
  [2229,4,"Sunrise"],
  [2231,4,"Sunset"],
  [2233,4,"Hotdog"],
  [2237,4,"Happy"],
  [2238,4,"Sad"],
  [2270,7,"Hello World !"],
  [2275,4,"OK"],
  [2369,4,"New Year Fireworks"],
  [2370,4,"Devils"],
  [2382,5,"Sparks"],
  [2842,4,"Apple"],
  [2845,4,"Grape"],
  [2847,4,"Red Wine"],
  [2849,4,"Candy"],
  [2851,4,"Watermelon"],
  [2853,4,"Sushi"],
  [2869,4,"Tower"],
  [2870,4,"Wave"],
  [2875,5,"Jumper"],
  [2877,5,"Blink"],
  [2953,4,"Atom"],
  [3227,4,"Confetti"],
  [3229,5,"Blank"],
  [3490,6,"Twist"],
  [3603,4,"Rotate"],
  [3741,4,"Plasma Ball"],
  [3881,4,"Magnetic"],
  [3882,5,"Sunny"],
  [3883,5,"Moon"],
  [3884,5,"Few Clouds"],
  [3886,5,"Scattered Clouds"],
  [3887,5,"Broken Clouds"],
  [3888,6,"Shower Rain"],
  [3889,4,"Rain"],
  [3890,4,"Thunder"],
  [3891,5,"Snow"],
  [3892,5,"Mist"],
  [3893,4,"Tornado"],
  [4119,4,"Fairies"],
  [4225,6,"Good bye"],
  [4228,4,"Victory"],
  [4232,5,"Flag"],
  [4233,5,"Gift"],
  [4234,5,"Target"],
  [4235,5,"Walk"],
  [4236,5,"Spider"],
  [4237,5,"Fish"],
  [4238,5,"Champion"],
  [4239,5,"Pick"],
  [4241,5,"Bell"],
  [4242,6,"Glasses"],
  [4243,4,"Ping Pong"],
  [4389,5,"Xmas Socks"],
  [4391,5,"Xmas Star 2"],
  [4450,4,"Xmas Tree 2"],
  [4451,4,"Xmas Tree 3"],
  [4452,4,"Xmas Star"],
  [4555,4,"3D NET"],
  [4687,6,"Passion"],
  [4693,4,"Valentine"],
  [4694,4,"Falling Hearts"],
  [4716,4,"Sexy Time"],
  [4717,4,"Twilight"],
  [4718,4,"Ripple"],
  [4782,5,"Disco Ball"],
  [4837,4,"Color Ball"],
  [4937,5,"Ocean"],
  [4938,5,"Starry"],
  [4994,4,"Rainbow"],
  [4995,4,"Romantic"],
  [5281,6,"Color Tittle"],
  [5284,4,"Black Hole"],
  [5305,4,"Matrix Reloaded"],
  [5321,5,"Bean"],
  [5322,4,"Center"],
  [5408,5,"Wall"],
  [5504,6,"Drizzle"],
  [5515,6,"Drizzle Color"],
  [5671,6,"Halloween"],
  [5678,6,"Square"],
  [5698,6,"Unicorn"],
  [5704,4,"Green Monster"],
  [5705,4,"Latte"],
  [5731,6,"Enchanted Forest"],
  [5972,5,"Crystal"],
  [5976,5,"Panels"],
  [6016,4,"Spin & Twist"],
  [6265,4,"Bouncy"]
];
const originals = [
  ["magnetic-sand","Magnetic Sand"],
  ["spiral-comet","Spiral Comet"],
  ["prism-tide","Prism Tide"],
  ["neon-relay","Neon Relay"],
  ["snow-globe-at-midnight","Snow Globe"],
  ["pocket-loom","Pocket Loom"],
  ["lighthouse-keeper","Lighthouse"],
  ["droplight","Droplight"]
];
const presets = [
  [5390,6,"Clock","lifting","Lifting"],
  [4864,4,"Clock","motion","Motion"],
  [3791,4,"Clock","sand-min","Sand(min)"],
  [3790,4,"Clock","sand","Sand"],
  [3788,5,"Clock","analog","Analog"],
  [3789,4,"Clock","digital","Digital"],
  [1555,8,"Clock","rotation","Rotation"],
  [5684,6,"Music","glow","Glow"],
  [5606,6,"Music","illusion","Illusion"],
  [5551,7,"Music","block","Block"],
  [5455,6,"Music","ripple","Ripple"],
  [3554,4,"Music","soundtrack","Soundtrack"],
  [2251,5,"Music","sparks","Sparks"],
  [1619,6,"Music","color-spectrum","Color Spectrum"],
  [1622,9,"Music","spectrum","Spectrum"],
  [1620,7,"Music","column","Column"],
  [2244,4,"Music","heartbeat","Heartbeat"],
  [1621,5,"Music","seesaw","Seesaw"],
  [1623,5,"Music","box","Box"],
  [27957,34,"Music","sound-terrain","Sound Terrain"],
  [27959,6,"Music","shockwave","Shockwave"]
];
// END playback catalog
const validId=n=>Number.isInteger(n) && n>0 && n<=0xffffffff;
const validVersion=n=>Number.isInteger(n) && n>=0 && n<=255;
export const operationTag=n=>Number.isSafeInteger(n) && n>0 ? '#'+String(n).padStart(4,'0') : '';

// Project a first-party playback request immediately to a closed, immutable identity.
export function playbackRequest(op,body) {
  if (op!=='Animation' && op!=='Clock / Music') return;
  if (typeof body==='string') {
    if (body.length>4096) return;
    try {body=JSON.parse(body);} catch {return;}
  }
  if (!body || typeof body!=='object' || Array.isArray(body)) return;
  if (op==='Clock / Music') {
    const p=presets.find(row=>row[3]===body.preset);
    if (p) return {kind:p[2],id:p[0],version:p[1]};
    return;
  }
  if (Object.hasOwn(body,'originalSlug')) {
    if (!Object.hasOwn(body,'id') && originals.some(row=>row[0]===body.originalSlug))
      return {kind:'Animation',originalSlug:body.originalSlug};
    return;
  }
  const a=animations.find(row=>row[0]===body.id);
  if (a) return {kind:'Animation',id:a[0],version:a[1]};
}

export function playbackLabel(info) {
  if (!info) return '';
  const {kind,id,version,originalSlug}=info;
  if (!['Animation','Clock','Music'].includes(kind)) return '';
  const original=kind==='Animation' && originals.find(row=>row[0]===originalSlug);
  if (originalSlug!==undefined && !original) return '';
  if (original && id===undefined && version===undefined && !info.probe) return `Animation | ${original[1]} | New`;
  if (!validId(id) || !validVersion(version)) return '';
  // Originals start at v1 and cannot occupy a Factory ID, even at another version.
  if (original && (version===0 || animations.some(row=>row[0]===id))) return '';
  const name=original ? original[1] : kind==='Animation'
    ? animations.find(row=>row[0]===id && row[1]===version)?.[2]
    : presets.find(row=>row[0]===id && row[1]===version && row[2]===kind)?.[4];
  if (!name && !info.probe) return '';
  return `${kind} | ${name ?? (kind==='Animation'?'Unknown animation':'Unknown preset')} | ID: ${id} | v${version}`;
}

// Never use a reply title, current UI selection, or an expected slot as proof.
// Older servers may provide only the validated numeric current-mode fields.
export function probeIdentity(event) {
  if (event?.operation!=='Probe' || event.direction!=='local' || event.step!=='current mode' || !event.modeFields) return;
  const kind=['Animation','Clock','Music'].find(k=>event.outcome===`Current mode: ${k}`);
  if (kind) return {kind,id:event.modeFields.presetId,version:event.modeFields.presetVersion,probe:true};
}
export function playbackDetail(op,request,reported) {
  // Desktop events carry their own request identity, including pre-allocation titles.
  if (request===null && op==='Animation' && reported?.kind==='Animation' && !reported.probe) return playbackLabel(reported);
  return matchingPlayback(op,request,reported) || playbackLabel(request);
}
export function matchingPlayback(op,request,reported) {
  if (op==='Probe') return reported?.probe===true ? playbackLabel(reported) : '';
  if (op!=='Animation' && op!=='Clock / Music') return '';
  if (!reported || reported.probe || (op==='Animation')!==(reported.kind==='Animation')) return '';
  if (reported.originalSlug!==request?.originalSlug || (request && reported.kind!==request.kind)) return '';
  if (request?.originalSlug) {
    if (reported.id===undefined) return ''; // A title alone is not a receipt.
  } else if (request && (reported.id!==request.id || reported.version!==request.version)) return '';
  return playbackLabel(reported);
}
export function acknowledgement(outcome,op) {
  if (op==='Probe' || (op==='Animation' && outcome==='mode-ack') ||
      (op==='Clock / Music' && outcome==='selected-cached')) return '';
  if (outcome==='selected-cached') return 'Cached selection acknowledged';
  if (outcome==='uploaded') return 'Upload acknowledged';
  if (outcome==='mode-ack') return 'Mode command acknowledged';
  return '';
}

// Preserve existing columns for unrelated operations. Group playback by its
// dispatch number, not the order in which network callbacks completed.
export function operationFields(tag,label,fields) {
  if (!label) return tag ? [...fields,tag] : fields;
  const [direction,op,...rest]=fields;
  return [...(tag?[tag]:[]),label,direction,...(op==='Probe'?['Probe']:[]),...rest];
}

const weatherOutcomes=Object.freeze({
  ok:'Success', dns:'DNS lookup failed', timeout:'Timed out', refused:'Connection refused',
  offline:'Network unreachable', tls:'TLS handshake failed', connection:'Connection interrupted',
  http:'Provider rejected request', redirect:'Redirect blocked', oversize:'Response too large',
  'invalid-json':'Invalid JSON or encoding', 'invalid-data':'Invalid observation fields',
  'wrong-city':'City ID mismatch', cancelled:'Cancelled', 'unknown-city':'Unknown city ID',
  catalog:'City directory unavailable', network:'Network error'
});
// The catalog supplies the label. Never append provider text, an exception or a URL.
export function weatherLookupFields(response){
  try{
    let event=response.logWeather;
    if(!event){
      const header=response.headers?.get('X-Lumatess-Weather');
      if(!header || header.length>2048)return [];
      event=JSON.parse(decodeURIComponent(header));
    }
    const {id,city,ms,status,reason}=event;
    if(!Number.isSafeInteger(id) || id<1 || id>0xffffffff || typeof city!=='string' || city.length>160 ||
       /[\p{C}\p{Zl}\p{Zp}|]/u.test(city) || !Number.isSafeInteger(ms) || ms<0 || ms>3600000 ||
       !Number.isInteger(status) || (status!==0 && (status<100 || status>599)) ||
       typeof reason!=='string' || !Object.hasOwn(weatherOutcomes,reason) || (reason==='ok' && status!==200))return [];
    const local=reason==='unknown-city' || reason==='catalog';
    return ['Weather lookup',`${city.trim() || 'City'} (${id})`,'app.tittlelight.com',
      local?'Not contacted':'TLS unverified',`${ms} ms`,...(status?[`HTTP ${status}`]:[]),weatherOutcomes[reason]];
  }catch{return [];}
}
