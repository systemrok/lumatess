// Keep the per-device lock across controls, including gallery navigation. Dismissing
// UI cannot recall a command the server may already have forwarded to hardware.
const pendingByDocument = new WeakMap();
const activeOfferByDocument = new WeakMap();
const sameTarget = (a, b) => a?.ip === b?.ip && a?.macAddress === b?.macAddress && a?.name === b?.name && a?.modeSelection === b?.modeSelection;

// Render only server-offered names. The opaque token is never an address or a user-entered slot.
export function replacementPrompt(host, {choices,device,name,current,confirm,cancel}) {
  const doc=host.ownerDocument;
  const el=(tag,text)=>{const e=doc.createElement(tag); e.textContent=text; return e;};
  const identity=`${device.name || 'Tittle'} (${device.ip})`;
  if (!Array.isArray(choices) || !choices.length) {
    host.textContent=`The owner must designate a replaceable slot on ${identity} before installing “${name}”.`;
    return;
  }
  const tokens=new Map();
  const select=el('select',''); select.setAttribute('aria-label','Animation to replace');
  const empty=el('option','Choose an animation to replace…'); empty.value=''; select.append(empty);
  for (const choice of choices) {
    if (typeof choice?.token!=='string' || !choice.token || tokens.has(choice.token) || typeof choice.label!=='string' || !choice.label.trim()) {
      host.textContent='Invalid replacement choices. Nothing sent.'; return;
    }
    tokens.set(choice.token,choice.label);
    const option=el('option',choice.label); option.value=choice.token; select.append(option);
  }
  const question=el('p',`Install “${name}” on ${identity}? Choose what to replace.`);
  const yes=el('button','Confirm replacement'), no=el('button','Cancel replacement'); yes.type=no.type='button'; yes.disabled=true;
  let reviewed='';
  select.onchange=()=>{
    reviewed=select.value; yes.disabled=!tokens.has(reviewed);
    if (!yes.disabled) question.textContent=`Replace “${tokens.get(select.value)}” with “${name}” on ${identity}?`;
  };
  yes.onclick=()=>{
    if (!host.contains(yes) || yes.disabled || !tokens.has(select.value)) return;
    if (select.value!==reviewed) { select.onchange(); return; }
    host.replaceChildren(); if(current()) confirm(reviewed); else cancel();
  };
  no.onclick=()=>{host.replaceChildren();cancel();};
  host.replaceChildren(question,select,yes,no); select.focus();
}

// Receipts are not readback of the display. Android Factory may omit upload
// counts. Original uploads include byte and packet counts on both transports.
const preflightStatus = new Map(Object.entries({local_only:403, method:405, content_type:415, body_too_large:413,
  invalid_request:400, busy:409, not_found:404, factory_integrity:503}));
// Hosted New allocates its own slot; only the Original slug identifies the tile.
// Standalone New never includes a slot ID. Keep the compact hosted reply compatible.
function originalIdentity(data, standalone) {
  if(standalone)return data.kind==='scene' && data.id===undefined;
  if(data.id===undefined)return data.kind===undefined || data.kind==='scene';
  return data.kind==='scene' && Number.isSafeInteger(data.id) && data.id>0 && data.id<=0xffffffff;
}
const originalPreflightStatus = new Map(Object.entries({originals_integrity:503, library_unavailable:503,
  cube_identity:409, original_id_conflict:409, authority_changed:409, slot_pending:409, unverified_slot:409, slot_busy:409,
  stale_plan:409, version_exhausted:409, invalid_ledger:503, invalid_pool:503, invalid_bindings:503}));
function matchingAnimationReceipt(selection, data, standalone) {
  if(data?.ok!==true || data.factoryOutcome!==undefined || data.error!==undefined || data.code!==undefined)return false;
  if(selection.originalSlug!==undefined)return data.originalSlug===selection.originalSlug && originalIdentity(data,standalone);
  return Number.isSafeInteger(selection.id) && data.id===selection.id && data.originalSlug===undefined &&
    (data.kind===undefined || ['factory-frames','factory-binary'].includes(data.kind));
}
export function selectedCached(selection, data, standalone) {
  return data?.outcome==='selected-cached' && matchingAnimationReceipt(selection,data,standalone) &&
    data.uploadPackets===0 && (data.uploadBytes===undefined || data.uploadBytes===0);
}
// A first cache hit is not authority for ordinary resume. A separate interactive
// brightness request requires both its operation key and a fresh mode check.
export function cachedAnimationReceipt(selection, data, standalone) {
  return selectedCached(selection,data,standalone) && data.cacheUnverified===undefined;
}
function galleryResult(response, data, selection, name, who, originalBytes, standaloneOriginal) {
  const original=selection.originalSlug!==undefined, library=original?'New':'Factory';
  const key=original?'originalSlug':'id';
  const positive = n => Number.isSafeInteger(n) && n>0;
  if(response.ok && original && data?.cacheUnverified===true && selectedCached(selection,data,standaloneOriginal)) {
    return {state:'receipt', message:`New: cached selection acknowledged · ${name}`,
      detail:`${who}: the Tittle accepted the cached selection. No upload was needed. Stored contents were not verified.`, receipt:data};
  }
  const cached = response.ok && cachedAnimationReceipt(selection,data,standaloneOriginal);
  const uploaded = response.ok && data?.cacheUnverified===undefined && data?.outcome==='uploaded' && matchingAnimationReceipt(selection,data,standaloneOriginal) &&
    ((!original && data.uploadPackets===undefined && data.uploadBytes===undefined) ||
      (positive(data.uploadBytes) && data.uploadPackets===Math.ceil(data.uploadBytes/512) && (!original || data.uploadBytes===originalBytes)));
  if (cached || uploaded) {
    const what = cached ? 'command acknowledged' : 'upload acknowledged';
    return {state:'receipt', message:`${library}: ${what} · ${name}`, detail:`${who}: ${what}.`, receipt:data};
  }
  // These hosted route codes precede selection. Timeouts and malformed
  // device replies can occur on either side of the write: never infer a phase from prose.
  const refused = !response.ok && data?.ok===false && data.outcome===undefined &&
    (data[key]===undefined || data[key]===selection[key]) && data.uploadPackets===undefined && data.uploadBytes===undefined;
  const hostedNew = refused && original && !standaloneOriginal && data.factoryOutcome===undefined;
  if(hostedNew && response.status===503 && data.code==='receipt_failed') {
    return {state:'error', message:`New: receipt not saved · ${name}.`,
      detail:`${who}: the device replied, but the server could not save its receipt. Check the display before taking further action. No automatic retry.`};
  }
  const preflight = refused && data.factoryOutcome===undefined && (preflightStatus.get(data.code)===response.status ||
    (hostedNew && originalPreflightStatus.get(data.code)===response.status));
  const phase = !refused ? null : preflight ? 'not-sent' : data.factoryOutcome;
  const summary = phase==='not-sent' ? 'not sent' : phase==='sent-unverified' ? 'sent; reply unverified' :
    hostedNew && response.status===409 && data.code==='unverified_cache' ? 'cache unverified' : 'send status unknown';
  const reason = typeof data?.error==='string' && data.error ? data.error : `No matching ${library} receipt.`;
  const caution = phase==='not-sent' ? `No ${library} command was written.` : 'The device may have changed; check its display.';
  return {state:'error', message:`${library}: ${summary} · ${name}. ${reason}`, detail:`${who}: ${summary}. ${reason} ${caution} No automatic retry.`};
}

// The caller owns this host and disposes the control on route or selection changes.
export function mountDevicePlay(root, {getTarget = () => null, getPreferred = () => null, selection, name, originalBytes, onPlayed, beginAnimation, headerStatus, inline = false} = {}) {
  const el = (tag, cls, text) => {
    const node = root.ownerDocument.createElement(tag);
    node.className = `studio-play-${cls}`;
    node.textContent = text;
    return node;
  };
  const status = el(inline ? 'div' : 'p', 'status', ''); status.setAttribute('role', 'status');
  let target, device, play;
  if (inline) root.replaceChildren();
  else {
    target = el('p', 'target', '');
    device = el('a', 'device', 'Open Settings'); device.href = '#settings';
    play = el('button', 'button', 'Play on device'); play.type = 'button';
    if (name) play.setAttribute('aria-label', `Play on device: ${name}`);
    root.replaceChildren(target, device, play, status);
  }
  function report(text, state='error') {
    if (!inline) status.textContent = text;
    else if (text) headerStatus(state, text);
    else headerStatus();
  }
  const doc = root.ownerDocument;
  let sending = false, disposed = false, shown, ownedNotice, originalAbort, targetVersion=0;
  const pending = pendingByDocument.get(doc) || new Set();
  pendingByDocument.set(doc, pending);
  // mountDevice.getTarget() returns a probe snapshot, not the saved-device record.
  function readTarget() {
    const current = getTarget();
    if (!current?.ip || current.ip !== current.ipAddress || current.port !== 9999) return null;
    return {ip:current.ip, name:current.name || 'Tittle', macAddress:current.macAddress,modeSelection:current.modeSelection};
  }
  function display(current) {
    shown = current;
    if (inline) return;
    const choice=current || getPreferred();
    target.textContent = choice ? `Device: ${choice.name} · ${choice.ip}${current?'':' · not connected'}` : 'No device selected. Open Device to probe and select one.';
    device.hidden = Boolean(current);
    play.disabled = !current || sending;
  }
  display(readTarget());
  const offer=el('div','replacement','');
  async function send(replacement, expected = shown) {
    if (disposed || sending || play?.disabled) return;
    activeOfferByDocument.get(doc)?.replaceChildren();
    activeOfferByDocument.set(doc,offer);
    const current = readTarget();
    if (!sameTarget(current, expected)) {
      display(current);
      report('Device changed. Nothing sent. Check the device before playing.');
      return;
    }
    if (!selection) { report('Original file metadata unavailable. Nothing sent.'); return; }
    if (!current) { if (inline) report(`“${name}”: preview only. No verified device. Nothing sent.`); return; }
    const {ip} = current, version=targetVersion;
    if (pending.has(ip)) {
      report(`Nothing sent: another request to ${ip} was pending. Try again shortly.`);
      return;
    }
    const finish=beginAnimation?.(current);
    if(beginAnimation && !finish){report('Another command is pending. Nothing sent.');return;}
    const level=doc.getElementById?.('header-brightness');
    const galleryLevel=inline && level && (Number.isSafeInteger(selection.id) || selection.originalSlug) ? {brightness:Number(level.value)} : {};
    let receipt;
    pending.add(ip);
    const standaloneOriginal = inline && selection.originalSlug && doc.documentElement.dataset.androidStandalone==='true';
    const galleryReceipt = inline && (Number.isSafeInteger(selection.id) || selection.originalSlug!==undefined);
    const who = `“${name}” · ${current.name} (${ip})`;
    let message, choices, state='error', detail;
    sending = true; if (play) play.disabled = true;
    if (inline) ownedNotice=headerStatus('checking', `Sending “${name}”…`, `Waiting for ${who}.`);
    else report(`Sending to ${ip} · waiting for device acknowledgement…`);
    try {
      const net = doc.defaultView?.fetch ? doc.defaultView : globalThis;
      const body=selection.sceneId!==undefined ? {ip,sceneId:selection.sceneId,revision:selection.revision}
        : selection.originalSlug!==undefined ? {ip,originalSlug:selection.originalSlug}
        : selection.source!==undefined ? {ip,source:selection.source} : {ip,id:selection.id};
      Object.assign(body,galleryLevel);
      if (replacement!==undefined) body.replacement=replacement;
      if (standaloneOriginal) originalAbort=new AbortController();
      const response = await net.fetch('api/studio/device/play', {method:'POST', mode:'same-origin', redirect:'error', cache:'no-store', signal:originalAbort?.signal,
        headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
      const data = await response.json();
      if (galleryReceipt) {
        ({state,message,detail,receipt}=galleryResult(response,data,selection,name,who,originalBytes,standaloneOriginal));
      } else if (selection.sceneId!==undefined && response.status===409 && data?.code==='replacement_required') {
        choices=data.choices ?? []; message='Not installed. No device command was sent.';
      } else if (response.status===409 && ['cube_identity','unverified_cache'].includes(data?.code) && typeof data.error==='string' && data.error.trim()) {
        // The server knows whether it stopped before selection or received a cache hit.
        message = `${ip}: ${data.error}`;
      } else {
        if (!response.ok || data?.ok !== true) throw Error(data?.error || `Unexpected response (HTTP ${response.status}).`);
        if(selection.originalSlug && (data.originalSlug!==selection.originalSlug || !['selected-cached','uploaded'].includes(data.outcome)))throw Error('No matching Original receipt.');
        if(!disposed && version===targetVersion && sameTarget(current,readTarget())) {receipt=data;onPlayed?.(current);}
        message = inline ? '' : `Device ${ip} acknowledged the request.`;
      }
    } catch (error) {
      message = galleryReceipt ? `${selection.originalSlug?'New':'Factory'}: send status unknown · ${name}. ${error.message}` : `No confirmed acknowledgement from ${ip}: ${error.message}`;
      if (galleryReceipt) detail=`${who}: send status unknown. ${error.message} No automatic retry.`;
    } finally {
      if (inline) {
        const currentAttempt = !disposed && version===targetVersion && sameTarget(current,readTarget());
        if (currentAttempt) ownedNotice=message ? ownedNotice?.(state,message,detail) : ownedNotice?.();
        else { ownedNotice?.(); ownedNotice=undefined; }
        if (!ownedNotice) receipt=undefined; // A newer action owns the header and resume state.
      }
      originalAbort=undefined; sending = false; pending.delete(ip);
      finish?.({...selection,...galleryLevel},receipt,galleryReceipt && receipt ? message : undefined);
    }
    if (disposed) return;
    const latest = readTarget();
    display(latest);
    if (inline) return;
    report(message && ((version===targetVersion && sameTarget(current, latest) ? '' : 'Device changed. ') + message));
    if (choices && activeOfferByDocument.get(doc)===offer && version===targetVersion && sameTarget(current,latest)) {
      root.append(offer);
      replacementPrompt(offer,{choices,device:current,name,current:()=>!disposed && version===targetVersion && sameTarget(current,readTarget()),
        confirm:token=>send(token),cancel:()=>{report('Replacement canceled. Nothing sent.');}});
    }
  }
  const click=()=>send();
  play?.addEventListener('click', click);
  return {activate:expected => send(undefined, expected), leave() {
    // Abandon pending feedback, not the transport lock or a settled receipt.
    if (sending) { targetVersion++; ownedNotice?.(); ownedNotice=undefined; }
  }, refreshTarget() {
    const next=readTarget();
    if (!disposed && !sameTarget(next,shown)) {
      targetVersion++; originalAbort?.abort(); offer.replaceChildren(); display(next);
      if (inline) { ownedNotice?.(); ownedNotice=undefined; }
      else report('Device changed. Check the device before playing.');
    } else if (!disposed && !next) display(null);
  }, dispose() {
    if (disposed) return;
    disposed = true;
    if (activeOfferByDocument.get(doc)===offer) activeOfferByDocument.delete(doc);
    play?.removeEventListener?.('click', click);
    root.replaceChildren();
  }};
}
