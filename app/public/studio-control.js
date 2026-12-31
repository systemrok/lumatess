import {alphabetic,createPreviewController,desktopPreviews,guardButtonGesture,focusEpoch} from './studio-preview.js';
import {cachedAnimationReceipt,selectedCached} from './studio-play.js';
import {mountCube,lampPoints} from './bloom-cube.js';

// Factory rows follow retail order (last three Music positions inferred). Only new rows need a collection tag.
export const modeTiles={
  clock: [
    ["lifting", "Lifting"],
    ["motion", "Motion"],
    ["sand-min", "Sand(min)"],
    ["sand", "Sand"],
    ["analog", "Analog"],
    ["digital", "Digital"],
    ["rotation", "Rotation"],
  ],
  music: [
    ["glow", "Glow"],
    ["illusion", "Illusion"],
    ["block", "Block"],
    ["ripple", "Ripple"],
    ["soundtrack", "Soundtrack"],
    ["sparks", "Sparks"],
    ["color-spectrum", "Color Spectrum"],
    ["spectrum", "Spectrum"],
    ["column", "Column"],
    ["heartbeat", "Heartbeat"],
    ["seesaw", "Seesaw"],
    ["box", "Box"],
    ["sound-terrain", "Sound Terrain", "new"],
    ["shockwave", "Shockwave", "new"],
  ],
};

// Persist settings, not commands. Routes, selection proofs, receipt text and clock
// timestamps never enter storage. Use the same closed schema on write and read.
const powerRoutes={Lamp:'api/light',Clock:'api/studio/modes/start',Music:'api/studio/modes/start',
  Weather:'api/studio/weather/start',Animation:'api/studio/device/play'};
const bounded=(v,max)=>Number.isInteger(v) && v>=0 && v<=max;
const exact=(o,keys)=>o && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).length===keys.length && keys.every(k=>Object.hasOwn(o,k));
function powerFields(kind,b){
  switch(kind){
    case 'Lamp':return ['red','green','blue','intensity'];
    case 'Music':return ['preset','intensity','sensitivity'];
    case 'Clock':return ['preset','brightness'];
    case 'Weather':return ['cityId','unit','brightness'];
    case 'Animation':return [Object.hasOwn(b,'originalSlug')?'originalSlug':'id','brightness'];
    default:return [];
  }
}
function validPowerRecord(r){
  const preset=r?.kind==='Clock' || r?.kind==='Music';
  if(!exact(r,preset?['kind','settings','lastNonzero','bound']:['kind','settings','lastNonzero']) ||
     !Object.hasOwn(powerRoutes,r.kind) || (preset && typeof r.bound!=='boolean') ||
     !bounded(r.lastNonzero,255) || !r.settings || !exact(r.settings,powerFields(r.kind,r.settings)))return false;
  const b=r.settings;
  if(!bounded(b.brightness ?? b.intensity,255))return false;
  switch(r.kind){
    case 'Lamp':return [b.red,b.green,b.blue].every(n=>bounded(n,255)) && Boolean(b.red || b.green || b.blue);
    case 'Music':return modeTiles.music.some(([s])=>s===b.preset) && bounded(b.sensitivity,100);
    case 'Clock':return modeTiles.clock.some(([s])=>s===b.preset);
    case 'Weather':return bounded(b.cityId,0xffffffff) && b.cityId>0 && ['C','F'].includes(b.unit);
    case 'Animation':return Object.hasOwn(b,'id') ? bounded(b.id,0x7fffffff) :
      typeof b.originalSlug==='string' && b.originalSlug.length<=80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b.originalSlug);
    default:return false;
  }
}

// Only modeTiles supplies slugs. Artwork has no transport capability.
function presetThumbnail(doc,button,slug,previews) {
  const art=doc.createElement('span'), image=doc.createElement('img');
  art.className='factory-image preset-art';art.setAttribute('aria-hidden','true');
  const poster=`preset-previews/${slug}.png`, motion=`preset-previews/${slug}.webp`;
  image.alt='';image.decoding='async';image.dataset.poster=poster;art.append(image);
  previews.register(button,()=>{
    image.src=motion;
    return ()=>{image.src=poster;};
  });
  image.onerror=()=>{
    if(image.getAttribute('src')===motion) {previews.unregister(button);image.src=poster;}
    else {previews.unregister(button);art.textContent='Preview unavailable';}
  };
  return art;
}

// Lamp colors are hue/saturation at full value. Device brightness is independent.
function lampHex([h,s]) {
  const channel=n=>{
    const k=(n+h/60)%6;
    return Math.round(255*(1-s*Math.max(0,Math.min(k,4-k,1)))).toString(16).padStart(2,'0');
  };
  return ('#'+channel(5)+channel(3)+channel(1)).toUpperCase();
}

function mountLamp(panel, epoch, apply) {
  const doc=panel.ownerDocument, get=id=>panel.querySelector('#'+id);
  const wheel=get('lamp-wheel'), star=get('lamp-favorite-toggle'), undo=get('lamp-undo');
  const notice=get('lamp-notice'), count=get('lamp-count');
  const slots=Array(6).fill(null), key='lumatess.lamp.favorites.v1';
  let selected=[106/255*60,1], replacing=false, last=null, message='';
  try {
    const saved=JSON.parse(doc.defaultView.localStorage.getItem(key));
    if(Array.isArray(saved)) slots.forEach((_,i)=>{
      const v=saved[i];
      if(Array.isArray(v) && v.length===2 && v.every(Number.isFinite) && v[0]>=0 && v[0]<360 && v[1]>=0 && v[1]<=1)slots[i]=v;
    });
  } catch(e) { if(e.name!=='SyntaxError')get('lamp-storage-warning').hidden=false; }
  function persist(){
    try { doc.defaultView.localStorage.setItem(key,JSON.stringify(slots)); }
    catch { get('lamp-storage-warning').hidden=false; }
  }
  const cube=get('lamp-cube'), paint=mountCube(cube);
  function drawCube(){
    const hex=lampHex(selected);
    const available=paint(hex,()=>lampPoints(hex));

    cube.setAttribute('aria-label',available?`Lamp illustration: ${hex}`:'Lamp illustration unavailable');
  }

  const match=()=>slots.findIndex(v=>v && lampHex(v)===lampHex(selected));
  let frame=null, lastMatch, wasReplacing=false;
  function draw(dragging=false){
    const [h,s]=selected, col=lampHex(selected), angle=h*Math.PI/180, degrees=Math.round(h)%360;
    panel.style.setProperty('--lamp-color',col);
    wheel.style.setProperty('--cursor-x',(50+49*s*Math.sin(angle))+'%');
    wheel.style.setProperty('--cursor-y',(50-49*s*Math.cos(angle))+'%');
    wheel.setAttribute('aria-valuenow',degrees);
    wheel.setAttribute('aria-valuetext',`${degrees} degrees, ${Math.round(s*100)} percent saturation, ${col}`);
    // Never schedule a command from a paint callback. The latest logical color
    // remains available to input, accessibility and apply() on every event.
    if(dragging){
      frame ??= doc.defaultView.requestAnimationFrame(()=>{frame=null;drawCube();});
    } else {
      if(frame!==null) doc.defaultView.cancelAnimationFrame(frame);
      frame=null;drawCube();
    }
    const idx=match(), used=slots.filter(Boolean).length;
    const updateSlots=!dragging || idx!==lastMatch || wasReplacing!==replacing;
    lastMatch=idx;wasReplacing=replacing;
    star.textContent=replacing?'Cancel':idx>=0?'★ Remove favorite':used===6?'☆ Replace a favorite…':'Save';
    count.textContent=`${used} / 6`; undo.hidden=!last || replacing;
    if(updateSlots)buttons.forEach((b,i)=>{
      const color=slots[i] && lampHex(slots[i]); b.disabled=!color;
      b.setAttribute('aria-pressed',String(!replacing && idx===i));
      b.setAttribute('aria-label',color?`${replacing?'Replace':'Recall'} favorite ${i+1}, ${color}`:`Favorite ${i+1}, empty`);
      b.firstChild.style.backgroundColor=color || ''; b.firstChild.textContent=color?'':'–';
    });
    const note=replacing?`Tap the favorite to replace with ${col}.`:message || (used?'Tap a swatch to recall its color.':'Choose a color, then tap Save.');
    if(notice.textContent!==note)notice.textContent=note;
  }
  function choose(value,force=false,dragging=false){selected=value;replacing=false;message='';draw(dragging);apply(force);}
  function edit(i,value,msg){last={i,old:slots[i]};slots[i]=value;replacing=false;message=msg;persist();draw();}
  // A click may arrive after a different device was selected, or Off/tab navigation.
  // Keep the original press epoch. Assistive technology can also activate without a press.
  const buttons=slots.map((_,i)=>{
    const b=doc.createElement('button'), spot=doc.createElement('span'); b.type='button';spot.className='lamp-spot';
    b.append(spot,String(i+1).padStart(2,'0'));get('lamp-favorites').append(b);
    guardButtonGesture(b,()=>`${epoch()}:${replacing}:${slots[i]}`);
    b.onclick=()=>{
      if(replacing)edit(i,selected,`Favorite ${i+1} replaced.`);
      else if(slots[i])choose(slots[i],true);
    };
    return b;
  });
  star.onclick=()=>{
    if(replacing){replacing=false;message='';draw();return;}
    const idx=match(), empty=slots.indexOf(null);
    if(idx>=0)edit(idx,null,`Favorite ${idx+1} removed.`);
    else if(empty>=0)edit(empty,selected,`Saved to favorite ${empty+1}.`);
    else {replacing=true;draw();}
  };
  undo.onclick=()=>{
    if(!last || replacing)return;
    slots[last.i]=last.old;last=null;message='Last favorite change undone.';persist();draw();star.focus();
  };
  let drag=null, keyPress;
  function point(e){
    if(drag?.id!==e.pointerId || drag.epoch!==epoch())return;
    const b=wheel.getBoundingClientRect(), x=2*(e.clientX-b.left)/b.width-1, y=2*(e.clientY-b.top)/b.height-1;
    const s=Math.min(1,Math.hypot(x,y));
    choose([s>.001?(Math.atan2(x,-y)*180/Math.PI+360)%360:selected[0],s],false,true);
  }
  wheel.onpointerdown=e=>{
    if(!e.isPrimary || e.button!==0)return;
    wheel.setPointerCapture(e.pointerId);drag={id:e.pointerId,epoch:epoch()};point(e);
  };
  wheel.onpointermove=point;
  wheel.onpointerup=wheel.onpointercancel=wheel.onlostpointercapture=e=>{if(drag?.id===e.pointerId)drag=null;};
  wheel.onblur=()=>{drag=null;keyPress=undefined;};
  wheel.onkeyup=e=>{if(keyPress?.key===e.key)keyPress=undefined;};
  wheel.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();if(!e.repeat)keyPress={key:e.key,epoch:epoch()};
    if(keyPress?.key!==e.key || keyPress.epoch!==epoch())return;
    const [h,s]=selected;
    if(e.key==='ArrowLeft' || e.key==='ArrowRight')choose([(h+(e.key==='ArrowRight'?5:-5)+360)%360,s]);
    else choose([h,Math.min(1,Math.max(0,s+(e.key==='ArrowUp'?.05:-.05)))]);
  };
  draw();return {color:()=>lampHex(selected),drawCube, showGreen() {
    // Reflect an acknowledgement, not a gesture. choose() would send again.
    selected=[120,1];replacing=false;message='';draw();
  }};
}

// No power readback. Native completion is a separate one-shot action, not a gesture.
export function mountControl(root, {getDevice, invalidateIdleSelection, onModeChange, onWeatherObservation, headerStatus=()=>{}}) {
  const $ = name => root.querySelector(`#control-${name}`);
  const doc=root.ownerDocument, win=doc.defaultView;
  const desktop=doc.documentElement.dataset.helpEdition!=='android';
  const previews=desktop ? createPreviewController(doc,{enabled:()=>visible && (mode==='clock' || mode==='music')}) : desktopPreviews(doc);
  const intensity=doc.getElementById('header-brightness');
  let visible=false, generation=0, shown=null;
  let busy=false, otherLampCommand=false, pending=null, lastColor='', deviceRevision=0;
  const power=doc.getElementById('device-power'), on=doc.getElementById('device-resume');
  const modeStatus=doc.getElementById('selection-mode');
  const animationUrl=powerRoutes.Animation;
  // Scoped to one verified selection. Never derive a resume command from a tab,
  // a saved device, a transfer-only receipt or a mode name reported by a probe.
  let resume=null, lastCommand=null, animationPending=false;
  // Nothing becomes active by reading a historical record. Read it only on an
  // explicit On or to retain the previous nonzero level across a new ACK.
  const powerKey=()=>shown?.verifiedMac && `lumatess.power.v1.${shown.verifiedMac}`;
  let lastNonzero=0, offLevel=null, offSensitivity=null, unsavedPower=null;
  function readPowerRecord(){
    const key=powerKey();if(!key)return null;
    try {
      const raw=win.localStorage.getItem(key);if(!raw || raw.length>512)return null;
      const record=JSON.parse(raw);return validPowerRecord(record)?record:null;
    } catch {return null;}
  }
  // An accepted but locally unverified selection supersedes older settings.
  // Persist only a refusal marker, never a key or an unverified replay recipe.
  const manualPower='{"selectAnimation":true}';
  let needsSelection=false, checkedRestore=null;
  function blockPreviousPower(){
    resume=null;checkedRestore=null;needsSelection=true;unsavedPower=null;
    offLevel=offSensitivity=null;
    const key=powerKey();if(!key)return;
    let previous;
    try {previous=win.localStorage.getItem(key);win.localStorage.setItem(key,manualPower);}
    catch {unsavedPower={key,value:manualPower,previous};}
  }
  function manualOnly(){
    if(needsSelection)return true;
    const key=powerKey();if(!key || resume)return false;
    try{return win.localStorage.getItem(key)===manualPower;}catch{return false;}
  }
  function rememberPower(recipe){
    needsSelection=false;checkedRestore=null;
    unsavedPower=null; // A newer ACK supersedes any pending save for this selection.
    const {label:kind,body}=recipe, level=body.brightness ?? body.intensity;
    lastNonzero=level || lastNonzero || readPowerRecord()?.lastNonzero || 0;
    const key=powerKey();if(!key)return;
    const settings=Object.fromEntries(powerFields(kind,body).map(k=>[k,body[k]]));
    const record={kind,settings,lastNonzero};
    if(kind==='Clock' || kind==='Music')record.bound=Boolean(body.selection);
    if(!validPowerRecord(record))return;
    const value=JSON.stringify(record);
    let previous;
    try {previous=win.localStorage.getItem(key);win.localStorage.setItem(key,value);}
    catch {unsavedPower={key,value,previous};}
  }
  function retryPowerSave(){
    if(!unsavedPower || unsavedPower.key!==powerKey())return;
    const {key,value,previous}=unsavedPower;
    try {
      const current=win.localStorage.getItem(key);
      // Retry the exact ACK snapshot, unless another tab replaced the record.
      if(current===null || current===previous)win.localStorage.setItem(key,value);
      unsavedPower=null;
    } catch { /* Keep it for another acknowledged Off on this selection. */ }
  }
  let acknowledged=null, adjusting=null, queuedLevel=false, intent=0, commandRevision=0;
  // Ephemeral intent for this selection, never a power or playback receipt.
  let uploadedMusic=null;
  // Only the current gallery gesture may request a checked reselect. Never
  // persist its operation key or use it to restore power.
  let checkedAnimation=null;
  const validTicket=v=>typeof v==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
  function noteLevel(outcome,{sensitivity,intensity}) {
    try {win.dispatchEvent(new win.CustomEvent('lumatess-music-adjustment',{detail:{outcome,sensitivity,intensity}}));}
    catch { /* Optional diagnostics cannot change the command outcome. */ }
  }
  const epochFor=value=>`${generation}:${value}:${commandRevision}:${busy}:${animationPending}`;
  const commandEpoch=()=>epochFor(intent);
  // Publishing a verified target after the intentional clear advances intent once.
  // Predict it before publication: never adopt a token sampled after callbacks run.
  const selectionEpoch=expected=>shown===null && commandEpoch()===expected ? epochFor(intent+1) : null;
  function paintLevel(){
    const fraction=Number(intensity.value)/255;
    // The slider shows the selected level even when power is off.
    intensity.parentElement.style.setProperty('--sun-level',`${fraction*100}%`);
    intensity.setAttribute('aria-valuetext',`${Math.round(fraction*100)}%`);

  }
  function syncPower(){
    paintLevel();
    power?.setAttribute('aria-pressed',String(acknowledged==='Off'));
    on?.setAttribute('aria-pressed',String(acknowledged!==null && acknowledged!=='Off'));
    for(const button of [power,on])if(button)button.disabled=busy || animationPending || !shown;
    if(modeStatus)modeStatus.textContent=lastCommand ?? (!shown?.modeSnapshot ? '' :
      shown.modeSnapshot==='Not reported' ? 'Cube replied; current mode not reported' :
      shown.modeSnapshot==='Unavailable' ? 'Mode not reported' : `Mode at selection: ${shown.modeSnapshot}`);
  }
  const weatherTab=doc.getElementById('tab-weather');
  if(weatherTab && doc.documentElement.dataset.androidStandalone==='true')weatherTab.hidden=false;
  const tabs=[...doc.getElementById('control-mode').querySelectorAll('[role=tab]')].filter(tab=>!tab.hidden);
  const weatherUrl=powerRoutes.Weather;
  let weather, weatherLoad, targetAbort;
  const weatherReady=()=>Boolean(visible && mode==='weather' && !busy && shown?.modeSelection && sameLightTarget(shown,verified()));
  function loadWeather(){
    if(weather){weather.open();return;}
    weatherLoad ??= import('./studio-weather.js').then(({mountWeather})=>{
      weather=mountWeather(root.querySelector('#panel-weather'),{onObservation:onWeatherObservation, canStart:weatherReady, hasSelection:()=>Boolean(shown?.modeSelection), start:(city,unit)=>{
        if(!weatherReady())return;
        const body={cityId:city[0],unit,brightness:Number(intensity.value)};
        if(shown.modeSelection) body.selection=shown.modeSelection;
        return submit(weatherUrl,body,`Weather for ${city[1]} (°${unit})`);
      }});
      weather.target(shown);
      const apply=root.querySelector('#weather-apply');
      guardButtonGesture(apply,()=>`${commandEpoch()}:${apply.disabled}`);
      if(visible && mode==='weather')weather.open();
    }).catch(()=>{weatherLoad=null;root.querySelector('#weather-hint').textContent='Weather controls unavailable. Reopen the tab to try again.';});
  }
  let mode='lamp';
  let clockTimer;
  let presets=new Set(), catalogRevision=0, checkingCatalog=false;
  // A cold standalone restore cannot bypass verification while the catalog is pending.
  let requiresSelection=doc.documentElement.dataset.androidStandalone==='true' ? true : null;
  let refusedSelection=null;
  const missing=new Set(); // Only for this probe; the catalogue is not a cube inventory.
  const modeStartUrl=powerRoutes.Clock;
  const grids={clock:$('face'),music:$('effect')};
  const musicCollection=$('music-collection');
  const authorizedPresetTarget=()=>!requiresSelection || (shown?.modeSelection && shown.modeSelection!==refusedSelection);
  function canStartPreset(kind,slug) {
    return visible && mode===kind && !busy && shown && authorizedPresetTarget() &&
      !(requiresSelection && missing.has(slug)) && presets.has(slug);
  }
  function syncStarts() {
    syncPower();weather?.sync();
    for(const kind of ['clock','music']){
      const tiles=grids[kind].querySelectorAll('button');
      for(const tile of tiles){
        const absent=requiresSelection && missing.has(tile.value);
        const unavailable=!canStartPreset(kind,tile.value);
        // Desktop cards stay tabbable for local illustration; activation still checks eligibility.
        if(desktop)tile.setAttribute('aria-disabled',String(unavailable));
        else {
          // Local illustration is available offline, never permission to play.
          const previewOnly=!shown && !busy;
          tile.disabled=unavailable && !previewOnly;
          if(previewOnly) tile.setAttribute('aria-description','Preview only. No Tittle connected.');
          else tile.removeAttribute('aria-description');
        }
        if(requiresSelection)tile.title=absent?'Not cached on this Tittle':'';
      }
      const hint=$(kind+'-hint');
      hint.textContent=checkingCatalog ? '' : !tiles.length ? 'No verified presets available.' : !shown ? 'Connect a device to use these presets.' :
        !authorizedPresetTarget() ? 'In Settings, probe and select a compatible Tittle to use these presets.' : '';
      hint.hidden=!hint.textContent;
    }
  }

  // Keep controls addressable even when their artwork hasn't been requested.
  // Prioritize the current panel. Warm only stills, in small batches after inventory.
  let warm=false, idlePending=false;
  function loadPoster(img) {
    if(!img.hasAttribute('src')) img.src=img.dataset.poster;
  }
  function prepareArt() {
    if(!visible || doc.hidden) return;
    grids[mode]?.querySelectorAll('img[data-poster]').forEach(loadPoster);
    if(!warm || idlePending || !root.querySelector('img[data-poster]:not([src])')) return;
    idlePending=true;
    const batch=()=>{
      idlePending=false;
      if(!visible || doc.hidden) return;
      const waiting=root.querySelectorAll('img[data-poster]:not([src])');
      for(const img of Array.from(waiting).slice(0,3)) loadPoster(img);
      if(waiting.length>3) prepareArt();
    };
    if(win.requestIdleCallback) win.requestIdleCallback(batch);
    else win.setTimeout(batch,180);
  }
  doc.addEventListener('visibilitychange',prepareArt);
  function warmPosters(){warm=true;prepareArt();}
  function renderPresets(kind) {
    const installed=modeTiles[kind].filter(([slug])=>presets.has(slug));
    const available=kind==='music' ? installed.filter(([, ,collection='factory'])=>collection===musicCollection.value) : installed;
    available.sort((a,b)=>alphabetic.compare(a[1],b[1]));
    grids[kind].replaceChildren();
    $(kind+'-count').textContent=kind==='clock'?`${available.length} ${available.length===1?'face':'faces'}`:String(available.length);
    for(const [slug,label] of available){
      const button=doc.createElement('button'), caption=doc.createElement('span');
      const title=doc.createElement('strong');
      button.className='factory-card';button.setAttribute('aria-label',label);
      caption.className='preset-caption';title.textContent=label;
      caption.append(title);button.type='button';button.value=slug;
      button.append(presetThumbnail(doc,button,slug,previews),caption);
      guardButtonGesture(button,()=>`${commandEpoch()}:${Boolean(canStartPreset(kind,slug) && same(shown,verified()))}`);
      button.onclick=()=>{
        if(!button.isConnected || button.disabled || !visible || mode!==kind) return;
        if(!desktop) previews.select(button);
        if(!canStartPreset(kind,slug)) return;
        if(!same(shown,verified())) {refreshDevice();return;}
        generation++;headerStatus();
        startPreset(kind,slug,label);
      };
      grids[kind].append(button);
    }
    if(!available.length)grids[kind].textContent=checkingCatalog?'Checking presets…':kind==='clock'?'No verified faces installed':'No verified effects installed';
    syncStarts();previews.refresh();prepareArt();
  }
  musicCollection.onchange=()=>renderPresets('music');
  function setPresets(slugs) {
    presets=new Set(slugs);
    for(const kind of Object.keys(modeTiles))renderPresets(kind);
  }
  async function refreshPresets() {
    const revision=++catalogRevision;
    checkingCatalog=doc.documentElement.dataset.androidStandalone==='true';
    setPresets([]);
    try {
      const r=await win.fetch('api/studio/modes',{mode:'same-origin',redirect:'error',cache:'no-store'});
      if(!r.ok) return;
      const data=await r.json();
      if(visible && revision===catalogRevision && Array.isArray(data?.presets)) {
        requiresSelection=['legacy-trial','desktop-cached','bundled','desktop-bundled'].includes(data.policy);
        checkingCatalog=false;
        setPresets(data.presets);
      }
    } catch { /* The local previews do not require a device preset catalog. */ }
    finally {
      if(revision===catalogRevision && checkingCatalog){
        checkingCatalog=false;
        if(visible)setPresets([]);
      }
    }
  }
  function startPreset(kind,preset,label) {
    const settings=kind==='music' ? musicLevels() : {brightness:Number(intensity.value),local:localClock()};
    submit(modeStartUrl,{preset,...settings},label,{pickerStart:true});
  }
  function localClock(){
    const now=new Date();
    return {year:now.getFullYear(),month:now.getMonth()+1,day:now.getDate(),hour:now.getHours(),minute:now.getMinutes(),second:now.getSeconds()};
  }
  function updateClock() {
    const now=new Date();
    $('clock-time').textContent=now.toLocaleTimeString(undefined,{timeZoneName:'short'});
    $('clock-time').dateTime=now.toISOString();

  }
  const sensitivitySlider=$('sensitivity');
  const gainHint=doc.createElement('p');
  gainHint.id='control-sensitivity-gain';
  gainHint.className='hint';
  gainHint.hidden=true;
  const scale=doc.createElement('div');
  scale.className='sensitivity-scale';
  scale.setAttribute('aria-hidden','true');
  scale.hidden=true;
  const bandStart=i=>Math.ceil(100*i/18);
  const multiplier=i=>i<10 ? (i+1)/10 : i-8;
  const bands=Array.from({length:19},(_,i)=>{
    const mark=doc.createElement('i');
    const start=bandStart(i);
    mark.dataset.start=String(start);
    mark.style.left=`${start}%`;
    if(i<18)mark.style.width=`${bandStart(i+1)-start}%`;
    if([0,4,9,13,18].includes(i)){
      const label=doc.createElement('span');
      label.textContent=`${multiplier(i)}×`;
      mark.append(label);
    }
    scale.append(mark);
    return mark;
  });
  const cursor=doc.createElement('b');
  scale.append(cursor);
  sensitivitySlider.after(scale,gainHint);
  function updateMusicLevels() {
    const value=sensitivitySlider.value;
    $('sensitivity-value').value=value;
    // Only the selected 2.10 target has a verified gain table. Never quantize
    // the actual slider, saved recipe, or command to the displayed range.
    gainHint.hidden=shown?.firmwareVersionLabel!=='2.10';
    scale.hidden=gainHint.hidden;
    sensitivitySlider.classList.toggle('banded',!scale.hidden);
    if(gainHint.hidden){
      gainHint.textContent='';
      sensitivitySlider.removeAttribute('aria-valuetext');
      return;
    }
    // Stock 2.10, 0x0800B664: floor(18*S/100), float table at 0x08012690.
    const index=Math.floor(18*Number(value)/100);
    const gain=multiplier(index);
    const low=bandStart(index), high=bandStart(index+1)-1;
    cursor.style.left=`${value}%`;
    bands.forEach((mark,i)=>{
      mark.classList.toggle('active',i===index);
      mark.classList.toggle('past',i<index);
    });
    const range=index===18 ? 'Setting 100' : `Settings ${low}–${high}`;
    const label=doc.createElement('strong');
    label.textContent=`${gain}× gain`;
    gainHint.replaceChildren(label,` · ${range}`);
    sensitivitySlider.setAttribute('aria-valuetext',`${value}, ${gain}× gain`);
  }

  function musicLevels() {
    return {intensity:Number(intensity.value),sensitivity:Number($('sensitivity').value)};
  }
  // No universal level command exists. Only a matching receipt for this selection
  // authorizes updating its original parameters. A tab is never such a receipt.
  function withLevel(recipe, musicEdit=false) {
    const body={...recipe.body}, level=Number(intensity.value);
    if(recipe.label==='Music') Object.assign(body,musicEdit ? musicLevels() : {intensity:level},{cacheOnly:true});
    if(recipe.label==='Clock') Object.assign(body,{brightness:level,local:localClock(),cacheOnly:true});
    if(recipe.label==='Lamp') body.intensity=level;
    if(recipe.label==='Weather' || recipe.label==='Animation') body.brightness=level;
    if(recipe.label==='Animation') body.cacheOnly=true;
    return body;
  }
  function applyLevel(commit, sensitivity=false) {
    if(!shown || !sameLightTarget(shown,verified())) {refreshDevice();return;}
    const recipe=adjusting || checkedAnimation || uploadedMusic || (acknowledged && acknowledged!=='Off' && resume);
    if(!recipe || animationPending || (sensitivity && recipe.label!=='Music')){
      if(sensitivity)noteLevel('Local only',musicLevels());
      return;
    }
    // Animation reselects the acknowledged item on commit only; withLevel forces cacheOnly.
    if(!commit && !['Lamp','Music'].includes(recipe.label))return;
    const body=withLevel(recipe,true);
    if(busy){if(adjusting)queuedLevel=body;return;}
    sendLevel(recipe,body);
  }
  function sendLevel(recipe,body) {
    if(body.intensity===recipe.body.intensity && body.brightness===recipe.body.brightness && body.sensitivity===recipe.body.sensitivity)return;
    submit(recipe.url,body,recipe.label,{adjust:recipe});
  }
  // A gesture spanning a power action or new selection cannot actuate its successor.
  const sliderValues=new Map(); // Also track silent changes made by Power On.
  for(const slider of [intensity,$('sensitivity')]){
    let pointer, key, deferredIntent=null;
    sliderValues.set(slider,slider.value);
    // Non-adjustment commands and device replacement change intent. An adjustment's
    // own ACK keeps the same recipe/intent, so repeats can coalesce behind it.
    const stamp=()=>`${intent}:${generation}:${focusEpoch(doc)}:${sameLightTarget(shown,verified())}:${adjusting?.label || checkedAnimation?.label || uploadedMusic?.label || acknowledged}`;
    slider.onpointerdown=e=>{pointer={id:e.pointerId,stamp:stamp()};key=undefined;};
    const endPointer=e=>{
      if(pointer?.id!==e.pointerId)return;
      if(e.type==='pointercancel'){pointer=undefined;deferredIntent=null;return;}
      const ending=pointer;ending.released=true;
      // Native range change can follow pointerup's listeners in this same turn.
      win.setTimeout(()=>{if(pointer===ending)pointer=undefined;},0);
    };
    win.addEventListener('pointerup',endPointer,true);win.addEventListener('pointercancel',endPointer,true);
    slider.onlostpointercapture=e=>{if(pointer?.id===e.pointerId && !pointer.released)pointer.stamp=null;};
    slider.onclick=()=>{if(pointer?.released)pointer=undefined;};
    slider.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key))return;
      if(!e.repeat){if(pointer?.released)pointer=undefined;key={name:e.key,stamp:stamp()};}
      else if(key?.name!==e.key)e.preventDefault(); // Held elsewhere, then focused here.
    };
    slider.onkeyup=e=>{if(key?.name===e.key)key=undefined;};
    slider.onblur=()=>{key=undefined;if(pointer)pointer.stamp=null;deferredIntent=null;};
    win.addEventListener('blur',slider.onblur);
    slider.oninput=slider.onchange=e=>{
      const eligible=(!pointer || pointer.stamp===stamp()) && (!key || key.stamp===stamp());
      const commit=e.type==='change', changed=slider.value!==sliderValues.get(slider) || (commit && deferredIntent===stamp());
      sliderValues.set(slider,slider.value);
      // An input received without a receipt stays local even if a start ACK
      // lands before change/pointerup. Never interpret release as a new action.
      deferredIntent=eligible && !commit && ['Clock','Weather','Animation'].includes(adjusting?.label || checkedAnimation?.label || acknowledged) ? stamp() : null;
      if(slider===intensity)paintLevel();else updateMusicLevels();
      if(changed && eligible){
        if(shown && !busy && !animationPending && !uploadedMusic && !checkedAnimation && (acknowledged===null || acknowledged==='Off')){
          // This target's explicit next-start settings, not the defaults on reload.
          if(slider===intensity){offLevel=Number(slider.value);if(offLevel)lastNonzero=offLevel;}
          else offSensitivity=Number(slider.value);
        }
        applyLevel(commit,slider!==intensity);
      }
    };
  }
  function syncMode() {
    syncStarts();
    for(const panel of root.querySelectorAll('[data-mode-panel]')) panel.hidden=panel.dataset.modePanel!==mode;
    previews.refresh();prepareArt();
    if(visible && mode==='weather')loadWeather();else weather?.close();
    win.clearInterval(clockTimer);
    if(visible && mode==='clock') { updateClock();clockTimer=win.setInterval(updateClock,1000); }
  }
  function activateTab(tab,notify=true) {
    if(!tab)return;
    if(notify && onModeChange){onModeChange(tab.value);return;}
    for(const t of tabs){
      const active=t===tab;
      t.tabIndex=active?0:-1;t.setAttribute('aria-selected',String(active));
      if(active)t.setAttribute('aria-current','page');else t.removeAttribute('aria-current');
    }
    if(mode!==tab.value){mode=tab.value;generation++;queuedLevel=false;pending=null;lastColor='';syncMode();}
  }
  tabs.forEach((tab,i)=>{
    tab.onclick=()=>activateTab(tab);
    tab.onkeydown=e=>{
      const n=tabs.length, next={ArrowRight:(i+1)%n,ArrowLeft:(i+n-1)%n,Home:0,End:n-1}[e.key];
      if(next===undefined) return;
      e.preventDefault();tabs[next].focus();activateTab(tabs[next]);
    };
  });
  const verified=() => { const d=getDevice(); return d?.ip && d.ip===d.ipAddress && d.port===9999 ? d : null; };
  const same=(a,b)=>a?.ip===b?.ip && a?.modeSelection===b?.modeSelection;
  const sameLightTarget=(a,b)=>same(a,b) && a?.macAddress===b?.macAddress;
  function syncDevice() {
    const device=verified();
    shown=device ? {...device} : null; // Snapshot proof: getDevice may mutate its object in place.
    updateMusicLevels();
    weather?.target(shown);
    syncStarts();
  }
  async function show() {
    visible=true; generation++; syncMode(); lastColor=''; refreshDevice(); await refreshPresets();
  }
  function hide() { visible=false; syncMode(); generation++; queuedLevel=false; pending=null; lastColor=''; }
  function sameSelection(job) {
    const matches=job.url===modeStartUrl ? same : sameLightTarget;
    return job.deviceRevision===deviceRevision && matches(job.device,verified());
  }
  function isCurrent(job) {
    return (job.power || job.adjust || (visible && job.g===generation)) && sameSelection(job);
  }
  async function run(job) {
    commandRevision++;busy=true;otherLampCommand=job.power || job.url!=='api/light';syncStarts();
    const musicRequest=job.url===modeStartUrl && job.body.sensitivity!==undefined;
    const lamp=job.url==='api/light' || job.url==='api/off';
    const verifyAnimation=job.url===animationUrl && job.adjust && job.adjust===checkedAnimation;
    const verifyMusic=musicRequest && job.adjust && job.adjust===uploadedMusic;
    let levelResult='Not confirmed';
    let lightOutcome='unknown', matched=false, clearSending;
    try {
      if(!isCurrent(job)) return;
      const animationReceipt=job.url===animationUrl ? resume?.receiptText : undefined;
      const clockRequest=job.url===modeStartUrl && job.body.local!==undefined;
      uploadedMusic=null;checkedAnimation=null;
      // An acknowledged Off may retain the pre-Off title, but no other
      // command (including an unsuccessful On) can reuse a prior permit.
      if(job.url!=='api/off')checkedRestore=null;
      adjusting=job.adjust || null;
      if(!adjusting)intent++;
      // Starting a command disarms live adjustments, not the last ACK for explicit On.
      acknowledged=null;
      lastCommand='';syncPower();
      if(job.power) headerStatus();
      else clearSending=headerStatus('checking', `Sending to ${job.device.name || job.device.ip}…`);
      // Revoke native work still pending for the old selection, including a cache-only resume.
      if(job.restore || verifyAnimation || verifyMusic || doc.documentElement.dataset.androidStandalone==='true' && (job.url===modeStartUrl || job.url===weatherUrl || (job.url===animationUrl && job.body.originalSlug)))
        targetAbort=new win.AbortController();
      // Only the explicit tap carries this permission; never save it in a Power recipe.
      const requestBody={ip:job.device.ip,...job.body};
      // Keep the readback requirement off saved settings and coalesced follow-ups.
      if(verifyMusic)requestBody.verifyActiveMusic=true;
      if(verifyAnimation)requestBody.brightnessKey=job.adjust.brightnessKey;
      if(job.restore)requestBody.resumeTicket=job.restore.ticket;
      if(musicRequest && job.adjust)noteLevel(verifyMusic?'Checking preset':'Requested',job.body);
      if(job.pickerStart && doc.documentElement.dataset.androidStandalone==='true')requestBody.reverifyOnExpiry=true;
      const r=await win.fetch(job.url,{signal:targetAbort?.signal,method:'POST',mode:'same-origin',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(requestBody)});
      const data=await r.json();
      if(job.body.selection && job.url===modeStartUrl && !r.ok && sameSelection(job)) {
        if(data.code==='mode_expired' && doc.documentElement.dataset.androidStandalone==='true') {
          headerStatus('error','Tap a Clock or Music preset to verify this Tittle. No mode command sent.');
          return; // Cache-only expiry must not disable the next explicit tile tap.
        }
        if(data.code==='idle_unverified' && doc.documentElement.dataset.androidStandalone==='true') {
          invalidateIdleSelection(job.device);
          return;
        }
        if(verifyMusic && data.code==='status_unverified'){
          refusedSelection=job.device.modeSelection;
          headerStatus('error','Tittle not verified. Use Probe and select in Settings.');
          return;
        }
        if(verifyMusic && ['music_unverified','preflight_failed','trial_timeout','data_required'].includes(data.code)){
          levelResult='Preset unverified';
          headerStatus('error','Tap the Music preset to apply changes.');
          return;
        }
        if(data.code==='data_required') {
          if(!job.body.cacheOnly)missing.add(job.body.preset);
          if(isCurrent(job))headerStatus('error', 'This preset is not cached on this Tittle. No upload or retry.');
          return;
        }
        if(['identity_unverified','selection_changed','selection_required','status_unverified'].includes(data.code))
          refusedSelection=job.device.modeSelection;
      }
      const kind=clockRequest?'clock':musicRequest?'music':null;
      if(kind && !r.ok && data?.code===`${kind}_final_ack_missing` && data.ok===false && data.modeAckVerified===false){
        if(isCurrent(job))headerStatus('error', `All ${kind} data sent; final acknowledgement not received. Check the Tittle.`);
        return; // No playback confirmation, brightness reapply, or retry.
      }
      if(clockRequest && !job.power && !r.ok && data?.ok===false && data.code==='mode_ack_unverified') {
        if(isCurrent(job))headerStatus('error', 'Clock command not confirmed.');
        return;
      }
      if(lamp && data?.ok===false && ['not-sent','sent-unverified'].includes(data.lightOutcome))lightOutcome=data.lightOutcome;
      if(!r.ok || data.ok!==true || data.error!==undefined || data.code!==undefined) throw Error(data?.error || `Request failed (HTTP ${r.status}).`);
      if(lamp && data.lightOutcome!==undefined && data.lightOutcome!=='acknowledged')throw Error('Inconsistent light command receipt.');
      const shortAck = data.lightAckVerified===true && data.responseHex==='00 00 0d 0a';
      if(job.url===modeStartUrl) {
        if(!job.adjust && !job.body.cacheOnly && data.preset===job.body.preset && data.modeAckVerified===false && data.uploadAckVerified===true){
          if(musicRequest && job.pickerStart && job.body.selection && isCurrent(job) && sameLightTarget(job.device,verified())){
            intent++; // Only a gesture begun AFTER this reply may request readback.
            uploadedMusic={url:job.url,body:{...job.body},label:'Music'};
          }
          if(isCurrent(job))headerStatus('ok', `${clockRequest?'Clock':'Music'} data acknowledged. Check the Tittle for playback.`);
          return; // No mode-start ACK: do not re-arm brightness or update power state.
        }
        if(data.preset!==job.body.preset || data.modeAckVerified!==true || data.uploadAckVerified===true) throw Error('No matching mode acknowledgement.');
      } else if(job.url===animationUrl) {
        if(job.restore){
          const prior=job.restore.animation;
          if(data.darkVerified!==true || data.activeVerified!==undefined || data.cacheUnverified!==true ||
              data.id!==prior.id || data.version!==prior.version || !validTicket(data.resumeTicket) ||
              data.resumeTicket===job.restore.ticket || data.resumeTicket===prior.brightnessKey ||
              !selectedCached(job.body,data,doc.documentElement.dataset.androidStandalone==='true'))
            throw Error('No matching animation restore acknowledgement.');
          if(!sameSelection(job) || !sameLightTarget(job.device,verified()))return;
          checkedAnimation={...prior,body:{...job.body}};
          checkedRestore={animation:checkedAnimation,ticket:data.resumeTicket};
          lastNonzero=job.body.brightness;offLevel=offSensitivity=null;
          acknowledged='Animation';matched=true;intent++;lastCommand=prior.receiptText;
          return; // Do not promote an unverified cache hit to a persistent recipe.
        }
        if(verifyAnimation){
          if(data.darkVerified!==undefined || data.activeVerified!==true || data.cacheUnverified!==job.adjust.cacheUnverified ||
              data.id!==job.adjust.id || data.version!==job.adjust.version ||
              !selectedCached(job.body,data,doc.documentElement.dataset.androidStandalone==='true'))
            throw Error('No matching animation brightness acknowledgement.');
          if(!sameSelection(job) || !sameLightTarget(job.device,verified()))return;
          checkedAnimation={...job.adjust,body:{...job.body}};
          if(!job.adjust.resumeAllowed){
            if(!needsSelection)blockPreviousPower();
            if(data.cacheUnverified===true && validTicket(data.resumeTicket) && data.resumeTicket!==job.adjust.brightnessKey){
              checkedRestore={animation:checkedAnimation,ticket:data.resumeTicket};
              lastNonzero=job.body.brightness || job.adjust.body.brightness || lastNonzero;
              offLevel=offSensitivity=null;acknowledged='Animation';
            }
            matched=true;lastCommand=job.adjust.receiptText;
            headerStatus('ok',`${job.device.name || job.device.ip} acknowledged Animation brightness.`);
            return; // A mode read and select ACK are not a payload receipt.
          }
        } else if(!cachedSelection(job.body,data))throw Error('No cached animation selection acknowledged.');
      } else if(job.url===weatherUrl) {
        if(data.weatherAckVerified!==true || data.cityId!==job.body.cityId || data.unit!==job.body.unit) throw Error('No matching Weather acknowledgement.');
      } else if(data.responseHex!=='00 00 10 00 0d 0a' && !shortAck) throw Error('The device did not acknowledge the light command.');
      if(sameSelection(job) && sameLightTarget(job.device,verified())) {
        const kind=job.url===animationUrl?'Animation':clockRequest?'Clock':musicRequest?'Music':job.url===weatherUrl?'Weather':job.url==='api/off'?'Off':'Lamp';
        // A direct Lamp or Weather change already has a transient confirmation; do not repeat it on expiry.
        lastCommand=clockRequest || musicRequest || (!job.power && (kind==='Lamp' || kind==='Weather')) ? '' : (animationReceipt ?? `Acknowledged: ${kind}`);
        if(!job.adjust)intent++; // A gesture begun during start has no authority from its later ACK.
        acknowledged=kind;matched=true;levelResult='Acknowledged';
        if(kind!=='Off'){
          resume={url:job.url,body:{...job.body},label:kind,...(animationReceipt ? {receiptText:animationReceipt} : {})};
          rememberPower(resume);offLevel=offSensitivity=null;
        } else retryPowerSave();
      }
      if(!job.power && isCurrent(job)) {
        headerStatus('ok', (clockRequest || musicRequest) && !job.adjust
          ? `${job.label} command acknowledged.` : `${job.device.name || job.device.ip} acknowledged ${job.label}.`);
        if(job.url===weatherUrl)return data.observation; // Fresh lookup used for the request, not device readback.
      }
    } catch(e) {
      if(isCurrent(job)) {
        if(!lamp)lastColor='';
        if(job.adjust && job.url===animationUrl){
          showPowerLevel(job.adjust.body.brightness);
          if(verifyAnimation)checkedAnimation=job.adjust; // A new gesture must verify again.
        }
        if(lamp){
          // An unverified write cannot drain queued drag events or replay on slider release.
          pending=null;
          const action=job.url==='api/off'?'Off':job.power?'On':'Lamp';
          const text=lightOutcome==='not-sent'?'not sent.':lightOutcome==='sent-unverified'?'sent; reply unverified.':'send status unknown.';
          const detail=lightOutcome==='not-sent'?e.message:lightOutcome==='sent-unverified'?
            `${e.message} The device may have changed. Check its lights.`:'Lumatess cannot tell whether the device command was sent. Check its lights.';
          headerStatus('error',`${action}: ${text}`,`${action} for ${job.device.name || 'device'} (${job.device.ip}): ${detail} No automatic retry.`);
        } else if(job.power) headerStatus('error', 'Power not confirmed.',
          `${job.label} for ${job.device.name || 'device'} (${job.device.ip}): ${e.message} Check the device before trying again.`);
        else headerStatus('error', `Not confirmed: ${e.message}`);
      }
    }
    finally {
      targetAbort=null;
      if(musicRequest && job.adjust)noteLevel(levelResult,job.body);
      clearSending?.(); // Never clear a newer header message.
      const latest=matched && job.adjust && queuedLevel;queuedLevel=false;adjusting=null;
      busy=false;otherLampCommand=false;syncStarts();
      // Coalesce native picker/slider events; a newer Off cancels any queued color.
      const next=pending; pending=null;
      if(matched && next && isCurrent(next)) void run(next);
      else if(latest && (checkedAnimation || resume)) sendLevel(checkedAnimation || resume,latest);
    }
  }
  function submit(url,body,label,{power:powerCommand=false,adjust=null,pickerStart=false,restore=null}={}) {
    if(animationPending || ((url===modeStartUrl || url===weatherUrl || url===animationUrl) && busy)) return; // An explicit mode start never enters the light-control queue.
    const matches=url===modeStartUrl ? same : sameLightTarget;
    if((!visible && !powerCommand && !adjust) || !shown || !matches(shown,verified())) {refreshDevice();lastColor='';return;}
    if(url===modeStartUrl && (requiresSelection || body.selection)){
      if(!shown.modeSelection || shown.modeSelection===refusedSelection || missing.has(body.preset))return;
      body={...body,selection:shown.modeSelection};
    }
    const job={url,body,label,device:shown,g:generation,deviceRevision,power:powerCommand,adjust,pickerStart,restore};
    if(busy) pending=job; else return run(job);
  }
  function applyColor(force=false) {
    if(!visible || mode!=='lamp' || !shown || otherLampCommand || animationPending)return;
    if(!sameLightTarget(shown,verified())){refreshDevice();return;}
    const hex=lamp.color(), level=Number(intensity.value);
    if(!/^#[a-f0-9]{6}$/i.test(hex)||!Number.isInteger(level)||level<0||level>255) return;
    const value=hex+':'+level;if(!force && lastColor===value) return;lastColor=value;
    const [red,green,blue]=hex.slice(1).match(/../g).map(v=>parseInt(v,16));
    submit('api/light',{red,green,blue,intensity:level},'the color command');
  }
  // Only successive Lamp colors share the Lamp queue; never inherit a different command's ACK.
  const lamp=mountLamp(root.querySelector('#panel-lamp'),()=>`${generation}:${deviceRevision}:${otherLampCommand}:${animationPending}:${focusEpoch(doc)}`,applyColor);
  function showPowerLevel(level){
    intensity.value=String(level);sliderValues.set(intensity,intensity.value);
    paintLevel();
  }
  // Share the control lock, gesture epochs and ACK state, but never enter or
  // drain the drag queue. The native proof belongs only to this one dispatch.
  async function setupLamp(device, {green,lightResult}, signal, selected, expired) {
    const revision=deviceRevision;
    const current=()=>!signal.aborted && selected() && revision===deviceRevision &&
      shown?.ip===device.ipAddress && shown.verifiedMac===device.macAddress &&
      shown.name===device.name && shown.firmwareVersionLabel===device.firmwareVersionLabel && sameLightTarget(shown,verified());
    if(!current())return 'stale';
    if(busy || animationPending || pending)return 'lamp-not-sent';
    busy=otherLampCommand=true;commandRevision++;intent++;checkedAnimation=null;uploadedMusic=null;acknowledged=null;lastCommand='';
    try {
      syncStarts();
      if(!current())return 'stale';
      const request={ip:device.ipAddress,...green,setupDevice:device};
      const reply=win.fetch('api/light',{signal,method:'POST',mode:'same-origin',redirect:'error',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(request)});
      const response=await Promise.race([reply,expired]);
      if(!current())return 'stale';
      const data=await Promise.race([response.json(),expired]);
      if(!current())return 'stale';
      const result=lightResult(response.ok,data);
      if(result==='ok') {
        intent++;acknowledged='Lamp';offLevel=offSensitivity=null;
        resume={url:'api/light',body:{...green},label:'Lamp'};
        rememberPower(resume);showPowerLevel(green.intensity);lamp.showGreen();
        lastColor=lamp.color()+':'+green.intensity;
      }
      return result;
    } catch {return current()?'lamp-unconfirmed':'stale';}
    finally {busy=otherLampCommand=false;syncStarts();}
  }
  function powerAction(turnOn){
    if(busy || animationPending || !shown || !sameLightTarget(shown,verified())) {refreshDevice();return;}
    generation++;queuedLevel=false;pending=null;lastColor='';headerStatus();
    if(!turnOn)return submit('api/off',{},'Off',{power:true});
    if(manualOnly()){
      if(acknowledged!=='Off' || !checkedRestore){
        headerStatus('error','On: not sent. Select the animation again.');return;
      }
      const chosen=checkedRestore.animation;
      const level=(offLevel ?? chosen.body.brightness) || lastNonzero || 64;
      showPowerLevel(level);
      return submit(animationUrl,{originalSlug:chosen.body.originalSlug,brightness:level,cacheOnly:true},
        'Animation',{power:true,restore:checkedRestore});
    }
    const saved=resume?null:readPowerRecord();
    const recipe=resume || (saved && {label:saved.kind,url:powerRoutes[saved.kind],body:saved.settings});
    const desired=offLevel ?? (saved ? saved.settings.brightness ?? saved.settings.intensity : Number(intensity.value));
    const level=desired || lastNonzero || saved?.lastNonzero || 64;
    if(!recipe){
      const [red,green,blue]=lamp.color().slice(1).match(/../g).map(v=>parseInt(v,16));
      showPowerLevel(level);
      return submit('api/light',{red,green,blue,intensity:level},'Lamp',{power:true});
    }
    const {url,label}=recipe;
    const bound=url===modeStartUrl && (requiresSelection || saved?.bound || recipe.body.selection);
    if((url===modeStartUrl && ((requiresSelection!==null && !presets.has(recipe.body.preset)) || missing.has(recipe.body.preset))) ||
       (bound && (!shown.modeSelection || shown.modeSelection===refusedSelection)) ||
       (url===weatherUrl && !shown.modeSelection)){
      headerStatus('error','On: not sent.','Saved settings are unavailable for this selection.');return;
    }
    showPowerLevel(level);
    const body=withLevel(recipe);
    if(bound || label==='Weather')body.selection=shown.modeSelection;
    if(label==='Music'){
      body.sensitivity=offSensitivity ?? body.sensitivity;
      const slider=$('sensitivity');slider.value=String(body.sensitivity);sliderValues.set(slider,slider.value);updateMusicLevels();
    }
    return submit(url,body,label,{power:true});
  }
  for(const button of [power,on])if(button){
    guardButtonGesture(button,()=>`${commandEpoch()}:${button.disabled}:${sameLightTarget(shown,verified())}`);
    button.onclick=()=>powerAction(button===on);
  }
  function refreshDevice() {
    const next=verified();
    if(!same(next,shown)){missing.clear();refusedSelection=null;}
    if (!sameLightTarget(next,shown)) {
      if(!desktop) previews.select(null);
      targetAbort?.abort();
      intent++;queuedLevel=false;adjusting=null;checkedAnimation=null;uploadedMusic=null;acknowledged=null;resume=null;lastCommand=null;
      lastNonzero=0;offLevel=offSensitivity=null;unsavedPower=null;checkedRestore=null;needsSelection=false;
      deviceRevision++; pending=null; lastColor='';
    }
    syncDevice();
  }
  function cachedSelection(selection,data){
    return cachedAnimationReceipt(selection,data,doc.documentElement.dataset.androidStandalone==='true');
  }
  // Lock out header writes while the independent gallery sender is on the wire.
  function beginAnimation(device){
    if(busy || animationPending || !shown || !sameLightTarget(device,verified()))return null;
    const revision=deviceRevision;
    intent++;animationPending=true;checkedRestore=null;checkedAnimation=null;uploadedMusic=null;acknowledged=null;lastCommand='';syncPower();
    return (selection,data,receiptText)=>{
      animationPending=false;
      if(revision===deviceRevision && sameLightTarget(device,verified()) && data){
        const resumeAllowed=cachedSelection(selection,data);
        if(!resumeAllowed && selection.originalSlug && (data.cacheUnverified===true &&
            selectedCached(selection,data,doc.documentElement.dataset.androidStandalone==='true') ||
            data.outcome==='uploaded' && validTicket(data.brightnessKey))){
          blockPreviousPower();lastNonzero=selection.brightness || lastNonzero;
        }
        if(selection.originalSlug && data.originalSlug===selection.originalSlug && typeof data.brightnessKey==='string' &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.brightnessKey)){
          intent++;
          checkedAnimation={url:animationUrl,body:{...selection},label:'Animation',receiptText,resumeAllowed,
            brightnessKey:data.brightnessKey,cacheUnverified:data.cacheUnverified,id:data.id,version:data.version};
        }
        if(resumeAllowed){
          intent++;resume={url:animationUrl,body:{...selection},label:'Animation',receiptText};acknowledged='Animation';
          rememberPower(resume);offLevel=offSensitivity=null;
          lastCommand=receiptText ?? 'Acknowledged: Animation';
        } else if(receiptText)lastCommand=receiptText;
      }
      syncPower();
    };
  }
  return {show,hide,warmPosters,refreshDevice,beginAnimation,commandEpoch,selectionEpoch,setupLamp,selectMode:value=>activateTab(tabs.find(t=>t.value===value),false)};
}
