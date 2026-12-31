import { installLocalLogs } from './local-logs.js';
import { parseScene } from './scene-engine.js';
import { mountDevice, mountHeaderStatus } from './studio-device.js';
import { createAnimationPicker, mountFactory } from './studio-factory.js';
import { mountControl } from './studio-control.js';


// Only a parsed snapshot may become the preview. The working draft may be invalid.
export function sceneDocument(initial = '') {
  let source = initial, scene = initial ? parseScene(initial) : null, generation = 0;
  const history = scene ? [{ source, label: 'Starting scene' }] : [];
  function accept(text, label, resetHistory=false) {
    const parsed = parseScene(text);
    if (resetHistory) history.length=0;
    if (history.at(-1)?.source !== text) history.push({ source: text, label });
    source = text;
    scene = parsed;
    generation++;
  }
  return {
    get source() { return source; }, get scene() { return scene; }, get history() { return history; },
    clear() { source=''; scene=null; history.length=0; generation++; },
    edit(text) { source = text; generation++; },
    apply() { accept(source, 'Source edit'); },
    open(text, label='Opened from library') { accept(text,label,true); },
    restore(i) {
      if (!history[i]) throw new Error('Choose a revision to restore.');
      accept(history[i].source, `Restored r${Number(i) + 1}`);
    },
    beginRevision(prompt) {
      if (!prompt.trim()) throw new Error('Describe the change you want.');
      if (scene || source.trim()) accept(source, 'Source edit');
      else generation++;
      return { generation, body: { prompt: prompt.trim(), source:source.trim()?source:'' } };
    },
    current(request) { return request.generation === generation; },
    finishRevision(request, text) {
      if (!this.current(request)) return false;
      if (typeof text !== 'string') throw new Error('Model returned no scene source.');
      accept(text, scene ? 'Model revision' : 'Created scene');
      return true;
    }
  };
}

export function clearLegacy(storage) {
  storage.removeItem('tittleMobileCredentials');
}

export function savedCreations(storage) {
  const key = 'lumatess.creations.v1';
  function list() {
    try {
      const raw = storage.getItem(key);
      const collections = raw === null ? [] : [raw];
      // Earlier releases used a namespaced v1 key. Read only scene collections;
      // keep the originals intact and write the current key only on explicit save.
      for (let i=0; i<storage.length; i++) {
        const oldKey=storage.key(i);
        if (/^lumatess\.[a-z0-9_-]+\.creations\.v1$/.test(oldKey)) collections.push(storage.getItem(oldKey));
      }
      const sources = new Set();
      for (const collection of collections) {
        const entries=JSON.parse(collection);
        if (!Array.isArray(entries)) throw new Error();
        for (const source of entries) sources.add(source);
      }
      return [...sources].map(source => ({ title: parseScene(source).title, source }));
    } catch {
      throw new Error('Could not read this browser’s scene library. Its stored data was not changed.');
    }
  }
  return { list, save(source) {
    parseScene(source);
    const previous = list().map(item => item.source);
    if (!previous.includes(source)) storage.setItem(key, JSON.stringify([source, ...previous]));
  } };
}

const post = body => ({ method: 'POST', mode:'same-origin', redirect:'error', cache:'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function requireOK(response) {
  if (!response.ok) {
    const info = await response.json().catch(() => ({}));
    throw new Error(typeof info?.error === 'string' ? info.error : `Server returned HTTP ${response.status}.`);
  }
  return response;
}
// A scene's server identity is independent of its title or editable source.
export function managedScenes(send = fetch) {
  const url='api/studio/scenes';
  function checked(row) {
    if (!row || typeof row.id!=='string' || !row.id || row.revision==null ||
        typeof row.title!=='string' || typeof row.source!=='string') throw Error('Invalid server scene record.');
    return row;
  }
  async function store(body) {
    const r=await send(url,post(body));
    if (r.status===409 && body.id) throw Error('This scene changed. Your draft is intact. Reopen its latest revision from My scenes before saving again.');
    const item=checked((await (await requireOK(r)).json()).scene);
    if ((body.id && item.id!==body.id) || item.source!==body.source) throw Error('The server did not confirm this scene.');
    return item;
  }
  return {
    async list() {
      const r=await requireOK(await send(url,{mode:'same-origin',redirect:'error',cache:'no-store'}));
      const {scenes}=await r.json();
      if (!Array.isArray(scenes)) throw Error('Missing server scene list.');
      return scenes.map(checked);
    },
    save:(source,base)=>store(base ? {id:base.id,revision:base.revision,source} : {source}),
    importLegacy:source=>store({source,importLegacy:true})
  };
}
export async function buildNative(source, send = fetch) {
  parseScene(source);
  const response = await requireOK(await send('api/studio/build', post({ source })));
  if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/octet-stream') {
    throw new Error('Expected a binary animation file.');
  }
  const blob = await response.blob();
  if (!blob.size) throw new Error('Build returned an empty file.');
  return blob;
}

export const nextPose = (phase, loop) => (phase + 1) % loop;
export function projectPage(page, yaw, pitch) {
  const points = [], c = Math.cos(yaw), s = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  for (let z = 0; z < 8; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const i = 3 * (x + 8 * (7 - y) + 64 * z);
    const dx = x - 3.5, dy = y - 3.5, dz = z - 3.5, d = dx * s + dz * c;
    points.push({ xyz:[x,y,z], rgb:[page[i],page[i+1],page[i+2]], u:dx*c-dz*s, v:-dy*cp+d*sp, depth:dy*sp+d*cp });
  }
  return points.sort((a,b) => a.depth-b.depth);
}

// Keep the native password input masked, including during paste and autofill.
// Echo only the single character the user just inserted; never copy the input value.
function mountPasswordEcho(doc) {
  let echo, timer;
  function clear() {
    clearTimeout(timer);
    if (echo) { echo.textContent=''; echo.remove(); echo=null; }
  }
  doc.addEventListener('input', event => {
    clear();
    const input=event.target;
    if (!event.isTrusted || input!==doc.activeElement || !input.matches?.('input[type=password]') ||
        event.inputType!=='insertText' || event.isComposing ||
        typeof event.data!=='string' || !/^[^\p{C}\p{Zl}\p{Zp}]$/u.test(event.data)) return;
    const label=input.closest('label');
    if (!label) return;
    echo=doc.createElement('span');
    echo.className='password-echo'; echo.setAttribute('aria-hidden','true');
    echo.textContent=event.data; label.append(echo);
    timer=setTimeout(clear,750);
  });
  doc.addEventListener('focusout',clear);
  doc.addEventListener('visibilitychange',clear);
  doc.addEventListener('close',clear,true);
  doc.defaultView.addEventListener('blur',clear);
  doc.defaultView.addEventListener('pagehide',clear);
}

export function completionHost({edition,origin,path,main,preload,standalone,bridge,pinned}) {
  if (main !== true || pinned) return null;
  if (['windows','macos'].includes(edition) && origin === 'http://127.0.0.1:45177' && path === '/' && preload === true) return 'desktop';
  if (edition === 'android' && origin === 'https://offline.lumatess.invalid' && path === '/studio.html' &&
      standalone === true && bridge === true) return 'android';
  return null;
}

function startStudio(hostedLogs,openTools) {
  const localLogs = hostedLogs ? undefined : installLocalLogs(document);
  const edition = document.documentElement.dataset;
  const host = () => completionHost({edition:edition.helpEdition, origin:location.origin, path:location.pathname,
    main:window.top === window, pinned:Boolean(window.LumatessLanServer), standalone:edition.androidStandalone === 'true',
    bridge:typeof window.AndroidStudio?.request === 'function', preload:typeof window.lumatessSmartVisit?.begin === 'function'});
  const nativeHost = host();
  // Set synchronously by the standalone adapter only for the new return shell.
  // Suppress the ordinary candidate probe, not inventory hydration. The marker
  // itself is never selection proof and cannot trigger completion.
  const handoff = nativeHost === 'android' && edition.androidSetupPending === 'true';
  mountPasswordEcho(document);
  const $ = id => document.getElementById(id);
  const headerStatus=mountHeaderStatus(document);
  const say = text => text ? headerStatus('error', text) : headerStatus();
  const getTarget=()=>deviceTools?.getTarget() ?? null;
  let deviceTools, factoryLibrary, originalsLibrary, libraryView='factory', route=null;
  const picker=createAnimationPicker(document, {headerStatus,getTarget,commandEpoch:()=>control.commandEpoch(),beginAnimation:device=>control.beginAnimation(device)});
  const category=$('factory-category'), count=$('library-count'), collection=$('library-collection');
  const inGallery=()=>route==='animation';
  async function showGallery() {
    if(!inGallery()) return;
    const view=libraryView;
    try {
      if(view==='factory') {
        factoryLibrary ??= mountFactory($('factory-tools'),{category,count,picker,headerStatus});
        await factoryLibrary.show();
      } else {
        const {mountOriginals}=await import('./studio-originals.js');
        if(!inGallery() || libraryView!==view) return;
        originalsLibrary ??= mountOriginals($('originals-library'),{picker,count,headerStatus});
        await originalsLibrary.show();
      }
    } catch(err) { if(inGallery() && libraryView===view) say(`Could not open these animations: ${err.message}`); }
  }
  collection.onchange=()=>{
    libraryView=collection.value==='originals'?'originals':'factory';
    category.hidden=libraryView!=='factory'; count.textContent='…';
    if(libraryView==='factory') originalsLibrary?.hide(); else factoryLibrary?.hide();
    void showGallery();
  };
  const control=mountControl($('control'),{getDevice:getTarget,onWeatherObservation:localLogs?.weather,invalidateIdleSelection:d=>deviceTools.invalidateIdleSelection(d),headerStatus,onModeChange:mode=>{
    location.hash=mode;navigate();
  }});
  function refreshDevice() {
    control.refreshDevice(); picker.refreshTarget();
  }
  deviceTools=mountDevice($('device-tools'),refreshDevice,$('active-device'),headerStatus,hostedLogs,localLogs,handoff);refreshDevice();
  if (nativeHost) {
    let available = handoff, dialog, visit = 0;
    const visible = () => document.visibilityState === 'visible' && host() === nativeHost &&
      (nativeHost === 'android' ? route === 'lamp' && (!location.hash || location.hash === '#lamp') :
        route === 'settings' && location.hash === '#settings' && dialog?.open && dialog === $('setup-wizard'));
    const cancel = (reason = null) => { available = false; deviceTools.cancelSetup(reason); return 'ok'; };
    window.lumatessCancelSetup = cancel;
    window.lumatessBeginSetup = note => {
      ++visit;
      const eligible = nativeHost === 'desktop' || available;
      cancel();
      if (!eligible) return 'stale';
      dialog = $('setup-wizard');
      if (!visible()) return 'stale';
      return deviceTools.beginSetup(control.commandEpoch(),nativeHost === 'android' ? code => localLogs?.setupHandoff?.(code) : note);
    };
    window.lumatessCompleteSetup = async (device,recovery=false) => {
      const owner = visit;
      const nativeRecovery = nativeHost === 'android' && recovery === true;
      const result = await deviceTools.completeSetup(device,nativeHost,visible,control,nativeRecovery);
      if (owner !== visit || !visible()) return 'stale';
      if (result === 'ok' && nativeHost === 'desktop') {
        // Done only changes the panel. Never issue another command on close.
        const epoch = control.commandEpoch();
        dialog.addEventListener('close', () => {
          if (owner === visit && !dialog.open && !document.hidden && route === 'settings' &&
              location.hash === '#settings' && epoch === control.commandEpoch()) location.hash = 'lamp';
        }, {once:true});
      }
      return result;
    };
    const leave = reason => { ++visit; cancel(reason); };
    window.addEventListener('pagehide',()=>leave('handoff-hidden'));
    window.addEventListener('hashchange',()=>leave('handoff-route'));
    document.addEventListener('visibilitychange', () => {
      // Only the explicit, bounded AP home-network trip may pause. Page
      // changes and hiding during a claim still revoke the original permit.
      const expectedReturn = nativeHost === 'desktop' && route === 'settings' && location.hash === '#settings' &&
        dialog?.open && dialog === $('setup-wizard') && dialog.dataset.apReturn === 'waiting';
      if (document.hidden && !expectedReturn) leave('handoff-hidden');
    });
  }
  function navigate() {
    const hash=location.hash.slice(1);
    const requested=hash==='device'?'settings':hash==='library'?'animation':hash;
    const tab=$('tab-'+requested);
    const next=tab && !tab.hidden ? requested : 'lamp';
    if(hash && next!==hash) history.replaceState(null,'','#'+next);
    if(route===next) return;
    const previous=route;route=next;
    localLogs?.view(next);
    const settings=next==='settings';
    if(previous==='animation') {picker.leave();factoryLibrary?.hide();originalsLibrary?.hide();}
    $('device').hidden=!settings;$('control').hidden=settings;
    control.selectMode(next);
    document.title=`Lumatess · ${$('tab-'+next).textContent.trim()}`;
    if(settings) {
      openTools?.();
      control.hide();void deviceTools.show().catch(err=>{if(route==='settings')say(err.message);});
    } else {
      if(previous===null || previous==='settings')void control.show();
      if(inGallery())void showGallery();
    }
    window.scrollTo(0,0);
  }
  window.addEventListener('hashchange', navigate);
  navigate();
  deviceTools.ready.then(() => window.setTimeout(control.warmPosters,350));
  const loading = $('studio-loading');
  if (loading) deviceTools.ready.then(() => {
    for (const part of document.querySelectorAll('[data-studio-pending]')) part.hidden = false;
    loading.remove();
  });
}

if (typeof document !== 'undefined') {
  // Complete capability discovery before any restored-device probe or Settings action.
  let hostedLogs;
  if (location.origin === document.documentElement.dataset.hostedLogOrigin) {
    try { hostedLogs = await (await import('./hosted-logs.js')).installHostedLogs(document); }
    catch { /* Logs are optional; a failed capability read must not disable Studio. */ }
  }
  // Desktop-only bootstrap: collect early page events even if Settings stays closed.
  let openTools;
  if (['windows','macos'].includes(document.documentElement.dataset.helpEdition)) {
    const {desktopTimeline}=await import('./mode-log-fields.js');
    const timeline=desktopTimeline(document);
    timeline.capabilities=fetch('api/setup/capabilities',{
      mode:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)
    }).then(requireOK).then(response=>response.json()).catch(()=>null);
    let loading;
    openTools=()=>loading ??= timeline.capabilities.then(caps=>{
      if (caps?.enabled===true && caps.ok!==false) return import('./setup-wizard.js');
    }).catch(()=>{
      const notice=document.createElement('p');
      notice.setAttribute('role','status');
      notice.textContent='Desktop tools could not load. Reopen Lumatess.';
      document.querySelector('#device')?.append(notice);
    });
  }
  startStudio(hostedLogs,openTools);
}