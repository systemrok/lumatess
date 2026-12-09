import {createPreviewController,guardButtonGesture,focusEpoch} from './studio-preview.js';
import {mountCube,lampPoints} from './bloom-cube.js';

// Picker order follows the retail reference; the last three Music positions are inferred.
const modeTiles={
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
  ],
};

// Only modeTiles supplies slugs. Artwork has no transport capability.
function presetThumbnail(doc,button,slug,previews) {
  const art=doc.createElement('span'), image=doc.createElement('img');
  art.className='factory-image preset-art';art.setAttribute('aria-hidden','true');
  const poster=`preset-previews/${slug}.png`, motion=`preset-previews/${slug}.webp`;
  image.alt='';image.decoding='async';image.src=poster;art.append(image);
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
  const cube=get('lamp-cube'), level=doc.getElementById('header-brightness'), paint=mountCube(cube);
  function drawCube(){
    const hex=lampHex(selected);
    const available=paint(hex,()=>lampPoints(hex));
    cube.style.setProperty('--lamp-level',String(Number(level.value)/255));
    cube.setAttribute('aria-label',available?`Lamp illustration: ${hex}, brightness ${level.value} of 255`:'Lamp illustration unavailable');
  }
  level.addEventListener('input',drawCube);level.addEventListener('change',drawCube);
  const match=()=>slots.findIndex(v=>v && lampHex(v)===lampHex(selected));
  function draw(){
    const [h,s]=selected, col=lampHex(selected), angle=h*Math.PI/180, degrees=Math.round(h)%360;
    panel.style.setProperty('--lamp-color',col);
    wheel.style.setProperty('--cursor-x',(50+49*s*Math.sin(angle))+'%');
    wheel.style.setProperty('--cursor-y',(50-49*s*Math.cos(angle))+'%');
    wheel.setAttribute('aria-valuenow',degrees);
    wheel.setAttribute('aria-valuetext',`${degrees} degrees, ${Math.round(s*100)} percent saturation, ${col}`);
    drawCube();
    const idx=match(), used=slots.filter(Boolean).length;
    star.textContent=replacing?'Cancel':idx>=0?'★ Remove favorite':used===6?'☆ Replace a favorite…':'Save';
    count.textContent=`${used} / 6`; undo.hidden=!last || replacing;
    buttons.forEach((b,i)=>{
      const color=slots[i] && lampHex(slots[i]); b.disabled=!color;
      b.setAttribute('aria-pressed',String(!replacing && idx===i));
      b.setAttribute('aria-label',color?`${replacing?'Replace':'Recall'} favorite ${i+1}, ${color}`:`Favorite ${i+1}, empty`);
      b.firstChild.style.backgroundColor=color || ''; b.firstChild.textContent=color?'':'–';
    });
    const note=replacing?`Tap the favorite to replace with ${col}.`:message || (used?'Tap a swatch to recall its color.':'Choose a color, then tap Save.');
    if(notice.textContent!==note)notice.textContent=note;
  }
  function choose(value,force=false){selected=value;replacing=false;message='';draw();apply(force);}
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
    choose([s>.001?(Math.atan2(x,-y)*180/Math.PI+360)%360:selected[0],s]);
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
  draw();return ()=>lampHex(selected);
}

// This panel has no power readback. Only explicit control events can send a command.
export function mountControl(root, {getDevice, onModeChange, headerStatus=()=>{}}) {
  const $ = name => root.querySelector(`#control-${name}`);
  const doc=root.ownerDocument, win=doc.defaultView;
  const desktop=doc.documentElement.dataset.helpEdition!=='android';
  const previews=createPreviewController(doc,{hover:desktop,enabled:()=>visible && (mode==='clock' || mode==='music')});
  const intensity=doc.getElementById('header-brightness'), readout=doc.getElementById('level-readout');
  let visible=false, generation=0, shown=null;
  let busy=false, otherLampCommand=false, pending=null, lastColor='', deviceRevision=0;
  const power=doc.getElementById('device-power'), on=doc.getElementById('device-resume');
  const modeStatus=doc.getElementById('selection-mode');
  const animationUrl='api/studio/device/play';
  // Scoped to one verified selection. Never derive a resume command from a tab,
  // a saved device, a transfer-only receipt or a mode name reported by a probe.
  let resume=null, lastCommand=null, animationPending=false;
  let acknowledged=null, adjusting=null, queuedLevel=false, intent=0, commandRevision=0;
  const commandEpoch=()=>`${generation}:${intent}:${commandRevision}:${busy}:${animationPending}`;
  function paintLevel(){
    doc.documentElement.style.setProperty('--header-level',String(acknowledged==='Off'?0:Number(intensity.value)/255));
  }
  function syncPower(){
    paintLevel();
    power?.setAttribute('aria-pressed',String(acknowledged==='Off'));
    on?.setAttribute('aria-pressed',String(acknowledged!==null && acknowledged!=='Off'));
    for(const button of [power,on])if(button)button.disabled=busy || animationPending || !shown;
    if(modeStatus)modeStatus.textContent=lastCommand ?? (!shown?.modeSnapshot ? '' :
      shown.modeSnapshot==='Unavailable' ? 'Mode not reported' : `Mode at selection: ${shown.modeSnapshot}`);
  }
  const weatherTab=doc.getElementById('tab-weather');
  if(weatherTab && doc.documentElement.dataset.androidStandalone==='true')weatherTab.hidden=false;
  const tabs=[...doc.getElementById('control-mode').querySelectorAll('[role=tab]')].filter(tab=>!tab.hidden);
  const weatherUrl='api/studio/weather/start';
  let weather, weatherLoad, targetAbort;
  const weatherReady=()=>Boolean(visible && mode==='weather' && !busy && shown?.modeSelection && sameLightTarget(shown,verified()));
  function loadWeather(){
    if(weather){weather.open();return;}
    weatherLoad ??= import('./studio-weather.js').then(({mountWeather})=>{
      weather=mountWeather(root.querySelector('#panel-weather'),{canStart:weatherReady, hasSelection:()=>Boolean(shown?.modeSelection), start:(city,unit)=>{
        if(!weatherReady())return;
        const body={cityId:city[0],unit,brightness:Number(intensity.value)};
        if(shown.modeSelection) body.selection=shown.modeSelection;
        return submit(weatherUrl,body,`Weather for ${city[1]} (°${unit})`);
      }});
      const apply=root.querySelector('#weather-apply');
      guardButtonGesture(apply,()=>`${commandEpoch()}:${apply.disabled}`);
      if(visible && mode==='weather')weather.open();
    }).catch(()=>{weatherLoad=null;root.querySelector('#weather-hint').textContent='Weather controls unavailable. Reopen the tab to try again.';});
  }
  let mode='lamp';
  let clockTimer;
  let presets=new Set(), catalogRevision=0;
  let requiresSelection=false, refusedSelection=null;
  const missing=new Set(); // Only for this probe; the catalogue is not a cube inventory.
  const modeStartUrl='api/studio/modes/start';
  const grids={clock:$('face'),music:$('effect')}, chosen={};
  const preferred={clock:'digital',music:'glow'}, selected={};
  const authorizedPresetTarget=()=>!requiresSelection || (shown?.modeSelection && shown.modeSelection!==refusedSelection);
  function canStartPreset(kind,slug) {
    return visible && mode===kind && !busy && shown && authorizedPresetTarget() &&
      !(requiresSelection && missing.has(slug)) && presets.has(slug);
  }
  function syncStarts() {
    syncPower();weather?.sync();
    for(const kind of ['clock','music']){
      for(const tile of grids[kind].querySelectorAll('button')){
        const absent=requiresSelection && missing.has(tile.value);
        const unavailable=!canStartPreset(kind,tile.value);
        // Desktop cards stay tabbable for local illustration; activation still checks eligibility.
        if(desktop)tile.setAttribute('aria-disabled',String(unavailable));
        else tile.disabled=unavailable;
        if(requiresSelection)tile.title=absent?'Not cached on this Tittle':'';
      }
      const hint=$(kind+'-hint');
      hint.textContent=!modeTiles[kind].some(([slug])=>presets.has(slug)) ? 'No verified presets available.' : !shown ? 'Connect a device to use these presets.' :
        !authorizedPresetTarget() ? 'In Settings, probe and select a compatible Tittle to use these presets.' : '';
      hint.hidden=!hint.textContent;
    }
  }
  function syncPicker(kind){
    for(const button of grids[kind].querySelectorAll('button')){
      const on=button.value===selected[kind];button.setAttribute('aria-pressed',String(on));
    }
    if(kind==='clock')updateClock();
    else updateMusicLevels();
    syncStarts();
  }
  function setPresets(slugs) {
    presets=new Set(slugs);
    for(const [kind,tiles] of Object.entries(modeTiles)){
      const available=tiles.filter(([slug])=>presets.has(slug));
      selected[kind]=available.some(([s])=>s===preferred[kind])?preferred[kind]:available[0]?.[0];
      grids[kind].replaceChildren();
      $(kind+'-count').textContent=`${available.length} ${kind==='clock'?(available.length===1?'face':'faces'):(available.length===1?'effect':'effects')}`;
      for(const [slug,label] of available){
        const button=doc.createElement('button'), caption=doc.createElement('span');
        const title=doc.createElement('strong'), check=doc.createElement('span');
        button.className='factory-card';button.setAttribute('aria-label',label);
        caption.className='preset-caption';title.textContent=label;
        check.className='preset-check';check.setAttribute('aria-hidden','true');check.textContent='✓';
        caption.append(title,check);button.type='button';button.value=slug;
        button.append(presetThumbnail(doc,button,slug,previews),caption);
        guardButtonGesture(button,()=>`${commandEpoch()}:${Boolean(canStartPreset(kind,slug) && same(shown,verified()))}`);
        button.onclick=()=>{
          if(!button.isConnected || !canStartPreset(kind,slug)) return;
          if(!same(shown,verified())) {refreshDevice();return;}
          chosen[kind]=preferred[kind]=selected[kind]=slug;previews.select(button);generation++;headerStatus();syncPicker(kind);
          startPreset(kind,slug,label);
        };
        grids[kind].append(button);
      }
      if(!available.length)grids[kind].textContent=kind==='clock'?'No verified faces installed':'No verified effects installed';
      syncPicker(kind);
    }
    syncPreview();
  }
  async function refreshPresets() {
    const revision=++catalogRevision;
    setPresets([]);
    try {
      const r=await win.fetch('api/studio/modes',{mode:'same-origin',redirect:'error',cache:'no-store'});
      if(!r.ok) return;
      const data=await r.json();
      if(visible && revision===catalogRevision && Array.isArray(data?.presets)) {
        requiresSelection=data.policy==='desktop-cached' || data.policy==='bundled' || data.policy==='desktop-bundled';
        setPresets(data.presets);
      }
    } catch { /* The local previews do not require a device preset catalog. */ }
  }
  function startPreset(kind,preset,label) {
    if(kind==='music') {
      submit(modeStartUrl,{preset,...musicLevels()},`the ${label} visualizer request`);
      return;
    }
    submit(modeStartUrl,{preset,brightness:Number(intensity.value),local:localClock()},`the ${label} clock request`);
  }
  function localClock(){
    const now=new Date();
    return {year:now.getFullYear(),month:now.getMonth()+1,day:now.getDate(),hour:now.getHours(),minute:now.getMinutes(),second:now.getSeconds()};
  }
  function updateClock() {
    const now=new Date();
    $('clock-time').textContent=now.toLocaleTimeString(undefined,{timeZoneName:'short'});
    $('clock-time').dateTime=now.toISOString();
    const dial=$('clock-dial');dial.hidden=selected.clock!=='analog';
    dial.style.setProperty('--hour',`${(now.getHours()%12)*30+now.getMinutes()/2}deg`);
    dial.style.setProperty('--minute',`${now.getMinutes()*6+now.getSeconds()/10}deg`);
  }
  function updateMusicLevels() {
    $('sensitivity-value').value=$('sensitivity').value;
  }
  function syncPreview() {
    const slug=chosen[mode];
    previews.select(visible && slug ? grids[mode]?.querySelector(`button[value="${slug}"]`) : null);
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
    const recipe=adjusting || (acknowledged && acknowledged!=='Off' && resume);
    if(!recipe || animationPending || (sensitivity && recipe.label!=='Music'))return;
    if(recipe.label==='Animation') {
      if(commit)headerStatus('info','Animation brightness applies on the next explicit start.');
      return;
    }
    if(!commit && !['Lamp','Music'].includes(recipe.label))return;
    const body=withLevel(recipe,true);
    if(busy){if(adjusting)queuedLevel=body;return;}
    sendLevel(recipe,body);
  }
  function sendLevel(recipe,body) {
    if(body.intensity===recipe.body.intensity && body.brightness===recipe.body.brightness && body.sensitivity===recipe.body.sensitivity)return;
    submit(recipe.url,body,recipe.label,false,recipe);
  }
  // A gesture spanning a power action or new selection cannot actuate its successor.
  for(const slider of [intensity,$('sensitivity')]){
    let pointer, key, previous=slider.value, deferredIntent=null;
    // Non-adjustment commands and device replacement change intent. An adjustment's
    // own ACK keeps the same recipe/intent, so repeats can coalesce behind it.
    const stamp=()=>`${intent}:${generation}:${focusEpoch(doc)}:${sameLightTarget(shown,verified())}:${adjusting?.label || acknowledged}`;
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
      const commit=e.type==='change', changed=slider.value!==previous || (commit && deferredIntent===stamp());
      previous=slider.value;
      // An input received without a receipt stays local even if a start ACK
      // lands before change/pointerup. Never interpret release as a new action.
      deferredIntent=eligible && !commit && ['Clock','Weather','Animation'].includes(adjusting?.label || acknowledged) ? stamp() : null;
      readout.value=intensity.value;
      paintLevel();
      updateClock();updateMusicLevels();
      if(changed && eligible)applyLevel(commit,slider!==intensity);
    };
  }
  function syncMode() {
    syncStarts();
    for(const panel of root.querySelectorAll('[data-mode-panel]')) panel.hidden=panel.dataset.modePanel!==mode;
    syncPreview();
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
    let lightOutcome='unknown', matched=false, clearSending;
    try {
      if(!isCurrent(job)) return;
      const clockRequest=job.url===modeStartUrl && job.body.local!==undefined;
      adjusting=job.adjust || null;
      if(!adjusting)intent++;
      acknowledged=null;
      if(job.url!=='api/off')resume=null;
      lastCommand='';syncPower();
      if(job.power) headerStatus();
      else clearSending=headerStatus('checking', `Sending to ${job.device.name || job.device.ip}…`);
      // Revoke native work still pending for the old selection, including a cache-only resume.
      if(doc.documentElement.dataset.androidStandalone==='true' && (job.url===weatherUrl || (job.url===animationUrl && job.body.originalSlug)))
        targetAbort=new win.AbortController();
      const r=await win.fetch(job.url,{signal:targetAbort?.signal,method:'POST',mode:'same-origin',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({ip:job.device.ip,...job.body})});
      const data=await r.json();
      if(requiresSelection && job.url===modeStartUrl && !r.ok && sameSelection(job)) {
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
      if(lamp && data?.ok===false && ['not-sent','sent-unverified'].includes(data.lightOutcome))lightOutcome=data.lightOutcome;
      if(!r.ok || data.ok!==true || data.error!==undefined || data.code!==undefined) throw Error(data?.error || `Request failed (HTTP ${r.status}).`);
      if(lamp && data.lightOutcome!==undefined && data.lightOutcome!=='acknowledged')throw Error('Inconsistent light command receipt.');
      const shortAck = data.lightAckVerified===true && data.responseHex==='00 00 0d 0a';
      if(job.url===modeStartUrl) {
        if(data.preset===job.body.preset && data.modeAckVerified===false && data.uploadAckVerified===true){
          if(isCurrent(job))headerStatus('ok', `${clockRequest?'Clock':'Music'} data acknowledged. Check the Tittle for playback.`);
          return; // No mode-start ACK: do not re-arm brightness or update power state.
        }
        if(data.preset!==job.body.preset || data.modeAckVerified!==true || data.uploadAckVerified===true) throw Error('No matching mode acknowledgement.');
      } else if(job.url===animationUrl) {
        if(!cachedSelection(job.body,data))throw Error('No cached animation selection acknowledged.');
      } else if(job.url===weatherUrl) {
        if(data.weatherAckVerified!==true || data.cityId!==job.body.cityId || data.unit!==job.body.unit) throw Error('No matching Weather acknowledgement.');
      } else if(data.responseHex!=='00 00 10 00 0d 0a' && !shortAck) throw Error('The device did not acknowledge the light command.');
      if(sameSelection(job) && sameLightTarget(job.device,verified())) {
        const kind=job.url===animationUrl?'Animation':clockRequest?'Clock':musicRequest?'Music':job.url===weatherUrl?'Weather':job.url==='api/off'?'Off':'Lamp';
        lastCommand=`Acknowledged: ${kind}`;
        if(!job.adjust)intent++; // A gesture begun during start has no authority from its later ACK.
        acknowledged=kind;matched=true;
        if(kind!=='Off')
          resume={url:job.url,body:{...job.body},label:kind};
      }
      if(!job.power && isCurrent(job)) {
        headerStatus('ok', `${job.device.name || job.device.ip} acknowledged ${job.label}.`);
        if(job.url===weatherUrl)return data.observation; // Fresh lookup used for the request, not device readback.
      }
    } catch(e) {
      if(isCurrent(job)) {
        if(!lamp)lastColor='';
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
      clearSending?.(); // Never clear a newer header message.
      if(!matched && sameSelection(job))resume=null;
      const latest=matched && job.adjust && queuedLevel;queuedLevel=false;adjusting=null;
      busy=false;otherLampCommand=false;syncStarts();
      // Coalesce native picker/slider events; a newer Off cancels any queued color.
      const next=pending; pending=null;
      if(matched && next && isCurrent(next)) void run(next);
      else if(latest && resume) sendLevel(resume,latest);
    }
  }
  function submit(url,body,label,powerCommand=false,adjust=null) {
    if(animationPending || ((url===modeStartUrl || url===weatherUrl || url===animationUrl) && busy)) return; // An explicit mode start never enters the light-control queue.
    const matches=url===modeStartUrl ? same : sameLightTarget;
    if((!visible && !powerCommand && !adjust) || !shown || !matches(shown,verified())) {refreshDevice();lastColor='';return;}
    if(url===modeStartUrl && requiresSelection){
      if(!shown.modeSelection || shown.modeSelection===refusedSelection || missing.has(body.preset))return;
      body={...body,selection:shown.modeSelection};
    }
    const job={url,body,label,device:shown,g:generation,deviceRevision,power:powerCommand,adjust};
    if(busy) pending=job; else return run(job);
  }
  function applyColor(force=false) {
    if(!visible || mode!=='lamp' || !shown || otherLampCommand || animationPending)return;
    if(!sameLightTarget(shown,verified())){refreshDevice();return;}
    const hex=lampColor(), level=Number(intensity.value);
    if(!/^#[a-f0-9]{6}$/i.test(hex)||!Number.isInteger(level)||level<0||level>255) return;
    const value=hex+':'+level;if(!force && lastColor===value) return;lastColor=value;
    const [red,green,blue]=hex.slice(1).match(/../g).map(v=>parseInt(v,16));
    submit('api/light',{red,green,blue,intensity:level},'the color command');
  }
  // Only successive Lamp colors share the Lamp queue; never inherit a different command's ACK.
  const lampColor=mountLamp(root.querySelector('#panel-lamp'),()=>`${generation}:${deviceRevision}:${otherLampCommand}:${animationPending}:${focusEpoch(doc)}`,applyColor);
  function powerAction(turnOn){
    if(busy || animationPending || !shown || !sameLightTarget(shown,verified())) {refreshDevice();return;}
    generation++;queuedLevel=false;pending=null;lastColor='';headerStatus();
    if(!turnOn)return submit('api/off',{},'Off',true);
    if(!resume){headerStatus('error','On: not sent. Choose a mode to turn on.','No previous settings verified for this selection.');return;}
    const {url,label}=resume, body=withLevel(resume);
    return submit(url,body,label,true);
  }
  for(const button of [power,on])if(button){
    guardButtonGesture(button,()=>`${commandEpoch()}:${button.disabled}:${sameLightTarget(shown,verified())}`);
    button.onclick=()=>powerAction(button===on);
  }
  function refreshDevice() {
    const next=verified();
    if(!same(next,shown)){missing.clear();refusedSelection=null;}
    if (!sameLightTarget(next,shown)) {
      targetAbort?.abort();
      intent++;queuedLevel=false;adjusting=null;acknowledged=null;resume=null;lastCommand=null;
      deviceRevision++; pending=null; lastColor='';
    }
    syncDevice();
  }
  function cachedSelection(selection,data){
    if(data?.ok!==true || data.outcome!=='selected-cached' || data.uploadPackets!==0 ||
       (data.uploadBytes!==undefined && data.uploadBytes!==0) || data.error!==undefined || data.code!==undefined || data.factoryOutcome!==undefined)return false;
    if(selection?.originalSlug)return data.originalSlug===selection.originalSlug &&
      (doc.documentElement.dataset.androidStandalone==='true' ? data.kind==='scene' && data.id===undefined : data.kind===undefined || data.kind==='scene');
    return Number.isSafeInteger(selection?.id) && data.id===selection.id && (data.kind===undefined || ['factory-binary','factory-frames'].includes(data.kind));
  }
  // Lock out header writes while the independent gallery sender is on the wire.
  function beginAnimation(device){
    if(busy || animationPending || !shown || !sameLightTarget(device,verified()))return null;
    const revision=deviceRevision;
    intent++;animationPending=true;acknowledged=null;resume=null;lastCommand='';syncPower();
    return (selection,data)=>{
      animationPending=false;
      if(revision===deviceRevision && sameLightTarget(device,verified()) && cachedSelection(selection,data)){
        intent++;resume={url:animationUrl,body:{...selection},label:'Animation'};acknowledged='Animation';lastCommand='Acknowledged: Animation';
      }
      syncPower();
    };
  }
  return {show,hide,refreshDevice,beginAnimation,commandEpoch,selectMode:value=>activateTab(tabs.find(t=>t.value===value),false)};
}
