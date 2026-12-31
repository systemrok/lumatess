
// The existing probe and light APIs use the fixed Tittle TCP port. Never silently
// redirect a request for a different port to this one.
const PORT = 9999;
const SAVED_KEY = 'tittleSavedDevices';
const CURRENT_KEY = 'lumatess.studio.current-device.v1';
const placeholder = ip => `Tittle @ ${ip}`;
const MAX_NAME = 20;
const verifiedProbe = d => d?.source === 'device-status' || d?.source === 'device-info';
const reportedModes = new Set(['Lamp','Lamp (off)','Clock','Music','Mood lighting','Animation','Paint']);
const macPattern = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
function stableMac(d) {
  const mac = d?.macAddress;
  return typeof mac === 'string' && macPattern.test(mac) && mac !== '00:00:00:00:00:00' && !(parseInt(mac,16) & 1) ? mac.toLowerCase() : '';
}
function differentIdentity(a,b) {
  const first = stableMac(a), second = stableMac(b);
  return first && second && first !== second;
}
function priorRecord(list, device) {
  const mac = stableMac(device);
  return (mac && list.find(d => stableMac(d) === mac)) ||
    list.find(d => d.ipAddress === device.ipAddress && (!mac || !stableMac(d)));
}
// UDP discovery returns parsed device-info (MAC + IP) without a source tag.
const verifiedDiscovery = d => d && (d.port == null || String(d.port) === String(PORT)) &&
  (verifiedProbe(d) || (d.source == null && (d.firmwareSource === 'device-status' || macPattern.test(d.macAddress))));
function firmwareLabel(d) {
  return d.firmwareVersionLabel || (d.firmwareVersion != null && d.firmwareVersion !== '' ? `v${d.firmwareVersion}` : 'unknown');
}
const ipv4 = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value) && value.split('.').every(octet => +octet <= 255);

// Snapshot before the first await. Neither credentials nor arbitrary reply fields
// may cross into inventory, command bodies or the selected device.
export function completionDevice(value) {
  const fields = ['name','ipAddress','macAddress','firmwareVersionLabel','port','source'];
  try {
    if (!value || Object.getPrototypeOf(value) !== Object.prototype || Reflect.ownKeys(value).length !== fields.length) return null;
    const d = {};
    for (const key of fields) {
      const entry = Object.getOwnPropertyDescriptor(value,key);
      if (!entry?.enumerable || !Object.hasOwn(entry,'value')) return null;
      d[key] = entry.value;
    }
    d.macAddress = stableMac(d);
    if (!d.macAddress || d.macAddress === '02:00:00:00:00:00' || d.source !== 'device-info' || d.port !== PORT ||
        !ipv4(d.ipAddress) || d.ipAddress === '192.168.1.1' || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(d.ipAddress) ||
        !['2.5','2.10'].includes(d.firmwareVersionLabel) || typeof d.name !== 'string' || !d.name.trim() ||
        /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(d.name) || new TextEncoder().encode(d.name).length > MAX_NAME) return null;
    return Object.freeze(d);
  } catch { return null; }
}

const completionBudget = 20_000;
export function completionPermit(epoch, command, note) {
  const controller = new AbortController();
  const revoke = reason => {
    if (controller.signal.aborted) return;
    controller.abort();
    try { if (reason) note?.(reason); } catch { /* Never rely on the log for revocation. */ }
  };
  let start;
  function live(current, visible, now) {
    if (current !== epoch) revoke('handoff-selection');
    else if (visible !== true) revoke('handoff-view');
    else if (!Number.isFinite(now) || !(now >= start && now < start + completionBudget)) revoke('handoff-expired');
    return !controller.signal.aborted;
  }
  return {signal:controller.signal, revoke, live, note, claim(current,visible,now,currentCommand) {
    // The selection can remain unchanged across an intervening manual command.
    if (start !== undefined) revoke('handoff-used');
    else if (currentCommand !== command) revoke('handoff-command');
    start = now;
    return live(current,visible,now);
  }};
}

// Selection, commands and gallery receipts share this live region. Successes
// expire; replacing a message cancels its timer and its Details.
export function mountHeaderStatus(doc) {
  const get = id => doc.getElementById(id);
  const lane = get('header-status'), message = get('power-status'), details = get('status-details');
  const dialog = get('status-dialog'), reason = get('status-reason');
  const win = doc.defaultView;
  let timer, revision=0;
  details.onclick = () => dialog.showModal();
  get('status-close').onclick = () => dialog.close();
  function render(state = 'idle', text = '', explanation = '', onlyIfIdle = false) {
    if (onlyIfIdle && lane.dataset.state !== 'idle') return;
    const current=++revision;
    win.clearTimeout(timer);
    if (dialog.open) {
      dialog.close();
      get('active-device').focus();
    }
    lane.dataset.state = state;
    message.textContent = text;
    reason.textContent = explanation || (state === 'error' ? text : '');
    details.hidden = !reason.textContent;
    if (state === 'ok' || state === 'receipt') timer = win.setTimeout(() => {
      if (revision !== current) return;
      if (state === 'receipt' && dialog.open) {
        // Expire the banner, not the explanation someone is actively reading.
        lane.dataset.state = 'idle'; message.textContent = ''; details.hidden = true;
      } else render();
    }, 5000);
    // An asynchronous operation may finish (or clear) only its own notice.
    return (...next) => revision === current ? render(...next) : undefined;
  }
  return render;
}

export function mountDevice(root, onSelectionChanged = () => {}, menu, headerStatus = () => {}, hostedLogs, localLogs, handoff = false) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  
  
  const el = (tag, cls = '', text = '') => {
    const node = doc.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
  };
  const sharedInventory = doc.documentElement.dataset.helpEdition === 'web';
  const grid = el('div', 'tool-grid');
  root.replaceChildren(grid);
  function card(title, hint) {
    const node = el('article', 'tool-card');
    node.append(el('h2', '', title));
    if (hint) node.append(el('p', 'hint', hint));
    grid.append(node);
    return node;
  }
  function field(card, tag, name) {
    const label = el('label', 'field');
    const input = el(tag);
    input.setAttribute('aria-label', name);
    label.append(el('span', 'tag', name), input);
    card.append(label);
    return input;
  }
  function button(row, label, handler, cls = '') {
    const node = el('button', cls, label);
    node.type = 'button';
    node.addEventListener('click', handler);
    row.append(node);
    return node;
  }
  function row(card) { const r = el('div', 'action-row'); card.append(r); return r; }
  function status(card) {
    const node = el('p', 'hint');
    node.setAttribute('role', 'status');
    card.append(node);
    return node;
  }
  // Android adapters need not implement fetch cancellation. Bound the complete read
  // (including JSON) and never pass a late reply into inventory or target state.
  async function startupRead(route, body) {
    if (doc.documentElement.dataset.helpEdition !== 'android' && route!=='api/interfaces') return api(route, body);
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([api(route, body, 'POST', {signal:controller.signal}), new Promise((_, reject) => {
        timer = win.setTimeout(() => { reject(Error('Device check timed out.')); controller.abort(); }, 5000);
      })]);
    } finally { win.clearTimeout(timer); }
  }
  async function api(route, body, method = 'POST', {signal,headers,bindResponse} = {}) {
    
    try {
      const options = {cache:'no-store', redirect:'error', mode:'same-origin', signal};
      const res = await win.fetch(route, body === undefined ? options : {...options,
        method, headers: {'Content-Type':'application/json', ...headers}, body: JSON.stringify(body),
      });
      bindResponse?.(res);
      const data = await res.json();
      if (!res.ok || data.ok === false) {
        const error = Error(data.error || `Request failed (${res.status}).`);
        error.status = res.status;
        throw error;
      }
      
      
      return data;
    } catch(error) {
      
      throw error;
    }
  }

  const connect = card('Connect');
  const address = field(connect, 'input', 'IP ADDRESS');
  address.placeholder = '192.0.2.10:9999';
  address.autocomplete = 'off';
  address.id = 'connect-address';
  const actions = row(connect);
  const probeButton = button(actions, 'Probe and select', () => probe(address.value), 'primary');
  const connection = status(connect);
  let preferred = null, target = null, displayIp = null, pendingIp = null, generation = 0;
  let completion;
  function cancelSetup(reason = 'handoff-selection') {
    completion?.revoke(reason);
    completion = null;
  }
  let saved = [], loading = false, initialized, savedReady;
  let offline = false, clearOfflineNotice;
  // Presentation only: an empty local fallback is not proof that there are no devices.
  let serverListEmpty=false;
  function syncSetupTint(empty=serverListEmpty) {
    serverListEmpty=empty;
    const panel=root.parentElement;
    if (sharedInventory || panel?.id!=='device') return;
    let show=false;
    if (empty && !loading && !offline && !saved.length) {
      try {
        const cached=JSON.parse(win.localStorage.getItem(SAVED_KEY) ?? '[]');
        show=Array.isArray(cached) && cached.length===0;
      } catch { /* Unknown browser inventory: keep the standard button. */ }
    }
    panel.toggleAttribute('data-no-saved-devices',show);
  }
  const ensureSaved = () => savedReady ??= loadSaved();
  const serverIps = new Set(), writes = new Map();
  // Apply whole server snapshots in write order, including moves across IPs.
  let lastWrite = Promise.resolve();
  function queueWrite(ip, fn) {
    const current = lastWrite.then(fn);
    lastWrite = current.catch(() => {});
    writes.set(ip,current); drawSaved();
    return current.finally(() => {
      if (writes.get(ip) === current) writes.delete(ip);
      drawSaved();
    });
  }
  function syncActions() {
    if (target) {
      connection.textContent = `Selected: ${target.name} · ${target.ip}:${PORT}`;
    }
    drawSaved(); onSelectionChanged();
  }
  function persistChoice(device) {
    preferred=device ? {ip:device.ip,name:device.name,macAddress:device.macAddress || ''} : null;
    try {
      if(preferred) win.localStorage.setItem(CURRENT_KEY,JSON.stringify(preferred));
      else win.localStorage.removeItem(CURRENT_KEY);
      return true;
    } catch {return false;}
  }
  async function restoreChoice(startup = false) {
    let choice;
    try { choice=JSON.parse(win.localStorage.getItem(CURRENT_KEY)); } catch {choice=null;}
    preferred=ipv4(choice?.ip) ? {ip:choice.ip, name:typeof choice.name==='string' && choice.name || 'Tittle',
      macAddress:stableMac(choice)} : null;
    if (preferred && choice.customName) persistChoice({...preferred, name:placeholder(preferred.ip)});
    invalidate('No device selected.');
    const token = generation;
    await ensureSaved();
    if (generation !== token || (startup && handoff)) return; // A native handoff never probes an unrelated preference.
    const record = saved.find(d => d.ipAddress === preferred?.ip) || (startup && saved.length === 1 && saved[0]);
    address.value = record?.ipAddress || '';
    if (!record) { drawMenu(); return; }
    displayIp = record.ipAddress; // Display choice, not command authority.
    drawMenu();
    if (offline) return;
    connection.textContent = `Checking ${record.name || displayIp}…`;
    void probe(displayIp, record, true);
  }
  function invalidate(message, savedChoice = null, keepHeader = false) {
    cancelSetup();
    generation++;
    displayIp = savedChoice;
    pendingIp = null;
    if (!keepHeader) headerStatus();
    target = null;
    syncActions();
    connection.textContent = message;
  }
  function invalidateIdleSelection(device) {
    if (!target || target.ip!==device.ip || target.modeSelection!==device.modeSelection) return;
    const message='Tittle not verified. In Settings, probe and select it again.';
    invalidate(message, target.ip, true); // Keep saved rows and the preferred address.
    headerStatus('error', message);
  }
  address.addEventListener('input', () => { cancelSetup(); generation++; if (pendingIp) headerStatus(); displayIp=pendingIp=null; syncActions(); if (!preferred) connection.textContent='Probe to select this device.'; });
  async function readProbe(ip, restoring, token) {
    const capture = !restoring && localLogs?.beginProbe();
    const body = {ip, timeoutMs:3000};
    const result = restoring ? await startupRead('api/probe',body) : await api('api/probe',
      {...body,includeCurrentMode:true}, 'POST', {bindResponse:capture?.bindResponse,headers:capture ? {'X-Lumatess-Probe-Reply':'1'} : undefined});
    const {ok, device} = result;
    if (ok !== undefined && ok !== true) throw Error('Invalid probe status.');
    if (device?.ipAddress !== ip) throw Error('Probe returned a different or missing device address.');
    if (device.port != null && String(device.port) !== String(PORT)) throw Error('Probe returned a different device port.');
    if (!verifiedProbe(device)) throw Error('No Tittle status or identity reply.');
    if (capture && generation===token) capture(result.probeReplyHex,Object.hasOwn(result,'receivedReplies'));

    // Neither the response envelope nor arbitrary nested device fields belong
    // in the active selection, its gallery copies or a deferred inventory write.
    const selected = {ipAddress:ip, source:device.source};
    for (const key of ['name','macAddress','firmwareVersion','firmwareVersionLabel','firmwareVersionHigh',
      'firmwareVersionLow','modeSelection','currentMode','currentModeResult']) {
      if (typeof device[key]==='string' || Number.isFinite(device[key])) selected[key]=device[key];
    }
    // Keep diagnostic fields out of the selection and its playback copies.
    return {device:selected,
      displayMac:device.source === 'device-status' ? stableMac({macAddress:device.storageMacAddress}) : ''};
  }
  async function probe(value, hint = {}, restoring = false) {
    if (offline || (sharedInventory && loading)) return;
    // Only the latest selection intent may replace the active device.
    if (!restoring) {
      if (hint.ipAddress) address.value = hint.ipAddress;
      invalidate('Probing…', hint.ipAddress);
    }
    const label = hint.name || value.trim() || 'device';
    let ip;
    const token = generation, probeOrder = ++observationClock;
    try {
      const parts = value.trim().split(':');
      ip = parts[0];
      if (!ipv4(ip)) throw Error('Enter a valid IPv4 address.');
      if (parts.length > 1 && (parts.length !== 2 || parts[1] !== String(PORT))) throw Error(`This device API supports TCP port ${PORT} only.`);
      pendingIp = ip;
      headerStatus('checking', `Checking ${label}…`);
      const initialRow = rows.get(ip);
      const {device, displayMac} = await readProbe(ip, restoring, token);
      

      await ensureSaved();
      if (offline) return;
      // A probe in flight must not undo an explicit removal.
      if (initialRow && (initialRow.removing || rows.get(ip) !== initialRow)) throw Error('Saved device changed during the probe. Select it again.');
      if (generation === token) {
        const savedPin = stableMac(rows.get(ip)?.device);
        // A display-only pin cannot authorize a command but can veto a conflict.
        const pinConflict = displayMac && ((stableMac(device) && displayMac !== stableMac(device)) ||
          (!stableMac(device) && savedPin && savedPin !== displayMac));
        if (pinConflict || (restoring && (differentIdentity(hint,device) ||
            (preferred?.ip === ip && differentIdentity(preferred,device))))) {
          invalidate('Tittle changed at this address. Probe and select it again.');
          headerStatus('error','Tittle changed at this address. Probe and select it again.');
          return;
        }
        pendingIp = null;
        // Inventory may supply a display label, never a live MAC or mode-selection token.
        const record = priorRecord(saved, device) || hint;
        target = {...device, name:device.name || record.name || 'Tittle', ip, port: PORT};
        // Durable Power recipes may use only identity returned by this probe (including
        // its resolved neighbor), never the MAC retained in a saved row at this IP.
        target.verifiedMac = stableMac(device);
        acceptObservation(ip, probeOrder);
        target.modeSnapshot = restoring ? null : (reportedModes.has(device.currentMode) ? device.currentMode :
          device.currentModeResult==='not-reported' ? 'Not reported' : 'Unavailable');
        address.value = ip;
        const remembered=restoring || persistChoice(target);
        syncActions();
        const snapshot = target.modeSnapshot;
        const modeNote = !snapshot ? '' : snapshot === 'Unavailable' ? ' · mode check unavailable' :
          snapshot === 'Not reported' ? ' · mode not reported' : ` · reported mode: ${snapshot}`;
        headerStatus('ok', `${target.name} connected${modeNote}.`);
        if(!remembered) connection.textContent+=' · browser storage unavailable; selection is for this session.';
      }
      if (restoring) return; // Startup verifies a saved row; never persist or act on its behalf.
      const savedResult = await queueWrite(ip, () => remember(device));
      if (generation === token && savedResult.warning) headerStatus('error', savedResult.message);
    } catch (err) {
      if (generation === token) {
        pendingIp = null; target = null;
        if (ip) acceptObservation(ip, probeOrder);
        syncActions();
        headerStatus('error', `Could not connect to ${label}.`,
          `${label}${ip && ip !== label ? ` (${ip})` : ''}: ${err.message} Check the address, device power and network, then ${displayIp ? 'choose Use device in Settings' : 'select it again'}.`);
        connection.textContent = !restoring && displayIp ? '' :
          `${restoring ? `${label} · ${ip} · not connected.` : 'No device selected.'} ${err.message}`;
      }
    }
  }

  function mergeDevices(...lists) {
    const byIp = new Map(), macs = new Set();
    for (const d of lists.flat()) {
      if (!ipv4(d?.ipAddress)) continue;
      const first = byIp.get(d.ipAddress);
      const mac = stableMac(d);
      if (!first) {
        if (mac && macs.has(mac)) continue;
        byIp.set(d.ipAddress, d);
        if (mac) macs.add(mac);
      } else {
        if (mac && stableMac(first) && mac !== stableMac(first)) continue;
        const merged = {...d,...first};
        if (!first.macAddress && d.macAddress) merged.macAddress = d.macAddress;
        if ((first.firmwareVersion == null || first.firmwareVersion === '') && d.firmwareVersion != null) merged.firmwareVersion = d.firmwareVersion;
        if (firmwareLabel(first) === 'unknown' && firmwareLabel(d) !== 'unknown') merged.firmwareVersionLabel = firmwareLabel(d);
        byIp.set(d.ipAddress, merged);
        if (stableMac(merged)) macs.add(stableMac(merged));
      }
    }
    return [...byIp.values()];
  }
  // Native editions may have browser-only rows between server-owned rows. Merge
  // membership and metadata first; keep surviving identities in their old slots.
  function mergeNative(...lists) {
    const merged = mergeDevices(...lists);
    const byMac = new Map(merged.filter(d => stableMac(d)).map(d => [stableMac(d), d]));
    const byIp = new Map(merged.map(d => [d.ipAddress, d]));
    const remaining = new Set(merged);
    const take = d => remaining.delete(d) ? d : null;
    // Match known MACs first so an old address cannot claim a moved device.
    const slots = saved.map(d => take(byMac.get(stableMac(d))));
    saved.forEach((old, i) => {
      const atIp = byIp.get(old.ipAddress);
      if (!slots[i] && atIp && !differentIdentity(old, atIp)) slots[i] = take(atIp);
    });
    return [...slots.filter(Boolean), ...remaining];
  }
  const discovery = card('Discover');
  const network = field(discovery, 'select', 'Network interface');
  const names = hostedLogs && new WeakMap();
  let interfacesLoaded = false;
  function recordChoice(outcome, option) {
    hostedLogs?.picker(outcome, option && names.get(option), option?.value);
  }
  function recordDisplayed() {
    if (!hostedLogs || root.closest('[hidden]')) return;
    for (const option of network.options) recordChoice('Displayed interface',option);
    if (network.options.length) recordChoice(network.selectedIndex<0?'No interface selected':'Preselected',network.selectedOptions[0]);
    else recordChoice('No interfaces displayed');
  }
  if (hostedLogs) network.addEventListener('change',()=>recordChoice(network.selectedIndex<0?'Selection cleared':'User selected',network.selectedOptions[0]));
  function addNetwork(name, value, interfaceName) {
    const option = el('option', '', name);
    option.value = value;
    network.append(option);
    names?.set(option,interfaceName);
  }
  let scanning = false, pickerLog, pickerReported=false;
  function logInterface(event) {
    
    if(Number.isSafeInteger(pickerLog))void api('api/setup/picker-log',{picker:pickerLog,event,index:network.selectedIndex}).catch(()=>{});
  }
  function reportChoices() {
    if(!pickerReported && !network.closest('[hidden]') && Number.isSafeInteger(pickerLog)){
      pickerReported=true;logInterface('displayed');
    }
  }
  network.addEventListener('change',()=>logInterface('selected'));
  network.disabled = true;
  const discover = button(row(discovery), 'Discover', scan);
  discover.disabled = true;

  // Share an in-flight startup read with an initial Settings visit, not a
  // forever-cached response. Later Settings opens its picker on a fresh read.
  let pendingInterfaces;
  function readInterfaces() {
    if (pendingInterfaces) return pendingInterfaces;
    let waiting;
    if (doc.documentElement.dataset.helpEdition === 'windows') {
      waiting = el('option', '', 'Finding network adapters…');
      waiting.value = '';
      network.setAttribute('aria-busy', 'true');
      network.append(waiting);
    }
    return pendingInterfaces = (localLogs ? startupRead('api/interfaces') : api('api/interfaces'))
      .finally(() => {
        pendingInterfaces = undefined;
        if (waiting) {
          waiting.remove();
          network.removeAttribute('aria-busy');
        }
      });
  }
  async function loadInterfaces() {
    try {
      const data = await readInterfaces();
      const {interfaces}=data;pickerLog=localLogs ? undefined : data.pickerLog;
      for (const nic of interfaces) if (ipv4(nic?.address)) addNetwork(`${nic.kind} · ${nic.interface} · ${nic.address}`, nic.address, nic.interface);
      if (!network.value) headerStatus('error', 'No Ethernet or Wi-Fi adapter with a private IPv4 address. You can still probe a device by address.', '', true);
    } catch (err) { headerStatus('error', `Could not list LAN adapters. ${err.message}`, '', true); }
    finally { network.disabled = !network.value; drawSaved(); interfacesLoaded=true; recordDisplayed(); }
  }
  async function scan() {
    if (discover.disabled || loading || [...rows.values()].some(r=>r.removing)) return;
    cancelSetup();
    scanning = true; discover.disabled = true; network.disabled = true; drawSaved();
    logInterface('confirmed');
    recordChoice('Selected for discovery',network.selectedOptions[0]);
    const scanGeneration = generation, scanOrder = ++observationClock;
    const finishScan = pendingIp ? null : headerStatus('checking', 'Scanning…');
    try {
      const {devices} = await api('api/scan', {localIp:network.value, timeoutMs:15000});
      if (!Array.isArray(devices)) throw Error('Missing discovery results.');
      const choices = mergeDevices(devices.filter(verifiedDiscovery));
      
      const warnings = [];
      for (const d of choices) {
        if (!acceptObservation(d.ipAddress, scanOrder)) continue;
        // A saved MAC can revoke a status-only selection after a move, never
        // supply fresh verification or authorize commands at the new address.
        const mac = stableMac(d), activeMac = stableMac(target) || stableMac(rows.get(target?.ip)?.device);
        if (target && mac && activeMac && (d.ipAddress === target.ip) !== (mac === activeMac)) {
          // DHCP moved this cube or reassigned its IP. Do not retarget controls.
          invalidate(`Selected: ${target.name} · ${target.ip} · not connected. Probe again to select the new address.`, null, scanGeneration === generation);
        }
        if (target?.ip === d.ipAddress && d.name && !differentIdentity(d,target)) {
          target.name = d.name;
          syncActions();
        }
        const result = await queueWrite(d.ipAddress, () => remember(d));
        if (result.warning) warnings.push(result.message);
      }
      const count = choices.length;
      const choose = count && !warnings.length && !target && !displayIp && !pendingIp;
      finishScan?.(warnings.length || !count ? 'error' : 'ok', count ?
        [`Found ${count} device${count === 1 ? '' : 's'}.`, ...(choose ? ['Choose a device.'] : []), ...warnings].join(' ') :
        'No replies. Try another interface or probe an address directly.');
    } catch (err) { finishScan?.('error', `Discovery failed. ${err.message}`); }
    finally { scanning = false; network.disabled = false; discover.disabled = false; drawSaved(); }
  }
  const stored = card('Saved devices');
  stored.className = 'tool-card saved-devices';
  const savedList = el('div', 'saved-device-list');
  stored.append(savedList);
  const saveStatus = status(stored);
  const rows = new Map();
  // A late discovery must not overwrite a newer probe at the same address.
  let observationClock = 0;
  const observationOrder = new Map();
  function acceptObservation(ip, order) {
    if ((observationOrder.get(ip) || 0) > order) return false;
    observationOrder.set(ip, order);
    return true;
  }
  function displayFirmware(device) {
    if (target?.ip === device.ipAddress && stableMac(device) && stableMac(target) === stableMac(device) &&
        target.source === 'device-status' && target.firmwareVersionLabel) return target.firmwareVersionLabel;
    return firmwareLabel(device);
  }
  // A startup probe may supply a fresher name without writing the inventory.
  function displayedName(d) {
    return target?.ip === d.ipAddress && !differentIdentity(target,d) ? target.name : d.name || 'Tittle';
  }
  function drawMenu() {
    if (!menu) return;
    const label = (name, ip) => `${offline ? 'Cached: ' : ''}${name || 'Tittle'} · ${ip}`;
    const options = saved.map(d => [d.ipAddress, label(displayedName(d), d.ipAddress)]);
    if (target && !saved.some(d => d.ipAddress === target.ip)) options.push([target.ip, label(target.name, target.ip)]);
    const selected = target?.ip || (saved.some(d => d.ipAddress === displayIp) ? displayIp : '');
    if (!options.length) options.push(['', offline ? 'Inventory offline' : 'Not connected']);
    else if (!selected) options.unshift(['', offline ? 'Cached devices (offline)' : 'Choose a device…']);
    options.push(['manage', 'Manage devices…']);
    // Don't disturb an open native picker during unrelated Settings updates.
    if (options.length !== menu.length || options.some(([v,t],i) => menu[i].value !== v || menu[i].text !== t)) {
      menu.replaceChildren(...options.map(([value,text]) => {
        const option = el('option', '', text); option.value = value; option.disabled = !value || (offline && value !== 'manage');
        return option;
      }));
    }
    menu.value = selected;
  }
  menu?.addEventListener('change', () => {
    const ip = menu.value;
    if (ip === 'manage') { drawMenu(); win.location.hash = 'settings'; return; }
    const record = rows.get(ip);
    if (record && !record.removing) void probe(ip, record.device);
    else drawMenu();
  });
  function drawSaved() {
    // Wait for the initial inventory read; an empty cache may be provisional.
    
    probeButton.disabled = offline || (sharedInventory && loading);
    discover.disabled = offline || loading || scanning || !network.value;
    drawMenu();
    const ips = new Set(saved.map(d => d.ipAddress));
    for (const [ip, r] of rows) if (!ips.has(ip)) {
      r.node.remove(); rows.delete(ip);
    }
    for (const [index, d] of saved.entries()) {
      const ip = d.ipAddress;
      let r = rows.get(ip);
      // A replacement at this IP must not inherit a draft or a pending probe.
      if (r && differentIdentity(r.device,d)) {
        r.node.remove(); r = null;
      }
      if (!r) {
        const node = el('div','saved-device-row'), info = el('div','saved-device-info'), buttons = el('div','saved-device-actions');
        const input = el('input','saved-device-name'), meta = el('small','saved-device-meta');
        input.type = 'text'; input.autocomplete = 'off';
        const hint = el('small','saved-device-guidance'), notice = el('small','saved-device-notice');
        hint.id = `rename-${ip}`;
        input.setAttribute('aria-describedby', hint.id);
        hint.setAttribute('aria-live','polite');
        notice.setAttribute('aria-live','polite');
        const edit = el('div','saved-device-edit'); edit.append(input);
        const use = button(buttons,'Use device', () => probe(ip, r.device));
        const rename = button(edit,'✓', () => renameDevice(r), 'saved-device-confirm');
        const cancel = button(edit,'×', () => cancelEdit(r), 'saved-device-cancel');
        // A single-line input silently drops CR/LF before the input event.
        input.addEventListener('paste', event => {
          if (!/[\r\n]/.test(event.clipboardData?.getData('text/plain'))) return;
          event.preventDefault();
          r.lineBreak = true;
          syncRename(r);
        });
        input.addEventListener('input', () => {
          r.revision++;
          r.lineBreak = false;
          if (!r.pending) notice.textContent = '';
          syncRename(r);
        });
        input.addEventListener('keydown', event => {
          if (event.isComposing || !['Enter','Escape'].includes(event.key)) return;
          event.preventDefault();
          if (!event.repeat) return event.key === 'Enter' ? renameDevice(r) : cancelEdit(r);
        });
        info.append(edit, hint, meta, notice); node.append(info, buttons); savedList.append(node);
        const remove = button(node,'×', () => removeDevice(r), 'saved-device-remove');
        r = {node,input, meta, hint, notice, use, rename, cancel, remove, revision:0}; rows.set(ip,r);
      }
      const name = displayedName(d), identity = `${name} (${ip})`;
      if (savedList.children[index] !== r.node) savedList.insertBefore(r.node, savedList.children[index]);
      if ((!r.device || (!r.pending && r.input.value === r.name)) && r.input.value !== name) r.input.value = name;
      if (r.name !== name && !r.pending) r.notice.textContent = '';
      r.name = name;
      r.device = d;
      syncRename(r);
      const fw = String(displayFirmware(d));
      const mac = stableMac(d) || (target?.ip === ip && stableMac(target));
      r.meta.textContent = `${ip} · ${fw === 'unknown' ? 'Firmware unavailable' : `Firmware v.${fw.replace(/^v\.?/i, '')}`} · ${mac || 'MAC unavailable. Use Discover to check.'}`;
      r.input.setAttribute('aria-label', `Name for ${identity}`);
      r.rename.setAttribute('aria-label', `Rename physical Tittle ${identity}`);
      r.cancel.setAttribute('aria-label', `Cancel name edit for ${identity}`);
      r.remove.title = `Remove saved device ${identity}`;
      r.remove.setAttribute('aria-label',r.remove.title);
      r.input.disabled = offline;
      r.remove.disabled = Boolean(offline || loading || scanning || writes.has(ip));
      r.use.disabled = Boolean(offline || r.removing);
      const active = target?.ip === ip && !differentIdentity(d,target);
      r.use.textContent = active ? 'Active device' : 'Use device';
      r.use.setAttribute('aria-pressed', String(active));
      r.use.setAttribute('aria-label', `${r.use.textContent} ${identity}`);
    }
  }
  async function removeDevice(r) {
    if (r.remove.disabled || r.removing) return;
    const {ipAddress}=r.device, name=r.name;
    if (!win.confirm(`Remove ${name || 'Tittle'} (${ipAddress}) from saved devices${preferred?.ip===ipAddress?' and clear it as the current device':''}?`)) return;
    cancelSetup();
    r.removing=true;
    try { await queueWrite(ipAddress, async () => {
      if (offline || rows.get(ipAddress) !== r) return;
      const {tittles}=await api('api/saved-tittles',{ipAddress},'DELETE');
      if (!Array.isArray(tittles) || tittles.some(d=>d.ipAddress===ipAddress)) throw Error('The server did not confirm removal.');
      serverIps.delete(ipAddress);
      if (preferred?.ip === ipAddress) persistChoice(null);
      if (address.value.trim().split(':')[0] === ipAddress) address.value = '';
      if (pendingIp === ipAddress || target?.ip === ipAddress || displayIp === ipAddress) {
        invalidate('No device selected.');
        headerStatus('ok', 'Device removed.');
      }
      if (sharedInventory) {
        applySnapshot(tittles);
        ([...rows.values()][0]?.use || address).focus();
        return;
      }
      // Native editions also keep local records that aren't in this response.
      try {
        const cached=JSON.parse(win.localStorage.getItem(SAVED_KEY) || '[]');
        if (!Array.isArray(cached)) throw Error();
        if (cached.some(d=>d?.ipAddress===ipAddress)) win.localStorage.setItem(SAVED_KEY,JSON.stringify(cached.filter(d=>d?.ipAddress!==ipAddress)));
      } catch { throw Error('Removed on the server, but the browser copy could not be updated. Try again.'); }
      saved=saved.filter(d=>d.ipAddress!==ipAddress);rows.delete(ipAddress);r.node.remove();
      syncSetupTint(tittles.length===0);
      saveStatus.textContent=saved.length ? '' : 'No saved devices yet.';
      ([...rows.values()][0]?.use || address).focus();
    }); } catch(err) {
      if (sharedInventory) inventoryOffline(err);
      else headerStatus('error', `Could not complete removal: ${err.message}`);
    }
    finally {r.removing=false;syncActions();}
  }
  function renameBlock(r) {
    if (offline || loading || scanning || r.removing || rows.get(r.device.ipAddress) !== r) return 'Device list unavailable or changing.';
    if (!target || target.ip !== r.device.ipAddress) return 'Select this Tittle with Use device first.';
    const mac = stableMac(r.device);
    if (!mac || (target.macAddress ? stableMac(target) !== mac : target.source !== 'device-status')) return 'Use Discover, then select this Tittle to check its MAC address.';
    if (!['2.5', '2.10'].includes(target.firmwareVersionLabel)) return 'Renaming requires firmware 2.5 or 2.10.';
    return '';
  }
  function syncRename(r) {
    const value = r.input.value;
    const invalid = r.lineBreak || !value || value.length > MAX_NAME || value.trim() !== value || /[^\x20-\x7e]/.test(value);
    const blocked = renameBlock(r);
    r.rename.hidden = r.cancel.hidden = value === r.name && !r.lineBreak;
    r.cancel.disabled = Boolean(r.pending);
    r.rename.disabled = Boolean(r.rename.hidden || r.pending || writes.has(r.device.ipAddress) || blocked || invalid);
    r.input.setAttribute('aria-invalid', String(!r.rename.hidden && invalid));
    const help = r.lineBreak ? 'Paste rejected: no line breaks.' : invalid ?
      'Use 1–20 printable ASCII characters, without leading or trailing spaces.' : blocked || '✓ renames the physical Tittle.';
    r.hint.textContent = r.rename.hidden ? '' : `${value.length}/${MAX_NAME} · ${help}`;
  }
  function cancelEdit(r) {
    if (r.pending) return;
    r.lineBreak = false;
    r.input.value = r.name; r.notice.textContent = ''; syncRename(r); r.input.focus();
  }
  async function renameDevice(r) {
    syncRename(r);
    if (r.rename.disabled) return;
    const ip = r.device.ipAddress, expectedMac = stableMac(r.device), name = r.input.value;
    const token = generation, revision = r.revision, original = r.name;
    const firmware = target.firmwareVersionLabel;
    const current = () => generation === token && !renameBlock(r) &&
      target.firmwareVersionLabel === firmware && stableMac(r.device) === expectedMac;
    if (!win.confirm(`Rename the physical Tittle at ${ip} (${expectedMac}) from “${original}” to “${name}”?`)) return;
    cancelSetup();
    r.pending = true;
    try { await queueWrite(ip, async () => {
      if (!current() || revision !== r.revision || name !== r.input.value || original !== r.name) {
        r.notice.textContent = 'Rename not sent. The selection or edit changed.';
        return;
      }
      r.notice.textContent = 'Renaming physical Tittle…';
      const result = await api('api/rename', {ip, expectedMac, name});
      const d = result.device;
      if (!current() || result.ok !== true || result.verified !== true || d?.ipAddress !== ip ||
          stableMac(d) !== expectedMac || d.name !== name || d.firmwareVersionLabel !== firmware) throw Error('Rename not verified.');
      target.name = name;
      if (preferred?.ip === ip) persistChoice(target);
      const cache = await remember({ipAddress:ip, macAddress:expectedMac, name, firmwareVersionLabel:d.firmwareVersionLabel});
      syncActions();
      r.notice.textContent = `Rename verified: ${name}.${cache.warning ? ` ${cache.message}` : ''}`;
    }); } catch (err) {
      // Both transports can report a preflight refusal and an ambiguous write
      // with the same HTTP status. Never infer delivery from a network error.
      if (err.status && /(?:No rename sent|Rename not sent)\.$/.test(err.message)) r.notice.textContent = err.message;
      else if ([400,403,404,405,413,415].includes(err.status) ||
               (err.status === 409 && err.message === 'A rename is already in progress.')) {
        r.notice.textContent = `Rename not sent. ${err.message}`;
      }
      else r.notice.textContent = 'Rename unconfirmed. Use Discover to check the name.';
    } finally {
      r.pending = false;
      if (r.revision === revision) r.input.value = r.name;
      syncRename(r);
    }
  }
  function applySnapshot(tittles, refreshing = false) {
    if (!Array.isArray(tittles) || (sharedInventory && tittles.some(d => !ipv4(d?.ipAddress)))) throw Error('Invalid saved device list.');
    offline = false;
    clearOfflineNotice?.(); clearOfflineNotice = null;
    const previous = saved.find(d => d.ipAddress === target?.ip);
    const browserOnly = sharedInventory ? [] : saved.filter(d => !serverIps.has(d.ipAddress));
    serverIps.clear();
    for (const d of tittles) if (ipv4(d?.ipAddress)) serverIps.add(d.ipAddress);
    saved = sharedInventory ? tittles : mergeNative(tittles, browserOnly);
    
    if (sharedInventory) {
      const current = saved.find(d => d.ipAddress === target?.ip);
      if (target && (!current || differentIdentity(target,current) || (!stableMac(target) && differentIdentity(previous,current)))) {
        invalidate('Saved device changed. Select a device again.');
      }
      if (refreshing && !target && !pendingIp && !saved.some(d => d.ipAddress === displayIp)) {
        displayIp = null;
      }
      if (refreshing && target && current.name && current.name !== previous?.name) {
        target.name = current.name;
        syncActions();
      }
    }
    syncSetupTint(tittles.length===0);
    drawSaved();
    saveStatus.textContent = saved.length ? '' : 'No saved devices yet.';
    if (sharedInventory) {
      try { win.localStorage.setItem(SAVED_KEY, JSON.stringify(saved)); }
      catch { return false; } // The in-memory server snapshot still wins.
    }
    return true;
  }
  async function refreshSavedRows() {
    syncSetupTint(false);
    try { applySnapshot((await (loading ? startupRead : api)('api/saved-tittles')).tittles, !loading); }
    catch (err) {
      if (!sharedInventory) throw err;
      if (loading) loadCache();
      inventoryOffline(err);
    }
  }
  function inventoryOffline(err) {
    offline = true;
    if (pendingIp || target) invalidate('Inventory offline. Reconnect and select a device.', displayIp);
    saveStatus.textContent = `Cached inventory (read-only). Shared inventory unavailable: ${err.message}`;
    clearOfflineNotice = headerStatus('error', saveStatus.textContent);
    drawSaved();
  }
  function loadCache() {
    try {
      const data = JSON.parse(win.localStorage.getItem(SAVED_KEY) || '[]');
      if (!Array.isArray(data)) return;
      // Retire aliases before rendering even if the store and startup probe both fail.
      let changed = false;
      for (const row of data) {
        if (!row?.customName || !ipv4(row.ipAddress)) continue;
        row.name = placeholder(row.ipAddress);
        delete row.customName;
        changed = true;
      }
      saved = mergeDevices(data);
      
      if (changed) win.localStorage.setItem(SAVED_KEY, JSON.stringify(data));
    } catch { /* Server records are still available without browser storage. */ }
  }
  async function loadSaved() {
    loading = true;
    if (!sharedInventory) loadCache();
    syncActions();
    try {
      await refreshSavedRows();
    } catch (err) {
      headerStatus('error', `Showing browser records only. ${err.message}`);
    } finally { loading = false; syncSetupTint(); discover.disabled = !network.value; syncActions(); }
  }
  async function remember(device) {
    syncSetupTint(false);
    if (offline) return {warning:true, message:saveStatus.textContent};
    const {ipAddress, name, macAddress, firmwareVersion} = device;
    const prior = priorRecord(saved, device);
    const label = firmwareLabel(device);
    const entry = {ipAddress, name: name || prior?.name || placeholder(ipAddress),
      macAddress: macAddress || prior?.macAddress || '',
      firmwareVersion: firmwareVersion === '' || firmwareVersion == null ? prior?.firmwareVersion : firmwareVersion,
      firmwareVersionLabel: label === 'unknown' && prior ? firmwareLabel(prior) : label, savedAt: new Date().toISOString()};
    let serverError = '', nextSaved;
    try {
      // Only transmit observed identity. A cached MAC could now be at another IP.
      const {tittles} = await api('api/saved-tittles', {ipAddress, macAddress, firmwareVersion,
        firmwareVersionLabel:label, name});
      if (!Array.isArray(tittles) || !tittles.some(d => d?.ipAddress === ipAddress)) throw Error('The server did not return this device.');
      if (sharedInventory) {
        const cached = applySnapshot(tittles);
        return {warning:!cached, message:cached ? '' : `Saved ${ipAddress} on the server only.`};
      }
      const browserOnly = saved.filter(d => !serverIps.has(d.ipAddress));
      serverIps.clear();
      for (const d of tittles) if (ipv4(d?.ipAddress)) serverIps.add(d.ipAddress);
      nextSaved = mergeNative(tittles, browserOnly.filter(d => !serverIps.has(d.ipAddress)));
    } catch (err) {
      if (sharedInventory) {
        inventoryOffline(err);
        return {warning:true, message:saveStatus.textContent};
      }
      serverError = err.message;
      nextSaved = mergeNative([entry], saved);
    }
    try {
      const cached = nextSaved.slice(0, 512);
      // At capacity the durable browser copy still needs the row we just saved.
      if (cached.length < nextSaved.length) {
        const index = nextSaved.findIndex(d => d.ipAddress === ipAddress);
        if (index >= cached.length) cached[cached.length - 1] = nextSaved[index];
      }
      win.localStorage.setItem(SAVED_KEY, JSON.stringify(cached));
      saved = nextSaved; 
      return {warning:Boolean(serverError), message: serverError ? `Saved ${ipAddress} in this browser only. ${serverError}` : ''};
    } catch {
      if (!serverError) saved = nextSaved;
      return {warning:true, message:serverError ? `Could not save ${ipAddress}: ${serverError} Browser storage also unavailable.` : `Saved ${ipAddress} on the server only.`};
    } finally {
      if (saved.length && saveStatus.textContent === 'No saved devices yet.') saveStatus.textContent = '';
      drawSaved();
    }
  }
  function queueRefresh() {
    // Order the authoritative snapshot with local edits. Don't restore or re-probe a selection.
    lastWrite = lastWrite.then(async () => { await ensureSaved(); await refreshSavedRows(); })
      .catch(() => { saveStatus.textContent = 'Could not refresh saved devices.'; });
    return lastWrite;
  }
  win.addEventListener('lumatess:setup-saved', queueRefresh);
  // Initial loading already covers focus/route events during startup.
  const refreshOnReturn = () => loading ? ensureSaved() : queueRefresh();
  if (sharedInventory) win.addEventListener('focus', refreshOnReturn);
  win.addEventListener('storage',event=>{
    if (event.key === SAVED_KEY || event.key === null) syncSetupTint();
    if (event.key === SAVED_KEY) cancelSetup();
    if (event.key === CURRENT_KEY || event.key === null) restoreChoice();
  });
  if (localLogs) void readInterfaces().then(data=>localLogs.startupInterfaces(data.interfaces,data.serverEnvironment),()=>localLogs.startupInterfaces());
  const ready = restoreChoice(true); // Inventory/display readiness, not network verification.
  const initialGeneration = generation;
  function beginSetup(command,note) {
    if (sharedInventory || pendingIp || scanning || writes.size || (loading && !handoff) ||
        (handoff && generation !== initialGeneration)) return 'stale';
    completion = completionPermit(generation,command,note);
    return 'ok';
  }
  async function completeSetup(input, host, visible, control, recovery = false) {
    const permit = completion;
    const epoch = control.commandEpoch();
    if (!permit?.claim(generation,visible(),win.performance.now(),epoch)) return 'stale';
    const current = () => permit === completion && permit.live(generation,visible(),win.performance.now());
    const device = completionDevice(input);
    if (!device || !current()) { permit.revoke('handoff-identity'); return 'stale'; }
    const {signal} = permit;
    let failure = 'save-failed', saveStage = 'INVENTORY_READ';
    let timedOut = false;
    const expired = new Promise(resolve => signal.addEventListener('abort',()=>resolve(timedOut ? failure : 'stale'),{once:true}));
    const timer = win.setTimeout(() => { timedOut = true; permit.revoke('handoff-expired'); },completionBudget);
    async function finish() {
      const policy = await import('./studio-completion.js');
      await ready;
      const sameCommand = expected => {
        if (!current()) return false;
        if (expected === control.commandEpoch()) return true;
        permit.revoke('handoff-command');
        return false;
      };
      if (!sameCommand(epoch)) return 'stale';
      const {ipAddress:ip, name, macAddress} = device;
      const state = rows => policy.inventoryState(device,rows,host);
      const cached = () => JSON.parse(win.localStorage.getItem(SAVED_KEY) || '[]');
      const previous = win.localStorage.getItem(CURRENT_KEY);
      const unchanged = expected => {
        if (!sameCommand(expected)) return false;
        if (win.localStorage.getItem(CURRENT_KEY) === previous) return true;
        permit.revoke('handoff-preference');
        return false;
      };
      // Inspect the unmerged authoritative snapshot. A conflicting or ambiguous
      // record must never be silently replaced by the normal autosave policy.
      const inventory = async body => policy.savedSnapshot(await api('api/saved-tittles',body,body ? 'POST' : 'GET',{signal}),host);
      let rows = await inventory();
      if (!unchanged(epoch)) return 'stale';
      const before = state(rows);
      const local = cached();
      if (before === 'conflict' || state(saved) === 'conflict' || state(local) === 'conflict') {
        saveStage = 'INVENTORY_CONFLICT';
        return failure;
      }
      if ((before === 'absent' && rows.length >= 512) || !policy.cacheUpdate(device,local,host)) {
        saveStage = 'INVENTORY_FULL';
        return failure;
      }
      saveStage = 'INVENTORY_READBACK';
      if (before !== 'saved') {
        saveStage = 'INVENTORY_WRITE';
        rows = await inventory(policy.inventoryRecord(device));
        saveStage = 'INVENTORY_READBACK';
        if (!unchanged(epoch)) return 'stale';
        if (state(rows) !== 'saved') return failure;
        rows = await inventory();
        if (!unchanged(epoch)) return 'stale';
      }
      const cache = policy.cacheUpdate(device,cached(),host);
      if (state(rows) !== 'saved' || !cache) return failure;
      applySnapshot(rows);
      if (state(saved) !== 'saved') return failure;
      if (host === 'desktop') win.localStorage.setItem(SAVED_KEY,JSON.stringify(cache));
      if (state(cached()) !== 'saved') return failure;
      if (!unchanged(epoch)) return 'stale';

      // A native probe supersedes the previous command token even if it fails.
      // Unlike manual selection, it may not borrow metadata or queue autosave.
      failure = 'select-failed';
      target = null; displayIp = null; headerStatus(); syncActions();
      connection.textContent = 'No device selected.';
      const probeEpoch = control.commandEpoch();
      if (!current()) return 'stale';
      const proof = await api('api/probe',{ip, timeoutMs:policy.setupProbeMs, setupDevice:device},'POST',{signal});
      if (!unchanged(probeEpoch)) return 'stale';
      const selected = policy.freshSelection(device,proof,host);
      if (!selected || state(cached()) !== 'saved' || state(saved) !== 'saved') return failure;
      const choice = {ip, name, macAddress};
      const value = JSON.stringify(choice);
      win.localStorage.setItem(CURRENT_KEY,value);
      if (win.localStorage.getItem(CURRENT_KEY) !== value) return failure;
      const selectedEpoch = host === 'desktop' ? control.selectionEpoch(probeEpoch) : null;
      if (host === 'desktop' && selectedEpoch === null) { permit.revoke('handoff-command'); return 'stale'; }
      preferred = choice; target = selected; address.value = displayIp = ip; syncActions();
      const stillSelected = () => current() && target === selected && state(saved) === 'saved' &&
        win.localStorage.getItem(CURRENT_KEY) === value && state(cached()) === 'saved';
      if (!stillSelected()) { permit.revoke('handoff-selection'); return 'stale'; }
      // Android's native host owns its recovery command after this selection.
      if (host === 'android' && recovery === true) return 'recovered';
      if (host === 'desktop' && (!sameCommand(selectedEpoch) || !win.document.hasFocus())) return 'stale';
      failure = 'lamp-unconfirmed';
      return control.setupLamp(device,policy,signal,stillSelected,expired);
    }
    const report = result => {
      if (host === 'desktop' && result === 'save-failed') {
        try { permit.note?.(saveStage); } catch { /* Diagnostics only. */ }
      }
      if (host === 'android' && result === 'save-failed') {
        try { localLogs?.setupSaveFailure?.(saveStage); } catch { /* Diagnostics never change the result. */ }
      }
      return result;
    };
    try {
      // Serialize with inventory edits and passive setup-saved refreshes.
      // aborted adapter that never replies must not block later manual edits.
      const result = lastWrite.then(() => current() ? Promise.race([expired,finish()]) : 'stale');
      lastWrite = result.catch(()=>{});
      return report(await Promise.race([expired,result]));
    } catch { return report(current() ? failure : 'stale'); }
    finally {
      win.clearTimeout(timer);
      if (permit === completion) cancelSetup(null);
    }
  }
  function show() {
    if (localLogs && interfacesLoaded && !network.value) { interfacesLoaded=false; initialized=undefined; }
    if (interfacesLoaded) recordDisplayed();
    return Promise.all([sharedInventory ? refreshOnReturn() : ensureSaved(), (initialized ??= loadInterfaces()).then(reportChoices)]);
  }
  return {ready, beginSetup, cancelSetup, completeSetup, invalidateIdleSelection, getPreferred:()=>preferred && {...preferred}, show, getTarget: () => target && {...target}};
}