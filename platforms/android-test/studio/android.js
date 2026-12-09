// HTTPS uses same-origin fetch. Private HTTP uses the limited pinned JSON bridge.
// Only the offline origin receives the native device bridge.
(() => {
  // Module graph failures fire on the entry script; keep the unmounted UI inert.
  window.addEventListener('error', event=>{
    if(event.target?.getAttribute?.('src')!=='studio.js')return;
    const loading=document.getElementById('studio-loading');
    if(loading)loading.textContent='Could not load Lumatess. Reopen the app to try again.';
  },true);
  let serverHealth='Contacting Lumatess server…';
  const local = location.origin === 'https://offline.lumatess.invalid';
  const savedKey='tittleSavedDevices', prefKey='lumatess.studio.current-device.v1';
  const bridge=window.AndroidStudio, fetchStatic=window.fetch.bind(window);
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  const readRows=()=>{const rows=JSON.parse(localStorage.getItem(savedKey)||'[]');if(!Array.isArray(rows))throw Error('Invalid saved device list.');return rows;};
  const mac=d=>typeof d.macAddress==='string' && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(d.macAddress) && d.macAddress!=='00:00:00:00:00:00' && !(parseInt(d.macAddress,16)&1) ? d.macAddress.toLowerCase() : '';
  function saved(method,b){
    let rows=readRows();
    if(method==='DELETE') rows=rows.filter(r=>r.ipAddress!==b.ipAddress);
    else if(method==='PATCH') {const r=rows.find(r=>r.ipAddress===b.ipAddress);if(!r || !b.name?.trim())throw Error('Device or name missing.');r.name=b.name.trim();r.customName=true;}
    else if(method==='POST') {
      const d=b.device||b, same=rows.find(r=>mac(d)&&mac(r)===mac(d)) || rows.find(r=>r.ipAddress===d.ipAddress && (!mac(d)||!mac(r)));
      const entry={...same,...d, name:same?.customName?same.name:d.name||same?.name||'Tittle',customName:!!(same?.customName||d.customName),macAddress:mac(d)||mac(same||{}),firmwareVersionLabel:d.firmwareVersionLabel==='unknown'?same?.firmwareVersionLabel:d.firmwareVersionLabel};
      delete entry.modeSelection; // Ephemeral probe authority must never be restored from saved devices.
      rows=[entry,...rows.filter(r=>r!==same && r.ipAddress!==d.ipAddress)].slice(0,512);
    } else if(method!=='GET')throw Error('Unsupported saved device operation.');
    if(method!=='GET')localStorage.setItem(savedKey,JSON.stringify(rows));
    return {tittles:rows};
  }
  if(local){
    if(typeof bridge?.request==='function')document.documentElement.dataset.androidStandalone='true';
    // Import once; never alter the old Android preferences. A saved preference
    // does not establish the native session's verified target.
    if(bridge && !localStorage.getItem('android.prefsImported.v1')){
      const legacy=JSON.parse(bridge.legacy());const rows=readRows();
      for(const [ip,name] of Object.entries(legacy.names))if(!rows.some(r=>r.ipAddress===ip))rows.push({ipAddress:ip,name,customName:true,macAddress:''});
      localStorage.setItem(savedKey,JSON.stringify(rows));
      if(!localStorage.getItem(prefKey) && legacy.names[legacy.preferred])localStorage.setItem(prefKey,JSON.stringify({ip:legacy.preferred,name:legacy.names[legacy.preferred],macAddress:'',customName:true}));
      localStorage.setItem('android.prefsImported.v1','1');
    }
    const originals=new Set(['magnetic-sand','spiral-comet','prism-tide','neon-relay','snow-globe-at-midnight','pocket-loom','lighthouse-keeper']);
    let serial=0;const pending=new Map();
    let readTail=Promise.resolve(), probeIntent=null, control=null;
    window.addEventListener('hashchange',event=>{
      if(['#settings','#device'].includes(new URL(event.oldURL).hash) && location.hash!=='#settings'){probeIntent=null;bridge?.leaveSettings();}
    });
    window.androidReply=(id,result)=>{const resolve=pending.get(id);if(resolve){pending.delete(id);resolve(json(result,result.ok===false?(['clock_final_ack_missing','music_final_ack_missing'].includes(result.code)?504:409):200));}};
    const native=(op,body,signal)=>new Promise((resolve,reject)=>{
      const id=++serial;
      const abort=()=>{
        const sent=pending.delete(id);
        try{
          if(sent && op==='studio/weather/start')bridge.cancelWeather(id);
          if(sent && op==='studio/device/play' && body.originalSlug)bridge.request(id,'cancel-original','{}');
        }
        catch(e){reject(e);return;}
        reject(Error(op==='studio/weather/start'?'Weather selection changed.':op==='studio/device/play'?'Animation selection changed.':'Device check timed out.'));
      };
      if(signal?.aborted){abort();return;}
      signal?.addEventListener('abort',abort,{once:true});
      pending.set(id,response=>{signal?.removeEventListener('abort',abort);resolve(response);});
      try{bridge.request(id,op,JSON.stringify(body));}
      catch(e){pending.delete(id);signal?.removeEventListener('abort',abort);reject(e);}
    });
    // Native operations are single-flight. Keep Settings adapter reads and
    // selection probes from rejecting each other on launch. Never queue commands.
    const inventoryRead=(op,b,signal)=>{
      const intent=op==='probe' ? (probeIntent={ip:b.ip}) : null;
      if(intent)control=null;
      const changed=()=>json({ok:false,error:'Selection changed.'},409);
      const next=readTail.then(async()=>{
        if(intent && intent!==probeIntent)return changed();
        const response=await native(op,b,signal);
        if(intent && response.ok){
          if(intent!==probeIntent)return changed();
          const result=await response.clone().json();
          if(intent!==probeIntent || signal?.aborted)return changed();
          if(result.device?.ipAddress===intent.ip && typeof result.controlSelection==='string' && result.controlSelection.trim())control={ip:intent.ip,selection:result.controlSelection};
        }
        return response;
      });
      readTail=next.catch(()=>{});return next;
    };
    window.fetch=async (url,options={})=>{
      const u=new URL(url,location.href);if(u.origin!==location.origin)throw Error('External requests blocked in standalone mode.');
      if(!u.pathname.startsWith('/api/'))return fetchStatic(url,options);
      const op=u.pathname.slice(5),method=options.method||'GET';
      const outcomeKey=['off','light'].includes(op)?'lightOutcome':op==='studio/device/play'?'factoryOutcome':null;
      let phase='not-sent';
      try{
        const b=JSON.parse(options.body||'{}');
        if(op==='saved-tittles'){const result=saved(method,b);if(method==='DELETE'){if(probeIntent?.ip===b.ipAddress)probeIntent=null;if(control?.ip===b.ipAddress)control=null;bridge?.forget(b.ipAddress);}return json(result);}
        // The bridge receives typed fields, never a caller-selected URL or an open-ended query.
        if(op.startsWith('studio/weather/')){
          const keys=op==='studio/weather/current'?['id']:op==='studio/weather/cities'?['q','start']:[];
          if(u.hash || [...u.searchParams.keys()].some(k=>!keys.includes(k) || u.searchParams.getAll(k).length!==1))throw Error('Invalid Weather query.');
          if(op==='studio/weather/start' && (!b || typeof b.ip!=='string' || typeof b.selection!=='string' ||
              !Number.isSafeInteger(b.cityId) || !Number.isInteger(b.brightness) || !['C','F'].includes(b.unit) ||
              Object.keys(b).some(k=>!['ip','selection','cityId','brightness','unit'].includes(k))))throw Error('Invalid Weather request.');
        }
        if(method==='GET' && op==='studio/weather/cities'){
          const q=u.searchParams.get('q') ?? '',start=u.searchParams.get('start') ?? '0';
          if(q.length>120 || !/^(?:0|[1-9]\d*)$/.test(start) || !Number.isSafeInteger(Number(start)))throw Error('Invalid Weather search.');
          return await native(op,{q,start:Number(start)},options.signal);
        }
        if(method==='GET' && op==='studio/weather/current'){
          const id=u.searchParams.get('id');
          if(!/^[1-9]\d*$/.test(id) || Number(id)>0xffffffff)throw Error('Invalid Weather city ID.');
          return await native(op,{id:Number(id)},options.signal);
        }
        if(op==='studio/modes' && method==='GET')return json({policy:'bundled',presets:JSON.parse(bridge.modeCatalog())});
        if(op==='studio/device/play'){
          // Callers choose exactly one catalog item. Only this adapter supplies target proof.
          if(method!=='POST' || u.search || u.hash || !b || typeof b!=='object' || Array.isArray(b) ||
              Object.keys(b).some(k=>!['ip','id','originalSlug','brightness','cacheOnly'].includes(k)) ||
              ('id' in b)===('originalSlug' in b) ||
              ('id' in b ? !Number.isSafeInteger(b.id) || b.id<0 || b.id>0x7fffffff : !originals.has(b.originalSlug)) ||
              ('brightness' in b && (!Number.isInteger(b.brightness) || b.brightness<0 || b.brightness>255)) ||
              ('cacheOnly' in b && b.cacheOnly!==true))throw Error('Invalid gallery selection. Nothing sent.');
        }
        if(method==='POST' && ['light','off','studio/device/play'].includes(op)){
          if(!control || control.ip!==b.ip)throw Error('Probe and select the device again. Nothing sent.');
          b.selection=control.selection;
          const expected=mac(readRows().find(r=>r.ipAddress===b.ip)||{});if(expected)b.expectedMac=expected;
        }
        if((method==='GET' && op==='interfaces') || (method==='POST' && op==='probe'))return await inventoryRead(op,b,options.signal);
        if(method==='POST' && ['scan','light','off','studio/modes/start','studio/weather/start','studio/device/play'].includes(op)){
          phase='unknown'; // A bridge exception is not a socket receipt.
          return await native(op,b,op==='studio/weather/start' || (op==='studio/device/play' && b.originalSlug) ? options.signal : undefined);
        }
        throw Error('This operation requires an enabled private Lumatess server. Nothing sent.');
      }catch(e){return json({ok:false,error:e.message,...(outcomeKey?{[outcomeKey]:phase}:{})},409);}
    };
  }
  if(!local){
    let serverFetch=fetchStatic;const lan=window.LumatessLanServer,serverName=lan?lan.authority():location.host;
    if(lan){
      let next=0;const waiting=new Map();
      window.lumatessLanReply=(id,status,data)=>{const done=waiting.get(id);if(done){waiting.delete(id);done(json(data,status));}};
      serverFetch=(url,opts={})=>{
        const u=new URL(url,location.href),prefix=new URL('api/',location.href).href;
        if(!u.href.startsWith(prefix))return fetchStatic(url,opts);
        return new Promise((resolve,reject)=>{const id=++next;waiting.set(id,resolve);try{window.LumatessLanServer.request(id,opts.method||'GET',u.href.slice(prefix.length),opts.body||'');}catch(e){waiting.delete(id);reject(e);}});
      };
    }
    // Report the real capability read; don't invent a session from a rendered shell.
    const show=text=>{serverHealth=text;const e=document.getElementById('android-server-status');if(e)e.textContent=text;};
    window.fetch=async(url,opts)=>{
      if(url!=='api/studio/modes')return serverFetch(url,opts);
      try{const r=await serverFetch(url,opts);if(!r.ok || !Array.isArray((await r.clone().json()).presets))throw Error('Lumatess capability read refused');show('Connected to '+serverName);return r;}
      catch(e){show('Lumatess server unavailable at '+serverName+'. Check its base URL and permissions.');throw e;}
    };
  }
  window.addEventListener('DOMContentLoaded',async()=>{
    const open=document.getElementById('setup-help-open'), guide=document.getElementById('setup-help');
    const ap=document.getElementById('setup-ap-native');
    if(local && typeof bridge?.openApSetup==='function'){
      ap.hidden=false;ap.onclick=()=>{guide.close();bridge.openApSetup();};
    }
    open.onclick=()=>{guide.showModal();guide.scrollTop=0;};
    document.getElementById('setup-help-close').onclick=()=>guide.close();
    guide.addEventListener('close',()=>open.focus());
    if(!local){
      const host=document.getElementById('device'),card=document.createElement('article');card.className='tool-card';host.append(card);
      const health=document.createElement('p');health.id='android-server-status';health.setAttribute('role','status');health.className='hint';health.textContent=serverHealth;document.querySelector('.bar').after(health);
      if(window.LumatessLanServer || location.protocol==='http:'){card.textContent='For model settings, connect to this server over HTTPS.';return;}
      card.innerHTML='<h2>Model settings</h2><p>Settings belong to this Lumatess server.</p><button type="button">Open model settings</button>';
      const button=card.querySelector('button');button.onclick=async()=>{button.disabled=true;
        try{const r=await fetchStatic('model-form.html');if(!r.ok)throw Error('Model form unavailable.');const form=document.createElement('div');form.innerHTML=await r.text();const {mountSettings}=await import('./studio-settings.js');
          if(location.hash!=='#settings'){button.disabled=false;return;}
          card.append(form);const settings=mountSettings(form,()=>{});button.hidden=true;
          const leave=()=>{if(location.hash!=='#settings'){settings.hide();form.remove();button.disabled=false;button.hidden=false;window.removeEventListener('hashchange',leave);}};
          window.addEventListener('hashchange',leave);await settings.show();
        }catch(e){card.append(document.createTextNode(e.message));button.disabled=false;}};
    }
  });
})();
