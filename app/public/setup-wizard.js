// Setup can refresh saved inventory, but never selects a device.
const titles = {ap: 'AP setup (requires wifi)', smart: 'Smart setup (experimental)'};
async function api(path, body, signal) {
  const timeout = ['setup/ap-find','setup/ap-choose'].includes(path) ? 30000 : 15000;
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
function button(parent, label, action, cls = '') {
  const el = node(parent, 'button', label, cls);
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
}
const validIp = v => typeof v === 'string' && /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(v) && v.split('.').every(s => +s <= 255);
const validMac = v => /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(v) && v !== '00:00:00:00:00:00' && !(parseInt(v.slice(0,2),16) & 1);
const stateText = {
  sending:'Sending Wi-Fi credentials…',
  sent:'Wi-Fi credentials sent. No address was reported before the wait ended.',
  reported:'The Tittle reported an address.',
  completed:'Tittle joined Wi-Fi; setup complete.',
  'completion-unconfirmed':'Tittle joined Wi-Fi; setup completion not confirmed.',
  'ap-await-purple':'Is the Tittle blinking purple?',
  'ap-not-sent':'The setup finish command was not sent.',
  'ap-completed':'The Tittle acknowledged AP setup completion.',
  'ap-unconfirmed':'AP setup completion was not acknowledged.',
  'ap-finish-unconfirmed':'No completion reply was confirmed. Check whether the Tittle is still blinking purple. No command will be repeated.',
  failed:'Setup failed.',
  'timed-out':'Setup timed out.',
  unverified:'The send outcome is unknown.',
  cancelled:'Setup cancelled. Credentials already sent cannot be withdrawn.'
};
async function mount() {
  let winAPPrepare = false, winAPPreflight = false;
  const device = document.querySelector('#device');
  let smartReceiverCheck = false;
  if (!device || device.querySelector('#setup-wizard')) return;
  let methods, macHost=false, macWifiAutofill=false;
  try {
    const caps = await api('setup/capabilities');
    if (caps.enabled !== true) return;
    macHost = caps.host === 'mac';
    macWifiAutofill = macHost && caps.macWifiAutofill === true;
    smartReceiverCheck = !macHost && caps.smartReceiverCheck === true;
    winAPPrepare = !macHost && caps.winAPPrepare === true;
    winAPPreflight = winAPPrepare && caps.winAPPreflight === true;
    methods = caps.methods === undefined ? Object.keys(titles) : caps.methods;
    if (!Array.isArray(methods) || !methods.length || !methods.every(k => Object.hasOwn(titles,k))) return;
  } catch { return; }
  const bar = node(device, 'div', '', 'action-row');
  const launch = button(bar, 'Set up a Tittle', () => {
    dialog.showModal();
    if (unknownStart) return uncertain();
    if (active()) {
      // The send may have finished while closed. Read local session status, not the device.
      return resumePoll();
    }
    if (job) result(); else choose();
  });
  launch.setAttribute('aria-haspopup', 'dialog');
  const dialog = node(device, 'dialog', '', 'tool-card');
  dialog.id = 'setup-wizard';
  dialog.style.width = 'min(34rem, calc(100% - 2rem))';
  dialog.setAttribute('aria-labelledby','setup-wizard-title');
  const title = node(dialog, 'h2');
  title.id = 'setup-wizard-title'; title.tabIndex = -1;
  const main = node(dialog, 'div');
  const status = node(dialog, 'p', '', 'panel-status');
  status.setAttribute('role', 'status');
  const actions = node(dialog, 'div', '', 'action-row');
  let resumeAP = null, notifiedSaveId = null;
  let step = 0, method, job, busy = false, unknownStart = false;
  let inventory, receiverRequest;
  // Cache the request, not just its result. Report prefetch failures on the
  // adapter page, where the user can retry without restarting the wizard.
  let macVisit;
  function discover() {
    const visit = macVisit;
    return inventory ??= api('setup/smart-networks').then(data => {
      if (visit && visit === macVisit && !visit.hints && validNetworks(data.networks) &&
          data.networks.some(n => !n.bssid && n.bssidReason === 'location-undecided')) {
        // Start consent once for this visit; never block navigation on an OS decision.
        visit.hints = macHints(visit.request.signal);
      }
      return data;
    }).catch(() => null);
  }
  function endMacVisit() { clearTimeout(macVisit?.timer); macVisit?.request.abort(); macVisit = null; }
  async function macHints(signal) {
    try {
      const {state} = await api('setup/mac-wifi-autofill', {}, signal);
      if (signal.aborted) return;
      if (state !== 'allowed') return {reason:({undecided:'location-undecided', denied:'location-denied', restricted:'location-restricted', disabled:'location-off'})[state] || 'autofill-unavailable'};
      const fresh = await api('setup/smart-networks', undefined, signal);
      if (signal.aborted || !validNetworks(fresh.networks)) return {reason:'read-error'};
      inventory = Promise.resolve(fresh);
      return fresh;
    } catch { return {reason:'autofill-unavailable'}; }
  }
  let timer, remaining = 0, deadline = 0;
  let purpleAttempted = false, choiceAttempted = false, purplePending, statusRead;
  const active = () => job?.state === 'sending' || job?.state === 'ap-await-purple';
  function stopStatusRead() { statusRead?.abort(); statusRead = null; }
  function clearFields() {
    for (const input of main.querySelectorAll('input')) input.value = '';
  }
  function screen(text) {
    receiverRequest?.abort(); receiverRequest = null;
    stopStatusRead(); ++step; clearTimeout(timer); clearFields(); main.replaceChildren(); actions.replaceChildren(); status.textContent = '';
    title.textContent = text; title.focus(); dialog.scrollTop = 0;
  }
  function close() {
    if (busy) return;
    endMacVisit();
    receiverRequest?.abort(); receiverRequest = null;
    inventory = null;
    stopStatusRead(); ++step; clearTimeout(timer); clearFields(); dialog.close(); main.replaceChildren(); actions.replaceChildren(); launch.focus();
    // Closing an active wizard is not cancellation. Reopening resumes the same operation.
    if (!active()) job = null;
  }
  function field(label, type = 'text') {
    const wrap = node(main, 'label', label, 'field');
    const input = node(wrap, type === 'select' ? 'select' : 'input');
    if (type !== 'select') input.type = type;
    input.autocomplete = 'off'; input.spellcheck = false;
    input.setAttribute('autocapitalize','none');
    return input;
  }
  function invalid(input, message) { status.textContent = message; input.focus(); }
  function navigation(back) { button(actions, 'Back', () => { endMacVisit(); back(); }); button(actions, 'Cancel', close); }
  function choose() {
    screen('Set up a new Tittle');
    node(main, 'p', 'Choose how to connect your Tittle to Wi-Fi.');
    if (resumeAP && methods.includes('ap')) button(actions, 'Resume AP setup', () => { method='ap'; job=resumeAP; result(); });
    const token = step;
    for (const [key,label] of Object.entries(titles)) if (methods.includes(key)) button(actions, label, event => {
      if (step !== token || (macWifiAutofill && key === 'smart' && !event.isTrusted)) return;
      method = key;
      if (macWifiAutofill && key === 'smart') {
        inventory = null;
        macVisit = {request:new AbortController()};
      }
      if (key==='ap' && winAPPreflight) void earlyAP(); else prepare();
    });
    button(actions, 'Cancel', close);
  }
  async function earlyAP() {
    screen('Check the Windows setup receiver');
    const token=step, request=receiverRequest=new AbortController();
    node(main,'p','Stay on your current Wi-Fi for this check. Windows decides whether and when a firewall prompt appears. On trusted home Wi-Fi, allow Lumatess on Private networks only; leave Public unchecked.');
    status.textContent='Checking for a Private Wi-Fi connection. No Wi-Fi details are sent.';
    navigation(choose);
    let data;
    try { data=await api('setup/ap-preflight',{},request.signal); }
    catch (e) { data={reason:e.status===409?'busy':'unavailable'}; }
    finally { if (receiverRequest===request) receiverRequest=null; }
    if (step!==token) return;
    actions.replaceChildren();
    if (data.ready===true && data.profile==='Private' && data.reason==='checked') {
      status.textContent='The setup receiver opened and closed on your Private Wi-Fi. This does not confirm firewall permission. If Windows shows a prompt, respond before continuing.';
      button(actions,'Continue',prepare,'primary');
    } else {
      const reasons={profile:data.profile==='Public'?'Windows marks this Wi-Fi as Public. The early check was skipped.':'Could not verify a Private Windows network profile.',
        'no-wifi':'No connected physical Wi-Fi adapter was found.',ambiguous:'More than one Wi-Fi adapter is connected. The receiver was not opened.',address:'No unique home Wi-Fi address is available for the receiver.',
        'port-busy':'The setup port is already in use. Close the other receiver, then retry.',busy:'Another setup or device search is in progress. Wait for it to finish, then retry.'};
      const blocked=['port-busy','busy'].includes(data.reason);
      status.textContent=(reasons[data.reason] || 'Could not complete the early receiver check.')+(blocked?'':' Retry on trusted home Wi-Fi, or continue without the early check. Windows may prompt later.');
      button(actions,'Retry',()=>{if(step===token)void earlyAP();});
      if (!blocked) button(actions,'Continue without early check',prepare);
    }
    navigation(choose);
  }
  function prepare() {
    screen(titles[method]);
    const token = step;
    const steps = node(main, 'ol');
    node(steps,'li','Switch the Tittle on, then hold its power button for 5 seconds until the lights turn white, then release.');
    if (method === 'smart') {
      void discover();
      if (macWifiAutofill) node(main,'p','macOS may ask to use Location Services so Lumatess can read the name and radio address of your current Wi-Fi network. You can decline and enter both yourself.');
      node(steps,'li','Stop at white; do not press the button again.');
      node(steps,'li','Connect to Wi-Fi. Next, choose the adapter to send setup details.');
      node(main,'p','Smart setup is not confidential: nearby receivers may recover the Wi-Fi credentials.');
      button(actions,'Continue', () => adapterPage());
      navigation(choose); return;
    }
    inventory = null; // AP setup can change the machine's Wi-Fi association.
    node(steps,'li','Hold it again for 3 seconds until the lights turn yellow, then release.');
    node(steps,'li',(macHost ? 'In Wi-Fi settings, manually connect this Mac to Tittle-AP. Stay connected even if it says “No internet.” Then return here and choose Continue.' : 'In Wi-Fi settings, manually connect to Tittle-AP. Stay connected even if it says “No internet.” Then return here and choose Continue.'));
    if (winAPPrepare) node(main,'p','Continue verifies the setup Wi-Fi route and receiver before you enter a password. If Windows prompts again, leave Public unchecked.');
    const check = button(actions, 'Continue', async () => {
      check.disabled = true; status.textContent = (macHost ? 'Checking the Mac’s Wi-Fi connection…' : 'Checking the connection…');
      try {
        const {ready} = winAPPrepare ? await api('setup/ap-prepare',{}) : await api('setup/ap-check');
        if (step !== token) return;
        if (ready === true) return details();
        if (winAPPrepare) { status.textContent='Could not prepare the AP receiver. Check the Tittle-AP connection and whether another app is using the setup port, then try again.'; return; }
        status.textContent = (macHost ? 'The Mac could not verify Tittle-AP. Check the network in Wi-Fi settings, then try again.' : 'Tittle-AP is not ready. Check the Windows Wi-Fi selection, then try again.');
      } catch { if (step === token) status.textContent = (macHost ? 'Could not check the Mac’s Wi-Fi connection. Reconnect and try again.' : 'Could not check the connection. Reconnect and try again.'); }
      finally { check.disabled = false; }
    });
    navigation(choose);
  }
  function details(selected) {
    screen(method === 'smart' ? 'Smart setup: Wi-Fi details' : titles[method]);
    const ssid = field('Target Wi-Fi name (SSID)');
    const bssid = method === 'smart' ? field('Access point radio BSSID') : null;
    const password = field('Wi-Fi password','password');
    if (bssid) {
      ssid.value = typeof selected.ssid === 'string' ? selected.ssid : '';
      bssid.value = typeof selected.bssid === 'string' ? selected.bssid : '';
      if (macHost) {
        const reasons = {
          'location-off':'Location Services is off on this Mac. Manual entry does not need it.',
          'location-undecided':macWifiAutofill ? 'macOS uses Location Services to protect Wi-Fi names and radio addresses. You can enter them manually without waiting.' : 'macOS has not recorded a Location Services decision for Lumatess. For optional autofill, choose Lumatess → Allow Wi-Fi Autofill…; approve only a prompt that names Lumatess. Then go Back and Refresh adapters.',
          'autofill-unavailable':'Wi-Fi autofill is unavailable. You can enter the network details yourself.',
          'location-denied':'Location access for Lumatess was denied. To review it, open System Settings → Privacy & Security → Location Services.',
          'location-restricted':'Location access is restricted on this Mac. Use manual entry rather than changing that restriction.',
          'authorized-no-bssid':'Lumatess is already authorized, but macOS returned no BSSID. Another permission request is not needed.',
          'redacted':'macOS returned a placeholder instead of the access point address.',
          'invalid-bssid':'macOS returned an unusable radio address. Lumatess left the field blank rather than guessing.',
          'association-changed':'The Wi-Fi details changed during the check. Wait for Wi-Fi to settle, then go Back and Refresh adapters.',
          'read-error':'Lumatess could not read this radio address. Go Back and Refresh adapters to retry.',
          'no-match':'The Wi-Fi lookup did not match this adapter. Go Back and Refresh adapters to retry.'
        };
        const hint = node(main,'p');
        function explain(row) {
          const why = Object.hasOwn(reasons,row.bssidReason) ? reasons[row.bssidReason] : 'macOS did not provide a BSSID or a definite reason.';
          hint.textContent = row.bssid ? 'Verify the BSSID is for the target 2.4 GHz radio before sending.'
            : `${why} To enter it manually, Option-click the Wi-Fi menu while connected to the target 2.4 GHz radio, or look up that radio’s BSSID in your router settings. Do not use the Mac, router LAN or device MAC.`;
        }
        explain(selected);
        hint.id = 'setup-bssid-hint'; bssid.setAttribute('aria-describedby',hint.id);
        if (macVisit?.hints) {
          const token = step, visit = macVisit, edited = new Set();
          const live = () => macVisit === visit && step === token && !visit.request.signal.aborted;
          for (const input of [ssid,bssid]) input.addEventListener('input', () => {
            edited.add(input);
            if (edited.size === 2) clearTimeout(visit.timer);
          });
          function apply(row) {
            if (!edited.has(ssid)) ssid.value = typeof row.ssid === 'string' ? row.ssid : '';
            if (!edited.has(bssid)) bssid.value = typeof row.bssid === 'string' ? row.bssid : '';
            explain(row);
          }
          function match(rows) {
            return rows.find(n => n.choice === selected.choice && n.interface === selected.interface && n.localIp === selected.localIp);
          }
          // While this form is live, sample the selected station with one bounded GET at a time.
          // Navigation cancels both the next check and any in-flight read, not the native prompt.
          function followDecision() {
            if (!live() || edited.size === 2) return;
            visit.timer = setTimeout(async () => {
              try {
                const fresh = await api('setup/smart-networks', undefined, visit.request.signal);
                if (!live() || edited.size === 2) return;
                const row = validNetworks(fresh.networks) && match(fresh.networks);
                if (!row) return explain({bssidReason:'no-match'});
                if (row.bssidReason === 'location-undecided') return followDecision();
                if (['location-denied','location-off','location-restricted'].includes(row.bssidReason)) return explain(row);
                apply(row);
              } catch { if (live()) explain({bssidReason:'read-error'}); }
            }, 5000);
          }
          void visit.hints.then(result => {
            if (!result || !live()) return;
            if (!result.networks) {
              if (selected.bssidReason === 'location-undecided') {
                explain({bssidReason:result.reason});
                if (result.reason === 'location-undecided') followDecision();
              }
              return;
            }
            const row = match(result.networks);
            if (row) apply(row); else explain({bssidReason:'no-match'});
          });
        }
      }
      node(main,'p',`Sending adapter: ${selected.interface} · ${selected.localIp}`);
    }
    button(actions,'Send Wi-Fi credentials', () => {
      if (busy || job || unknownStart) return;
      if (!ssid.value || new TextEncoder().encode(ssid.value).length > 32) return invalid(ssid,'Enter the target Wi-Fi name (1–32 bytes).');
      if (!password.value) return invalid(password,'Enter the target Wi-Fi password.');
      const extra = {};
      if (method === 'smart') {
        if (!selected) return;
        if (!validMac(bssid.value)) return invalid(bssid,'Enter the BSSID of the target 2.4 GHz access point (for example, 02:00:00:00:00:01).');
        extra.choice = selected.choice;
        extra.bssid = bssid.value;
      }
      void start({method, ssid:ssid.value, password:password.value, ...extra, confirmed:true});
    },'primary');
    navigation(selected ? () => adapterPage(selected.choice) : prepare);
  }
  function validNetworks(networks) {
    return Array.isArray(networks) && networks.length && networks.every(n => n && validIp(n.localIp) &&
      typeof n.interface === 'string' && typeof n.choice === 'string' && n.choice) && new Set(networks.map(n => n.choice)).size === networks.length;
  }
  async function adapterPage(previousChoice) {
    screen('Smart setup: choose a Wi-Fi adapter');
    const token = step;
    node(main,'p','Select the adapter to send from.');
    if (smartReceiverCheck) node(main,'p','Continue briefly opens the reply port on the selected adapter, without sending anything. Windows controls whether or when a firewall prompt appears. On your trusted home network, allow Lumatess on Private networks only; leave Public unchecked.');
    const adapter = field('Connected Wi-Fi adapter','select');
    adapter.disabled = true;
    let selected, skip;
    const next = button(actions,'Continue', async () => {
      if (!selected || step !== token || receiverRequest) return;
      const sender = selected;
      if (!smartReceiverCheck) return details(sender);
      const request = receiverRequest = new AbortController();
      next.disabled = adapter.disabled = true;
      skip?.remove(); skip = null;
      status.textContent = 'Checking the Windows reply port…';
      try {
        const {ready} = await api('setup/smart-prepare',{choice:sender.choice},request.signal);
        if (step !== token) return;
        if (ready === true) return details(sender);
      } catch { /* The receiver check is advisory; nothing was transmitted. */ }
      finally { if (receiverRequest === request) receiverRequest = null; }
      if (step !== token) return;
      next.disabled = adapter.disabled = false;
      status.textContent = 'Could not verify a Private network profile and open the reply port. Check your trusted home connection and choose Continue to retry. No Wi-Fi details were sent.';
      skip = button(actions,'Continue without receiver check', () => { if (step === token && selected === sender) details(sender); });
    },'primary');
    next.disabled = true;
    navigation(prepare);
    status.textContent = 'Looking for a Wi-Fi adapter to send from…';
    try {
      const {networks} = (await discover()) ?? {};
      if (step !== token) return;
      if (!validNetworks(networks)) throw Error();
      if (networks.length > 1) node(adapter,'option','Choose an adapter…').value = '';
      for (const n of networks) node(adapter,'option',`${n.interface} · ${n.localIp}`).value = n.choice;
      if (networks.some(n => n.choice === previousChoice)) adapter.value = previousChoice;
      function select() {
        if (receiverRequest) return;
        if (selected && selected.choice !== adapter.value) endMacVisit();
        skip?.remove(); skip = null; status.textContent = '';
        selected = networks.find(n => n.choice === adapter.value);
        next.disabled = !selected;
      }
      adapter.disabled = false; adapter.addEventListener('change', select); select(); status.textContent = '';
      button(actions,'Refresh adapters', () => { endMacVisit(); inventory = null; adapterPage(adapter.value); });
    } catch {
      if (step !== token) return;
      status.textContent = methods.includes('ap') ? (macHost ? 'No Wi-Fi sender is available. Connect your Mac to Wi-Fi and retry, or use AP setup.' : 'No Wi-Fi sender is available. Check this PC’s Wi-Fi connection and retry, or use AP setup for the target 2.4 GHz network.') : 'No Wi-Fi sender is available. Connect your Mac to Wi-Fi, then choose Retry.';
      button(actions,'Retry', () => { inventory = null; adapterPage(previousChoice); });
    }
  }
  function uncertain() {
    done('The send outcome is unknown. Check the device before restarting Lumatess for another attempt.');
  }
  function accept(data) {
    if (typeof data.id !== 'string' || !data.id || (job && data.id !== job.id) || !Object.hasOwn(stateText,data.state)) throw Error('Invalid status.');
    if (['completed','completion-unconfirmed'].includes(data.state) && (method !== 'smart' || !validIp(data.ip))) throw Error('Invalid completion result.');
    if (data.state.startsWith('ap-') && method !== 'ap') throw Error('Invalid AP result.');
    const completed = data.state === 'completed' || data.state === 'ap-completed';
    if (job?.localStatusUnknown) resumeAP = null; // A fresh status supersedes the cached uncertainty.
    job = {id:data.id, state:data.state, ip:validIp(data.ip) ? data.ip : null,
      saved:completed && typeof data.saved === 'boolean' ? data.saved : undefined};
    notifySave();
  }
  function notifySave() {
    if (job.saved && notifiedSaveId !== job.id) {
      notifiedSaveId = job.id;
      window.dispatchEvent(new CustomEvent('lumatess:setup-saved'));
    }
  }
  async function start(payload) {
    endMacVisit();
    resumeAP = null; purpleAttempted = choiceAttempted = false; busy = true; screen(titles[method]); status.textContent = 'Requesting send. Do not resend.';
    try {
      const pending = api('setup/start',payload);
      delete payload.password; delete payload.ssid;
      accept(await pending);
      remaining = method === 'ap' ? 130 : 45;
      deadline = Date.now() + (method === 'ap' ? 195000 : 90000);
      result();
    } catch (error) {
      if ([400,422].includes(error.status)) {
        inventory = null;
        prepare(); status.textContent = 'Lumatess rejected the setup request. Check the network and re-enter the details.';
      } else { unknownStart = true; uncertain(); }
    }
    finally { busy = false; }
  }
  function done(message) {
    screen(titles[method]);
    status.textContent = message;
    if (method === 'smart' && ['completed','completion-unconfirmed'].includes(job?.state)) node(main,'p',`Tittle address: ${job.ip}`);
    else if (method === 'ap' && winAPPrepare) node(main,'p','If the Tittle is still blinking purple, stay on Tittle-AP. Do not resend Wi-Fi details based on this result.');
    else node(main,'p',method === 'ap' ? 'Rejoin your home Wi-Fi.' : 'Lumatess has not confirmed that the device joined your network.');
    if (method === 'smart' && job?.state === 'completed') {
      node(main,'p','The Tittle usually goes dark after Smart setup finishes. This is normal.');
      savedNotice();
    }
    button(actions,'Done',close,'primary');
  }
  function savedNotice() {
    if (job.saved === true) node(main,'p','Added to Saved devices. Select it when you want to control it.');
    else if (job.saved === false) node(main,'p',method === 'ap' ? 'The Tittle was found, but it could not be saved.' : 'Setup finished, but the Tittle could not be saved. On your home Wi-Fi, use Discover or Probe and select to add it.');
  }
  // Find is the only repeatable AP handoff operation. Keep the same request if
  // this job is reopened while a search is in flight; each view owns its render.
  function findAP(target) {
    return target.pendingFind ??= api('setup/ap-find',{id:target.id})
      .finally(() => { delete target.pendingFind; });
  }
  function handoff() {
    const target = resumeAP = job;
    screen(titles.ap);
    const token = step, current = () => step === token && job === target;
    const receipt = winAPPrepare && ({'ap-completed':'The Tittle acknowledged the finish command.',
      'ap-finish-unconfirmed':'No completion reply was confirmed. The finish command may have reached the Tittle ; it will not be repeated.'})[target.state];
    node(main,'p',receipt || stateText[target.state]);
    // A FIN receipt is not an observation of the light, or proof of home reachability.
    if (winAPPrepare && !target.homeSearch) {
      node(main,'p','Check the Tittle. Stay on Tittle-AP while it is blinking purple.');
      node(main,'p','You can close this check and resume it later in this window. If you are already back on home Wi-Fi, you can search there instead without repeating setup.');
      const stillPurple = () => {
        if (!current()) return;
        target.purpleBlinking = true;
        status.textContent = target.state === 'ap-not-sent'
          ? 'Still blinking purple. Stay on Tittle-AP; there is no finish reply to wait for. To check whether the Tittle joined anyway, reconnect to home Wi-Fi and choose Search home Wi-Fi instead.'
          : 'Still blinking purple. Stay on Tittle-AP and check the Tittle again. Do not resend Wi-Fi details or the finish command.';
      };
      if (target.purpleBlinking) stillPurple();
      function proceed(stopped) { if (current()) { if (stopped) target.purpleBlinking = false; target.homeSearch = true; handoff(); } }
      button(actions,'Still blinking purple',stillPurple);
      button(actions,'Purple stopped',() => proceed(true),'primary');
      button(actions,'Search home Wi-Fi instead',() => proceed(false));
      button(actions,'Close',close);
      return;
    }
    if (winAPPrepare) node(main,'p','Reconnect to the home Wi-Fi you entered. Lumatess will search there without repeating setup.');
    else node(main,'p',target.state==='ap-completed' ? 'Once the purple light is off, rejoin your home Wi-Fi on this computer. Lumatess will look for your Tittle there.' : 'Rejoin your home Wi-Fi on this computer. Lumatess will look for the device even if it is still blinking purple.');
    const closeButton = button(actions,'Close',close);
    let tries = 0;
    const until = Date.now() + 90000;

    function retry(message) {
      status.textContent = message;
      button(actions,'Search again',() => { if (current()) handoff(); },'primary');
      if (winAPPrepare) button(actions,'Check setup light',() => { if (current()) { target.homeSearch = false; handoff(); } });
    }
    function found(data) {
      resumeAP = null; actions.replaceChildren();
      status.textContent = 'Tittle found on your home Wi-Fi.';
      if (typeof data.saved === 'boolean') target.saved = data.saved;
      notifySave(); savedNotice();
      button(actions,'Done',close,'primary');
    }
    function offerChoices(choices) {
      const select = field('Choose your Tittle ','select');
      node(select,'option','Select a Tittle …').value = '';
      for (const item of choices) node(select,'option',item.name).value = item.choice;
      const use = button(actions,'Use selected Tittle ',async () => {
        if (!current() || choiceAttempted || !choices.some(c => c.choice === select.value)) return;
        const choice = select.value;
        choiceAttempted = busy = true;
        select.removeEventListener('change',changed); select.parentElement.remove();
        actions.replaceChildren(); status.textContent = 'Checking the selected Tittle …';
        try {
          const data = await api('setup/ap-choose',{id:target.id,choice});
          if (!current()) return;
          if (data.found === true) return found(data);
          // The server consumed this choice but explicitly did not save it. A new
          // search may offer fresh tokens; never retry this token or an unknown outcome.
          if (data.found === false) choiceAttempted = false;
        } catch { /* A lost response is not permission to repeat a choice. */ }
        finally { busy = false; }
        if (current()) { actions.append(closeButton); retry('Could not confirm the selected Tittle . You can search again without repeating Wi-Fi setup.'); }
      },'primary');
      function changed() { use.disabled = !choices.some(c => c.choice === select.value); }
      select.addEventListener('change',changed); changed();
    }
    async function search() {
      if (!current()) return;
      if (++tries > 30 || Date.now() >= until) return retry('Still waiting for home Wi-Fi. Reconnect, then search again.');
      try {
        const data = await findAP(target);
        if (!current()) return;
        if (data.networkReady === false) {
          status.textContent = 'Waiting for this computer to reconnect to home Wi-Fi…';
          timer = setTimeout(search,2000); return;
        }
        if (data.networkReady !== true || typeof data.found !== 'boolean') throw Error();
        if (data.found) return found(data);
        const choices = data.choices;
        if (!Array.isArray(choices) || choices.some(c => !c || typeof c.name !== 'string' || !c.name.trim() || typeof c.choice !== 'string' || !c.choice) ||
            new Set(choices.map(c => c.choice)).size !== choices.length) throw Error();
        if (data.ambiguous === true) node(main,'p','Some Tittle\'s have the same name and cannot be distinguished. Leave only your Tittle connected, then search again.');
        if (choiceAttempted) return retry('The selection has already been submitted. You can search again.');
        if (choices.length) {
          status.textContent = 'Select the Tittle you recognize.';
          offerChoices(choices);
          if (data.ambiguous === true) button(actions,'Search again',() => { if (current() && !busy) handoff(); });
        } else retry(data.ambiguous === true ? 'No unique Tittle to select.' : 'No Tittle found on home Wi-Fi.');
      } catch { if (current()) retry('Could not search for the Tittle. Check your home Wi-Fi, then search again.'); }
    }
    status.textContent = 'Looking for your Tittle…';
    void search();
  }
  function result() {
    if (job.localStatusUnknown) {
      resumeAP = job;
      screen(titles.ap);
      const token = step;
      status.textContent = 'The setup outcome is unknown. Stay on Tittle-AP while the Tittle is blinking purple.';
      node(main,'p','Check the existing setup status without sending Wi-Fi details or the finish command again.');
      button(actions,'Check setup status',() => { if (step === token) resumePoll(); },'primary');
      button(actions,'Close',close);
      return;
    }
    if (method === 'ap' && ['ap-completed','ap-finish-unconfirmed','ap-not-sent','sent','ap-unconfirmed','reported'].includes(job.state)) return handoff();
    if (!active()) return done(job.state === 'reported' && job.ip
      ? `The device reported ${job.ip}.` : stateText[job.state]);
    screen(titles[method]);
    status.textContent = method === 'ap' ? (macHost ? 'Keep this Mac on Tittle-AP while setup is running.' : 'Stay connected to Tittle-AP while setup is running.') : stateText.sending;
    if (job.state === 'ap-await-purple') {
      const token = step;
      node(main,'p',stateText[job.state] + ' Stay on Tittle-AP so the Tittle can still report.');
      if (purpleAttempted) status.textContent = 'Waiting for setup status. The finish command will not be repeated.';
      else {
        button(actions,'Yes, finish setup',() => {
          if (step !== token || busy || purpleAttempted) return;
          purpleAttempted = true;
          // A lost reply may follow a successful write. Status is authoritative.
          purplePending = api('setup/ap-purple',{id:job.id,confirmed:true})
            .catch(() => {}).finally(() => { purplePending = null; });
          resumePoll();
        },'primary');
        button(actions,'Not yet', () => {
          if (step === token) status.textContent = 'Still waiting. Choose Yes only if the Tittle is blinking purple.';
        });
      }
    }
    button(actions,'Cancel setup',cancelJob);
    button(actions,'Close',close);
    schedule();
  }
  function resumePoll() {
    screen(titles[method]);
    const token = step;
    status.textContent = purplePending ? 'Requesting setup completion. Do not resend.' : 'Reading setup status…';
    if (method === 'ap') { if (active()) button(actions,'Cancel setup',cancelJob); button(actions,'Close',close); }
    if (purplePending) void purplePending.then(() => { if (token === step) void poll(token,true); });
    else void poll(token,true);
  }
  // Only read local status while the transport is active.
  function schedule() {
    if (remaining <= 0 || Date.now() >= deadline) return unknownOutcome();
    const token = step;
    timer = setTimeout(() => { if (token === step) void poll(token); },1500);
  }
  function unknownOutcome() {
    job.state = 'unverified';
    job.localStatusUnknown = method === 'ap' && winAPPrepare;
    result();
  }
  async function poll(token, reopening = false) {
    const previous = job.state;
    --remaining;
    const read = statusRead = new AbortController();
    try {
      const data = await api(`setup/status?id=${encodeURIComponent(job.id)}`,undefined,read.signal);
      if (step !== token) return;
      accept(data);
      if (active() && previous === job.state && !reopening) schedule(); else result();
    } catch { if (step === token) unknownOutcome(); }
    finally { if (statusRead === read) statusRead = null; }
  }
  async function cancelJob() {
    if (busy || !active()) return;
    busy = true; screen(titles[method]); status.textContent = 'Requesting cancellation…';
    try {
      if (purplePending) await purplePending;
      const data = await api('setup/cancel',{id:job.id});
      if (data.state) accept(data);
      else if (data.ok === true && (!data.id || data.id === job.id)) job.state = 'cancelled';
      else throw Error('Unconfirmed cancellation.');
      result();
    } catch { unknownOutcome(); }
    finally { busy = false; }
  }
  dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
  window.addEventListener('pagehide', () => { clearFields(); if (dialog.open && !busy) close(); });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once:true});
else void mount();
