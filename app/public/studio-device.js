// The existing probe and light APIs use the fixed Tittle TCP port. Never silently
// redirect a request for a different port to this one.
const PORT = 9999;
const SAVED_KEY = 'tittleSavedDevices';
const CURRENT_KEY = 'lumatess.studio.current-device.v1';
const MAX_NAME = 80;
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

// Both selection and power publish to this one live region. Only confirmed
// connections expire; replacing a message cancels its timer and its Details.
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
    if (state === 'ok') timer = win.setTimeout(() => render(), 1400);
    // An asynchronous operation may finish (or clear) only its own notice.
    return (...next) => revision === current ? render(...next) : undefined;
  }
  return render;
}

export function mountDevice(root, onSelectionChanged = () => {}, menu, headerStatus = () => {}) {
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
    if (doc.documentElement.dataset.helpEdition !== 'android') return api(route, body);
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([api(route, body, 'POST', controller.signal), new Promise((_, reject) => {
        timer = win.setTimeout(() => { reject(Error('Device check timed out.')); controller.abort(); }, 5000);
      })]);
    } finally { win.clearTimeout(timer); }
  }
  async function api(route, body, method = 'POST', signal) {
    const options = {cache:'no-store', redirect:'error', mode:'same-origin', signal};
    const res = await win.fetch(route, body === undefined ? options : {...options,
      method, headers: {'Content-Type':'application/json'}, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) throw Error(data.error || `Request failed (${res.status}).`);
    return data;
  }

  const connect = card('Connect');
  const address = field(connect, 'input', 'IP ADDRESS');
  address.placeholder = '192.0.2.10:9999';
  address.autocomplete = 'off';
  const actions = row(connect);
  const probeButton = button(actions, 'Probe and select', () => probe(address.value), 'primary');
  const connection = status(connect);
  let preferred = null, target = null, displayIp = null, pendingIp = null, generation = 0;
  let saved = [], loading = false, initialized, savedReady;
  let offline = false, clearOfflineNotice;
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
      const record = priorRecord(saved, target);
      if (record?.customName && record.name) target = {...target, name:record.name, customName:true};
      connection.textContent = `Selected: ${target.name} · ${target.ip}:${PORT}`;
    }
    drawSaved(); onSelectionChanged();
  }
  function persistChoice(device) {
    preferred=device ? {ip:device.ip,name:device.name,macAddress:device.macAddress || '',customName:device.customName===true} : null;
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
      macAddress:stableMac(choice), customName:choice.customName===true} : null;
    invalidate('No device selected.');
    const token = generation;
    await ensureSaved();
    if (generation !== token) return; // Do not override a choice made while inventory loaded.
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
    generation++;
    displayIp = savedChoice;
    pendingIp = null;
    if (!keepHeader) headerStatus();
    target = null;
    syncActions();
    connection.textContent = message;
  }
  address.addEventListener('input', () => { generation++; if (pendingIp) headerStatus(); displayIp=pendingIp=null; syncActions(); if (!preferred) connection.textContent='Probe to select this device.'; });
  async function probe(value, hint = {}, restoring = false) {
    if (offline || (sharedInventory && loading)) return;
    // Only the latest selection intent may replace the active device.
    if (!restoring) {
      if (hint.ipAddress) address.value = hint.ipAddress;
      invalidate('Probing…', hint.ipAddress);
    }
    const label = hint.name || value.trim() || 'device';
    let ip;
    const token = generation;
    try {
      const parts = value.trim().split(':');
      ip = parts[0];
      if (!ipv4(ip)) throw Error('Enter a valid IPv4 address.');
      if (parts.length > 1 && (parts.length !== 2 || parts[1] !== String(PORT))) throw Error(`This device API supports TCP port ${PORT} only.`);
      pendingIp = ip;
      headerStatus('checking', `Checking ${label}…`);
      const initialRow = rows.get(ip);
      const {ok, device} = await (restoring ? startupRead : api)('api/probe', {ip, timeoutMs: 3000, ...(!restoring && {includeCurrentMode:true})});
      if (ok !== undefined && ok !== true) throw Error('Invalid probe status.');
      if (device?.ipAddress !== ip) throw Error('Probe returned a different or missing device address.');
      if (device.port != null && String(device.port) !== String(PORT)) throw Error('Probe returned a different device port.');
      if (!verifiedProbe(device)) throw Error('No Tittle status or identity reply.');

      await ensureSaved();
      if (offline) return;
      // A probe in flight must not undo an explicit removal.
      if (initialRow && (initialRow.removing || rows.get(ip) !== initialRow)) throw Error('Saved device changed during the probe. Select it again.');
      if (generation === token) {
        pendingIp = null;
        // Inventory may supply a display label, never a live MAC or mode-selection token.
        const record = priorRecord(saved, device) || hint;
        const known = {name:record.name, customName:record.customName===true};
        target = {...known, ...device, name: known.customName ? known.name : device.name || known.name || 'Tittle', ip, port: PORT};
        target.modeSnapshot = restoring ? null : (reportedModes.has(device.currentMode) ? device.currentMode : 'Unavailable');
        address.value = ip;
        const remembered=restoring || persistChoice(target);
        syncActions();
        headerStatus('ok', `${target.name} connected.`);
        if(!remembered) connection.textContent+=' · browser storage unavailable; selection is for this session.';
      }
      if (restoring) return; // Startup verifies a saved row; never persist or act on its behalf.
      const savedResult = await queueWrite(ip, () => remember(device));
      if (generation === token && savedResult.warning) headerStatus('error', savedResult.message);
    } catch (err) {
      if (generation === token) {
        pendingIp = null; target = null;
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
        if (!first.customName && d.customName === true && d.name) Object.assign(merged, {customName:true, name:d.name});
        if (!first.macAddress && d.macAddress) merged.macAddress = d.macAddress;
        if ((first.firmwareVersion == null || first.firmwareVersion === '') && d.firmwareVersion != null) merged.firmwareVersion = d.firmwareVersion;
        if (firmwareLabel(first) === 'unknown' && firmwareLabel(d) !== 'unknown') merged.firmwareVersionLabel = firmwareLabel(d);
        byIp.set(d.ipAddress, merged);
        if (stableMac(merged)) macs.add(stableMac(merged));
      }
    }
    return [...byIp.values()];
  }
  const discovery = card('Discover');
  const network = field(discovery, 'select', 'Network interface');
  function addNetwork(name, value) {
    const option = el('option', '', name);
    option.value = value;
    network.append(option);
  }
  let scanning = false;
  network.disabled = true;
  const discover = button(row(discovery), 'Discover', scan);
  discover.disabled = true;

  async function loadInterfaces() {
    try {
      const {interfaces} = await api('api/interfaces');
      for (const nic of interfaces) if (ipv4(nic.address)) addNetwork(`${nic.kind} · ${nic.interface} · ${nic.address}`, nic.address);
      if (!network.value) headerStatus('error', 'No Ethernet or Wi-Fi adapter with a private IPv4 address. You can still probe a device by address.', '', true);
    } catch (err) { headerStatus('error', `Could not list LAN adapters. ${err.message}`, '', true); }
    finally { network.disabled = !network.value; drawSaved(); }
  }
  async function scan() {
    if (discover.disabled || loading || [...rows.values()].some(r=>r.removing)) return;
    scanning = true; discover.disabled = true; network.disabled = true; drawSaved();
    const scanGeneration = generation;
    const finishScan = pendingIp ? null : headerStatus('checking', 'Scanning…');
    try {
      const {devices} = await api('api/scan', {localIp:network.value, timeoutMs:15000});
      if (!Array.isArray(devices)) throw Error('Missing discovery results.');
      const choices = mergeDevices(devices.filter(verifiedDiscovery));
      const warnings = [];
      for (const d of choices) {
        const mac = stableMac(d), activeMac = stableMac(target);
        if (target && mac && activeMac && (d.ipAddress === target.ip) !== (mac === activeMac)) {
          // DHCP moved this cube or reassigned its IP. Do not retarget controls.
          invalidate(`Selected: ${target.name} · ${target.ip} · not connected. Probe again to select the new address.`, null, scanGeneration === generation);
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
  function drawMenu() {
    if (!menu) return;
    const label = (name, ip) => `${offline ? 'Cached: ' : ''}${name || 'Tittle'} · ${ip}`;
    const options = saved.map(d => [d.ipAddress, label(d.name, d.ipAddress)]);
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
    probeButton.disabled = offline || (sharedInventory && loading);
    discover.disabled = offline || loading || scanning || !network.value;
    drawMenu();
    const ips = new Set(saved.map(d => d.ipAddress));
    for (const [ip, r] of rows) if (!ips.has(ip)) { r.node.remove(); rows.delete(ip); }
    for (const [index, d] of saved.entries()) {
      const ip = d.ipAddress;
      let r = rows.get(ip);
      // A replacement at this IP must not inherit a draft or a pending probe.
      if (sharedInventory && r && differentIdentity(r.device,d)) { r.node.remove(); r = null; }
      if (!r) {
        const node = el('div','saved-device-row'), info = el('div','saved-device-info'), buttons = el('div','saved-device-actions');
        const input = el('input','saved-device-name'), meta = el('small','saved-device-meta');
        input.type = 'text'; input.maxLength = MAX_NAME;
        const edit = el('div','saved-device-edit'); edit.append(input);
        const use = button(buttons,'Use device', () => probe(ip, r.device));
        const rename = button(edit,'✓', () => renameDevice(r), 'saved-device-confirm');
        const cancel = button(edit,'×', () => cancelEdit(r), 'saved-device-cancel');
        input.addEventListener('input', () => { r.revision++; syncRename(r); });
        input.addEventListener('keydown', event => {
          if (event.isComposing || !['Enter','Escape'].includes(event.key)) return;
          event.preventDefault();
          return event.key === 'Enter' ? renameDevice(r) : cancelEdit(r);
        });
        info.append(edit, meta); node.append(info, buttons); savedList.append(node);
        const remove = button(node,'×', () => removeDevice(r), 'saved-device-remove');
        r = {node,input, meta, use, rename, cancel, remove, revision:0}; rows.set(ip,r);
      }
      const name = d.name || 'Tittle', identity = `${name} (${ip})`;
      if (sharedInventory && savedList.children[index] !== r.node) savedList.insertBefore(r.node, savedList.children[index]);
      if ((!r.device || (!r.pending && r.input.value === (r.device.name || 'Tittle'))) && r.input.value !== name) r.input.value = name;
      r.device = d;
      syncRename(r);
      const fw = String(firmwareLabel(d));
      const mac = stableMac(d) || (target?.ip === ip && stableMac(target));
      r.meta.textContent = `${ip} · ${fw === 'unknown' ? 'Firmware unavailable' : `Firmware v.${fw.replace(/^v\.?/i, '')}`} · ${mac || 'MAC unavailable. Use Discover to check.'}`;
      r.input.setAttribute('aria-label', `Name for ${identity}`);
      r.rename.setAttribute('aria-label', `Save name for ${identity}`);
      r.cancel.setAttribute('aria-label', `Cancel name edit for ${identity}`);
      r.remove.title = `Remove saved device ${identity}`;
      r.remove.setAttribute('aria-label',r.remove.title);
      r.input.disabled = offline;
      r.remove.disabled = Boolean(offline || loading || scanning || writes.has(ip));
      r.use.disabled = Boolean(offline || r.removing);
      r.use.textContent = target?.ip === ip ? 'Active device' : 'Use device';
      r.use.setAttribute('aria-pressed', String(target?.ip === ip));
      r.use.setAttribute('aria-label', `${r.use.textContent} ${identity}`);
    }
  }
  async function removeDevice(r) {
    if (r.remove.disabled || r.removing) return;
    const {ipAddress, name}=r.device;
    if (!win.confirm(`Remove ${name || 'Tittle'} (${ipAddress}) from saved devices${preferred?.ip===ipAddress?' and clear it as the current device':''}?`)) return;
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
      saveStatus.textContent=saved.length ? '' : 'No saved devices yet.';
      ([...rows.values()][0]?.use || address).focus();
    }); } catch(err) {
      if (sharedInventory) inventoryOffline(err);
      else headerStatus('error', `Could not complete removal: ${err.message}`);
    }
    finally {r.removing=false;syncActions();}
  }
  function syncRename(r) {
    const value = r.input.value;
    r.rename.hidden = r.cancel.hidden = value === (r.device.name || 'Tittle');
    r.cancel.disabled = Boolean(r.pending);
    r.rename.disabled = Boolean(offline || loading || writes.has(r.device.ipAddress) || !value.trim() || value.length > MAX_NAME || value.trim() === (r.device.name || 'Tittle'));
  }
  function cancelEdit(r) {
    if (r.pending) return;
    r.input.value = r.device.name || 'Tittle'; syncRename(r); r.input.focus();
  }
  function commitName(r, entry, revision) {
    const next = saved.map(d => d.ipAddress === entry.ipAddress ? {...d,...entry} : d);
    let cached = true;
    try { win.localStorage.setItem(SAVED_KEY, JSON.stringify(next)); } catch { cached = false; }
    saved = next;
    if(preferred?.ip===entry.ipAddress) persistChoice({...preferred,name:entry.name,customName:true});
    if (revision === r.revision) r.input.value = entry.name;
    syncActions();
    return cached;
  }
  async function renameDevice(r) {
    syncRename(r);
    if (r.rename.disabled) return;
    const original = r.device, name = r.input.value.trim(), revision = r.revision;
    r.pending = true;
    try { await queueWrite(original.ipAddress, () => persistName(r, original, name, revision)); }
    finally { r.pending = false; syncRename(r); }
  }
  async function persistName(r, original, name, revision) {
    const {ipAddress} = original, entry = {...original, name, customName:true};
    if (offline || rows.get(ipAddress) !== r) return;
    headerStatus('checking', `Saving name for ${ipAddress}…`);
    try {
      // Migration inserts only if absent; plain POST is an upsert and moves the row.
      if (!sharedInventory && !serverIps.has(ipAddress)) {
        const {tittles} = await api('api/saved-tittles', {migration:true, device:original});
        if (!Array.isArray(tittles) || !tittles.some(d => d?.ipAddress === ipAddress)) throw Error('The server did not return this device.');
        serverIps.add(ipAddress);
      }
      const {tittles} = await api('api/saved-tittles', {ipAddress, name}, 'PATCH');
      const match = Array.isArray(tittles) && tittles.find(d => d.ipAddress === ipAddress && d.name === name && d.customName === true);
      if (!match) throw Error('The server did not confirm this name.');
      let local;
      if (sharedInventory) {
        local = applySnapshot(tittles);
        if (revision === r.revision) r.input.value = match.name;
        if (preferred?.ip === ipAddress) persistChoice({...preferred,name:match.name,customName:true});
        syncActions();
      } else local = commitName(r, mergeDevices([match], [entry])[0], revision);
      headerStatus('ok', `Saved name for ${ipAddress}${local ? '' : ' on the server only'}.`);
    } catch (err) {
      if (sharedInventory) inventoryOffline(err);
      else headerStatus('error', `Could not save name for ${ipAddress}: ${err.message}`);
    }
  }
  function applySnapshot(tittles, refreshing = false) {
    if (!Array.isArray(tittles) || (sharedInventory && tittles.some(d => !ipv4(d?.ipAddress)))) throw Error('Invalid saved device list.');
    offline = false;
    clearOfflineNotice?.(); clearOfflineNotice = null;
    const browserOnly = sharedInventory ? [] : saved.filter(d => !serverIps.has(d.ipAddress));
    serverIps.clear();
    for (const d of tittles) if (ipv4(d?.ipAddress)) serverIps.add(d.ipAddress);
    saved = sharedInventory ? tittles : mergeDevices(tittles, browserOnly);
    if (sharedInventory) {
      const current = saved.find(d => d.ipAddress === target?.ip);
      if (target && (!current || differentIdentity(target,current))) invalidate('Saved device changed. Select a device again.');
      if (refreshing && !target && !pendingIp && !saved.some(d => d.ipAddress === displayIp)) {
        displayIp = null;
      }
      if (target && current.customName && target.name !== current.name) syncActions();
    }
    drawSaved();
    saveStatus.textContent = saved.length ? '' : 'No saved devices yet.';
    if (sharedInventory) {
      try { win.localStorage.setItem(SAVED_KEY, JSON.stringify(saved)); }
      catch { return false; } // The in-memory server snapshot still wins.
    }
    return true;
  }
  async function refreshSavedRows() {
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
      if (Array.isArray(data)) saved = mergeDevices(data);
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
    } finally { loading = false; discover.disabled = !network.value; syncActions(); }
  }
  async function remember(device) {
    if (offline) return {warning:true, message:saveStatus.textContent};
    const {ipAddress, name, macAddress, firmwareVersion} = device;
    const prior = priorRecord(saved, device);
    const label = firmwareLabel(device);
    const entry = {ipAddress, name: prior?.customName ? prior.name : name || prior?.name || `Tittle @ ${ipAddress}`,
      customName: Boolean(prior?.customName), macAddress: macAddress || prior?.macAddress || '',
      firmwareVersion: firmwareVersion === '' || firmwareVersion == null ? prior?.firmwareVersion : firmwareVersion,
      firmwareVersionLabel: label === 'unknown' && prior ? firmwareLabel(prior) : label, savedAt: new Date().toISOString()};
    let serverError = '', nextSaved;
    try {
      // Only transmit observed identity. A cached MAC could now be at another IP.
      const browserAlias = !sharedInventory && prior?.customName && !serverIps.has(prior.ipAddress);
      const {tittles} = await api('api/saved-tittles', {ipAddress, macAddress, firmwareVersion,
        firmwareVersionLabel:label, name:browserAlias ? prior.name : name, customName:Boolean(browserAlias)});
      if (!Array.isArray(tittles) || !tittles.some(d => d?.ipAddress === ipAddress)) throw Error('The server did not return this device.');
      if (sharedInventory) {
        const cached = applySnapshot(tittles);
        return {warning:!cached, message:cached ? '' : `Saved ${ipAddress} on the server only.`};
      }
      const browserOnly = saved.filter(d => !serverIps.has(d.ipAddress));
      serverIps.clear();
      for (const d of tittles) if (ipv4(d?.ipAddress)) serverIps.add(d.ipAddress);
      nextSaved = mergeDevices(tittles, browserOnly.filter(d => !serverIps.has(d.ipAddress)));
    } catch (err) {
      if (sharedInventory) {
        inventoryOffline(err);
        return {warning:true, message:saveStatus.textContent};
      }
      serverError = err.message;
      nextSaved = mergeDevices([entry], saved);
    }
    try {
      win.localStorage.setItem(SAVED_KEY, JSON.stringify(nextSaved.slice(0, 512)));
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
  win.addEventListener('storage',event=>{if(event.key===CURRENT_KEY || event.key===null) restoreChoice();});
  const ready = restoreChoice(true); // Inventory/display readiness, not network verification.
  return {ready, getPreferred:()=>preferred && {...preferred}, show: () => Promise.all([
    sharedInventory ? refreshOnReturn() : ensureSaved(), initialized ??= loadInterfaces(),
  ]), getTarget: () => target && {...target}};
}
