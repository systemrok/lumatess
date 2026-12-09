// A blank password field means leave the key alone, never a masked placeholder to send back.
export function settingsPayload(url, model, key, clear) {
  const payload = {url:url.trim(), model:model.trim()};
  if (clear || key) payload.key = clear ? '' : key;
  return payload;
}

export function mountSettings(root, onChanged) {
  const el = id => root.querySelector(`#${id}`);
  const url = el('provider-url'), model = el('provider-id'), key = el('provider-key'), clear = el('clear-key');
  const status = el('settings-status'), fields = el('provider-fields');
  const form = el('model-settings-form'), test = el('provider-test'), testStatus = el('provider-test-status');
  let busy = false, editable = false, testing = false, version = 0;
  const load=el('provider-load'), choices=el('provider-models'), list=el('provider-model-list'), manual=el('provider-manual'), lookupStatus=el('models-status');
  let lookupVersion=0, listing=false;
  function manualEntry() {manual.hidden=false;model.disabled=false;list.hidden=true;choices.disabled=true;choices.required=false;}
  function resetLookup() {lookupVersion++;lookupStatus.textContent='';manualEntry();}
  function invalidateTest() { version++; testStatus.textContent = ''; }
  function forgetInput() { key.value = ''; clear.checked = false; key.disabled = false; }
  function fill(config) {
    if (typeof config.url !== 'string' || typeof config.model !== 'string' || typeof config.hasKey !== 'boolean' || typeof config.editable !== 'boolean') throw Error('The server returned incomplete settings.');
    url.value = config.url; model.value = config.model; forgetInput(); editable = config.editable;
    el('clear-key-row').hidden = !config.hasKey;
    el('key-status').textContent = config.hasKey ? 'A key is configured. Leave this blank to keep it for the same endpoint.' : 'No API key configured. Keyless providers are supported.';
  }
  async function request(payload) {
    const options = {cache:'no-store',credentials:'same-origin',redirect:'error'};
    if (payload !== undefined) Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const res = await fetch('api/studio/settings',options);
    const result = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 403) { editable = false; throw Error(result?.error || 'Model settings are not enabled for this address.'); }
      throw Error(result?.error || `Settings request failed (HTTP ${res.status}).`);
    }
    return result;
  }
  async function run(payload, message) {
    if (busy) return;
    invalidateTest();resetLookup();
    busy = true; fields.disabled = true; status.textContent = payload ? 'Saving configuration…' : 'Loading configuration…';
    try {
      fill(await request(payload));
      status.textContent = !editable ? 'Configuration is managed on the server.' : message;
      if (payload) await onChanged();
    } catch (err) { status.textContent = err.message; }
    finally { busy=false; fields.disabled=!editable; }
  }
  form.oninput = e => {
    invalidateTest();
    if (e?.target===url || e?.target===key) resetLookup(); else lookupVersion++;
  };
  choices.onchange=()=>{
    invalidateTest(); lookupVersion++;
    if(choices.value==='__manual__'){manualEntry();model.focus();}
    else model.value=choices.value;
  };
  load.onclick=async()=>{
    if (!editable || busy || testing || listing || !url.reportValidity()) return;
    invalidateTest();const started=++lookupVersion;
    const {model:unused,...payload}=settingsPayload(url.value,'',key.value,clear.checked);
    listing=true;load.disabled=true;test.disabled=true;lookupStatus.textContent='Loading models…';
    try {
      const res=await fetch('api/studio/model/list',{method:'POST',cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(15_000),headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      if(!res.ok) {
        if(res.status===400 && started===lookupVersion) {
          const diagnostic=await res.json();
          if(started===lookupVersion) {manualEntry();lookupStatus.textContent=diagnostic.error || 'Invalid provider settings.';}
          return;
        }
        throw Error();
      }
      const {models}=await res.json(); if(started!==lookupVersion) return;
      if(!Array.isArray(models) || !models.every(id=>typeof id==='string' && id)) throw Error();
      manualEntry();
      if(!models.length){lookupStatus.textContent='No models returned. Enter a model ID manually.';return;}
      if(models.length===1){model.value=models[0];lookupStatus.textContent='One model found and selected.';return;}
      choices.replaceChildren(new Option('Choose a model…',''),...models.map(id=>new Option(id,id)),new Option('Enter an ID manually…','__manual__'));
      choices.value=models.includes(model.value)?model.value:'';model.value=choices.value;
      list.hidden=false;choices.disabled=false;choices.required=true;manual.hidden=true;model.disabled=true;
      lookupStatus.textContent=`${models.length} models available.`;
    } catch { if(started===lookupVersion) {manualEntry();lookupStatus.textContent='Could not load models. Check the API path (usually /v1) and key, or enter a model ID manually.';} }
    finally {listing=false;load.disabled=false;test.disabled=testing;if(started!==lookupVersion && lookupStatus.textContent==='Loading models…') lookupStatus.textContent='';}
  };
  clear.onchange = () => { resetLookup(); invalidateTest(); key.disabled = clear.checked; if (clear.checked) key.value=''; };
  test.onclick = async () => {
    if (!editable || busy || testing || listing || !form.reportValidity()) return;
    const started = version;
    testing = true; test.disabled = true; testStatus.textContent = 'Testing connection…';
    let message = 'Model test failed. Check the URL, model ID and API key.';
    try {
      const res = await fetch('api/studio/model/test', { method:'POST', cache:'no-store', credentials:'same-origin',
        redirect:'error', signal:AbortSignal.timeout(15_000), headers:{'Content-Type':'application/json'},
        body:JSON.stringify(settingsPayload(url.value,model.value,key.value,clear.checked)) });
      if (res.ok && (await res.json()).ok === true) message = 'Connection succeeded. Settings were not saved.';
      else if (res.status === 403) message = 'Model settings are not enabled for this address.';
      else if (res.status === 409) message = 'A model test is already running.';
      else if (res.status === 504) message = 'Model test timed out.';
    } catch (err) { if (err.name === 'TimeoutError') message = 'Model test timed out.'; }
    finally {
      testing = false; test.disabled = false;
      if (started === version) testStatus.textContent = message;
    }
  };
  form.onsubmit = e => {
    e.preventDefault(); if (!editable || busy) return;
    const payload=settingsPayload(url.value,model.value,key.value,clear.checked); key.value='';
    void run(payload,'Settings saved. Return to Create to try a revision.');
  };
  el('provider-reset').onclick = () => {
    if (!editable || busy || !window.confirm('Restore the server defaults and remove the saved configuration and key?')) return;
    forgetInput(); void run({reset:true},'Server defaults restored.');
  };
  return {show() { return run(undefined,''); },hide() { invalidateTest(); resetLookup(); forgetInput(); }};
}
