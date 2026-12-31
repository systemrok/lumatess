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
  // Only the fresh standalone return document. No native write or provisioning
  // API is exposed here: the host calls once, then reads only the outcome.
  const setupReturn=local && location.pathname==='/studio.html' && location.search==='?setupReturn=1';
  let setupState='loading', setupPeer=null, setupPolicy=null, setupSaveClaimed=false;
  const savedKey='tittleSavedDevices', prefKey='lumatess.studio.current-device.v1';
  const bridge=window.AndroidStudio, fetchStatic=window.fetch.bind(window);
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  const allowReplyBytes=false; // The non-RC package projection sets this to false.
  const probeReplyHeader=opts=>allowReplyBytes && opts.headers && new Headers(opts.headers).get('X-Lumatess-Probe-Reply')==='1';
  const placeholder=ip=>`Tittle @ ${ip}`;
  function readRows(){
    const rows=JSON.parse(localStorage.getItem(savedKey)||'[]');
    if(!Array.isArray(rows))throw Error('Invalid saved device list.');
    for(const row of rows){
      if(row.customName)row.name=placeholder(row.ipAddress);
      delete row.customName;
    }
    return rows;
  }
  const mac=d=>typeof d.macAddress==='string' && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(d.macAddress) && d.macAddress!=='00:00:00:00:00:00' && !(parseInt(d.macAddress,16)&1) ? d.macAddress.toLowerCase() : '';
  function validRename(b){
    return b && Object.keys(b).length===3 && typeof b.ip==='string' &&
      typeof b.expectedMac==='string' && !!b.expectedMac && mac({macAddress:b.expectedMac})===b.expectedMac &&
      typeof b.name==='string' && b.name.length>=1 && b.name.length<=20 && !/[^\x20-\x7e]/.test(b.name) && b.name.trim()===b.name;
  }
  function saved(method,b,signal){
    let rows=readRows();
    if(setupState==='pending' && method!=='GET'){
      // Refuse a second attempt even if the first write or readback failed.
      if(setupSaveClaimed || method!=='POST' || !signal || signal.aborted)throw Error('Save unavailable.');
      setupSaveClaimed=true;
      const record=setupPolicy.inventoryRecord(setupPeer);
      if(Object.keys(b).length!==Object.keys(record).length || Object.keys(record).some(k=>b[k]!==record[k]))
        throw Error('Unexpected saved device.');
      // Re-read unmerged rows at the write boundary, not a previous GET or
      // alias-normalized cache. Never inherit tokens or arbitrary prior fields.
      const current=JSON.parse(localStorage.getItem(savedKey)||'[]');
      const state=setupPolicy.inventoryState(setupPeer,current,'android');
      if(state==='saved')return {tittles:current};
      rows=setupPolicy.cacheUpdate(setupPeer,current,'android');
      if(!rows)throw Error('Conflicting saved devices.');
      const encoded=JSON.stringify(rows);
      localStorage.setItem(savedKey,encoded);
      if(localStorage.getItem(savedKey)!==encoded)throw Error('Save not confirmed.');
      return {tittles:rows};
    }
    if(method==='DELETE') rows=rows.filter(r=>r.ipAddress!==b.ipAddress);
    else if(method==='POST') {
      const d=b.device||b;
      const same=rows.find(r=>mac(d)&&mac(r)===mac(d)) || rows.find(r=>r.ipAddress===d.ipAddress && (!mac(d)||!mac(r)));
      const previous=same && same.name!==placeholder(same.ipAddress) && same.name;
      const name=(!d.customName && d.name)||previous||placeholder(d.ipAddress);
      const entry={...same,...d,name,macAddress:mac(d)||mac(same||{}),firmwareVersionLabel:d.firmwareVersionLabel==='unknown'?same?.firmwareVersionLabel:d.firmwareVersionLabel};
      delete entry.customName;
      delete entry.modeSelection; // Ephemeral probe authority must never be restored from saved devices.
      rows=rows.filter(r=>r===same || r.ipAddress!==d.ipAddress);
      if(same) rows[rows.indexOf(same)]=entry;
      else {rows=rows.slice(0,511);rows.push(entry);}
    } else if(method!=='GET')throw Error('Unsupported saved device operation.');
    if(method!=='GET'){
      localStorage.setItem(savedKey,JSON.stringify(rows));
    }
    return {tittles:rows};
  }
  // OriginalSlots.BASE + LANES, including the three retired lanes. Only a
  // consistency check: a lane never establishes assignment or a probe title.
  const originals=new Map([
    ['magnetic-sand',0x4c4f0001],['spiral-comet',0x4c4f0002],['prism-tide',0x4c4f0003],['neon-relay',0x4c4f0004],
    ['snow-globe-at-midnight',0x4c4f0005],['pocket-loom',0x4c4f0009],['lighthouse-keeper',0x4c4f000a],['droplight',0x4c4f000b]
  ]);
  // Keep the bridge envelope out of control JSON, even on a failure after assignment.
  function publishPlayback(response,op,metadata){
    if(!metadata || typeof metadata!=='object' || Array.isArray(metadata))return;
    const {kind,id,version,probe,originalSlug,outcome}=metadata;
    if(!['Animation','Clock','Music'].includes(kind) || !Number.isInteger(id) || id<0 || id>0xffffffff ||
       !Number.isInteger(version) || version<0 || version>255)return;
    const record={kind,id,version};
    if(op==='probe'){
      if(probe!==true || !response.ok)return;
      record.probe=true;
    }else{
      if(probe!==undefined || op!==(kind==='Animation'?'studio/device/play':'studio/modes/start'))return;
      if(response.ok && ['uploaded',kind==='Animation'?'selected-cached':'mode-ack'].includes(outcome))record.outcome=outcome;
    }
    if(originalSlug!==undefined){
      // Hosted allocations may use another bank. Standalone always uses OriginalSlots.
      if(kind==='Animation' && version>0 && id>0 && originals.has(originalSlug) && (!local || originals.get(originalSlug)===id))
        record.originalSlug=originalSlug;
      else if(!probe)return;
    }
    Object.defineProperty(response,'logPlayback',{value:Object.freeze(record)});
  }
  if(local){
    if(typeof bridge?.request==='function')document.documentElement.dataset.androidStandalone='true';
    if(setupReturn && bridge && typeof bridge.request==='function' && window.top===window && !window.LumatessLanServer){
      document.documentElement.dataset.androidSetupPending='true';
      const invalidate=reason=>{
        // After readback, storage or document changes can still revoke the
        // native receipt. The page cannot request a recovery light.
        if(setupState==='recovered'){
          setupState='stale';bridge.request(0,'cancel-setup','{}');return;
        }
        if(!['loading','ready','pending'].includes(setupState))return;
        setupState='stale';window.lumatessCancelSetup?.(reason);
      };
      import('./studio-completion.js').then(policy=>{setupPolicy=policy;},()=>invalidate('handoff-error'));
      window.addEventListener('storage',e=>{if(e.key===null || e.key===prefKey || e.key===savedKey)invalidate('handoff-preference');});
      window.addEventListener('pagehide',()=>invalidate('handoff-hidden'));
      window.addEventListener('hashchange',()=>invalidate('handoff-route'));
      document.addEventListener('visibilitychange',()=>{if(document.hidden)invalidate('handoff-hidden');});
      window.lumatessAndroidSetup=(device,recovery=false)=>{
        if(document.hidden || location.hash || location.search!=='?setupReturn=1')invalidate('handoff-view');
        if(setupState==='loading' && document.readyState==='complete' && !document.getElementById('studio-loading') &&
            setupPolicy && typeof window.lumatessBeginSetup==='function' &&
            typeof window.lumatessCompleteSetup==='function')setupState='ready';
        if(device && setupState==='ready'){
          setupState='pending';setupPeer=Object.freeze(device);
          try {
            if(window.lumatessBeginSetup()!=='ok'){invalidate('handoff-busy');return setupState;}
            Promise.resolve(recovery===true ? window.lumatessCompleteSetup(device,true) : window.lumatessCompleteSetup(device)).then(status=>{
              if(setupState==='pending')setupState=typeof status==='string'?status:'stale';
            },()=>invalidate('handoff-error'));
          }catch{invalidate('handoff-error');}
        }
        return setupState;
      };
    }
    // Import once; never alter the old Android preferences. A saved preference
    // does not establish the native session's verified target.
    if(!setupReturn && bridge && !localStorage.getItem('android.prefsImported.v1')){
      const legacy=JSON.parse(bridge.legacy());const rows=readRows();
      // Legacy preferences identify addresses, not device-reported names.
      for(const ip of Object.keys(legacy.names))if(!rows.some(r=>r.ipAddress===ip))rows.push({ipAddress:ip,name:placeholder(ip),macAddress:''});
      localStorage.setItem(savedKey,JSON.stringify(rows));
      const preferred=rows.find(r=>r.ipAddress===legacy.preferred);
      if(!localStorage.getItem(prefKey) && preferred && Object.hasOwn(legacy.names,legacy.preferred)){
        localStorage.setItem(prefKey,JSON.stringify({ip:preferred.ipAddress,name:preferred.name,macAddress:mac(preferred)}));
      }
      localStorage.setItem('android.prefsImported.v1','1');
    }
    let serial=0;const pending=new Map();
    let readTail=Promise.resolve(), probeIntent=null, control=null;
    window.addEventListener('hashchange',event=>{
      if(['#settings','#device'].includes(new URL(event.oldURL).hash) && location.hash!=='#settings'){probeIntent=null;bridge?.leaveSettings();}
    });
    // Fixed facts from a completed native operation only. Never pass the full reply
    // (which may contain addresses, selection proofs and raw bytes) to the viewer.
    const failureCodes=new Set(['weather_ack_unverified','weather_unavailable','idle_unverified',
      'clock_final_ack_missing','music_final_ack_missing','selection_changed']);
    const identityReasons=new Map([
      ['MISSING_PIN','No verified identity at selection'], ['IDENTITY_UNAVAILABLE','Identity unavailable'],
      ['IDENTITY_MISMATCH','Identity mismatch']
    ]);
    const idleReasons=new Map([...identityReasons,
      ['STATUS_TIMEOUT','Status check timed out'], ['STATUS_UNVERIFIED','Status not verified']
    ]);
    const originalPhases=new Map([['not-sent','Not sent'],['unknown','Send status unknown'],['sent-unverified','Sent; reply unverified']]);
    function nativeOutcome(op,r,body) {
      if (r.ok===false) {
        if (op==='studio/device/play' && body?.originalSlug && r.code==='cube_identity' && r.status===409 &&
            Object.hasOwn(r,'originalReason') && identityReasons.has(r.originalReason) && originalPhases.has(r.factoryOutcome))
          return originalPhases.get(r.factoryOutcome)+' | '+identityReasons.get(r.originalReason);
        if (op==='studio/modes/start' && r.code==='idle_unverified' && r.modeOutcome==='not-sent' &&
            Object.hasOwn(r,'idleReason') && idleReasons.has(r.idleReason)) return r.code+' | '+idleReasons.get(r.idleReason);
        if (failureCodes.has(r.code)) return r.code;
        if ([r.modeOutcome,r.lightOutcome,r.factoryOutcome].includes('not-sent')) return 'Not sent';
        return 'Native operation failed';
      }
      if (r.ok!==true) return;
      if (op==='studio/weather/start' && r.weatherAckVerified===true) return 'Weather acknowledgement verified';
      if (op==='studio/modes/start' && r.modeAckVerified===true) return 'Mode acknowledgement verified';
      if (op==='studio/modes/start' && r.uploadAckVerified===true) return 'Upload acknowledged';
      if ((op==='light' || op==='off') && r.lightOutcome==='acknowledged') return 'Lamp command acknowledged';
    }
    // The third bridge argument is request-local evidence, never part of the control JSON.
    const weatherReasons=new Set(['ok','dns','timeout','refused','offline','tls','connection','http','redirect',
      'oversize','invalid-json','invalid-data','wrong-city','cancelled','unknown-city','catalog','network']);
    function attachWeather(response,expected,metadata){
      if(!metadata || typeof metadata!=='object' || Array.isArray(metadata))return;
      const {id,city,ms,status,reason}=metadata;
      if(id!==expected || !Number.isInteger(id) || id<1 || id>0xffffffff || typeof city!=='string' ||
         city.length>160 || /[\p{C}\p{Zl}\p{Zp}|]/u.test(city) || !Number.isInteger(ms) || ms<0 || ms>3600000 ||
         !Number.isInteger(status) || (status!==0 && (status<100 || status>599)) || !weatherReasons.has(reason) ||
         (reason==='ok' && status!==200))return;
      Object.defineProperty(response,'logWeather',{value:Object.freeze({id,city,ms,status,reason})});
    }
    function attachPlayback(response,op,body,result,metadata){
      if(!metadata || typeof metadata!=='object' || Array.isArray(metadata))return;
      const {kind,id,version}=metadata;
      if(op==='probe'){
        if(body.includeCurrentMode!==true || result.device?.ipAddress!==body.ip || result.device?.currentMode!==kind)return;
        publishPlayback(response,op,{kind,id,version,probe:true,originalSlug:metadata.originalSlug});
      }else if(op==='studio/device/play' && body.originalSlug){
        if('probe' in metadata || ('originalSlug' in metadata && metadata.originalSlug!==body.originalSlug) ||
           ('originalSlug' in result && result.originalSlug!==body.originalSlug) || ('kind' in result && result.kind!=='scene') ||
           ('id' in result && result.id!==id) || ('version' in result && result.version!==version))return;
        if(result.ok!==false && !(result.ok===true && result.originalSlug===body.originalSlug))return;
        publishPlayback(response,op,{kind,id,version,originalSlug:body.originalSlug,outcome:result.outcome});
      }
    }
    window.androidReply=(id,result,metadata)=>{const resolve=pending.get(id);if(resolve){pending.delete(id);resolve(result,metadata);}};
    // Always read through the native allowlist, never trust event data. A single
    // pending read is shared by rapid tab changes and expires without a retry.
    let catalogPending;
    function catalog(){
      if(catalogPending)return catalogPending;
      catalogPending=new Promise((resolve,reject)=>{
        const finish=(rows)=>{
          clearTimeout(timer);
          window.removeEventListener('lumatess-catalog-ready',read);
          window.removeEventListener('pagehide',cancel);
          if(Array.isArray(rows))resolve(rows);else reject(Error('Preset catalog unavailable.'));
        };
        const cancel=()=>finish(null);
        const read=()=>{
          try {
            const raw=bridge.modeCatalog();
            if(raw!=null)finish(JSON.parse(raw));
          } catch {cancel();}
        };
        const timer=setTimeout(cancel,10000);
        window.addEventListener('pagehide',cancel);
        window.addEventListener('lumatess-catalog-ready',read);
        read();
      }).finally(()=>{catalogPending=null;});
      return catalogPending;
    }
    const native=(op,body,signal)=>new Promise((resolve,reject)=>{
      const id=++serial;
      const cityId=op==='studio/weather/current'?body.id:op==='studio/weather/start'?body.cityId:null;
      const started=cityId!==null?Date.now():0;
      const abort=()=>{
        const sent=pending.delete(id);
        try{
          if(sent && body.setupDevice)bridge.request(id,'cancel-setup','{}');
          if(sent && op==='studio/modes/start')bridge.cancelMode(id);
          if(sent && op==='studio/weather/start')bridge.cancelWeather(id);
          if(sent && op==='studio/device/play' && body.originalSlug)bridge.request(id,'cancel-original','{}');
        }
        catch(e){if(cityId===null){reject(e);return;}}
        if(cityId!==null){
          // The dropped native reply cannot supply a catalog name or an HTTP status.
          const response=json({ok:false,error:op==='studio/weather/start'?'Weather selection changed.':'Device check timed out.'},409);
          attachWeather(response,cityId,{id:cityId,city:'',ms:Math.max(0,Math.min(3600000,Date.now()-started)),status:0,reason:'cancelled'});
          resolve(response);return;
        }
        reject(Error(op==='studio/modes/start'?'Mode selection changed.':op==='studio/device/play'?'Animation selection changed.':'Device check timed out.'));
      };
      if(signal?.aborted){abort();return;}
      signal?.addEventListener('abort',abort,{once:true});
      const owner=control;
      pending.set(id,(result,metadata)=>{
        signal?.removeEventListener('abort',abort);
        if(op==='studio/modes/start' && result.ok===false && result.code==='idle_unverified' &&
            owner && owner===control && owner.ip===body.ip && owner.modeSelection===body.selection)control=null;
        // The native refusal detail is for Logs only, not the shared UI or saved selection.
        const {idleReason,originalReason,receivedReplies,...payload}=result;
        // The envelope already includes the validated current-mode frame. Older hosts only
        // send the legacy field; keep that fallback without logging a second copy.
        if(metadata?.receivedReplies || !allowReplyBytes)delete payload.probeReplyHex;
        const response=json(payload,result.ok===false?(['clock_final_ack_missing','music_final_ack_missing'].includes(result.code)?504:409):200);
        response.localLogOutcome=nativeOutcome(op,result,body);
        if (result.ok===false && Number.isInteger(result.status) && result.status>=400 && result.status<=599) response.localNativeStatus=result.status;
        try{
          // The native worker owns capture. Hand its envelope to Logs separately from control JSON.
          const eligible=!Object.hasOwn(body,'setupDevice') || (setupReturn && setupState==='pending' &&
            ((op==='probe' && result.setupVerified===true) || (op==='light' && result.lightOutcome==='acknowledged')));
          if(allowReplyBytes && eligible && metadata?.receivedReplies)
            Object.defineProperty(response,'receivedReplies',{value:metadata.receivedReplies,configurable:true});
          if(cityId!==null)attachWeather(response,cityId,metadata);
          else attachPlayback(response,op,body,result,metadata);
        }catch{/* Logging cannot change a control result. */}
        resolve(response);
      });
      try{bridge.request(id,op,JSON.stringify(body));}
      catch(e){pending.delete(id);signal?.removeEventListener('abort',abort);reject(cityId===null?e:Error('Weather operation not confirmed.'));}
    });
    // Native operations are single-flight. Keep Settings adapter reads and
    // selection probes from rejecting each other on launch. Never queue commands.
    const inventoryRead=(op,b,signal)=>{
      // Do not reselect an old preference while inventory initializes for the handoff.
      if(op==='probe' && setupReturn && ['loading','ready'].includes(setupState))return Promise.resolve(json({ok:false,error:'Setup is finishing.'},409));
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
          if(result.device?.ipAddress===intent.ip && typeof result.controlSelection==='string' && result.controlSelection.trim())control={ip:intent.ip,selection:result.controlSelection,modeSelection:result.device.modeSelection};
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
        if(Object.hasOwn(b,'setupDevice') && (!setupReturn || setupState!=='pending' ||
            method!=='POST' || !['probe','light'].includes(op) || b.ip!==setupPeer.ipAddress ||
            u.search || u.hash || !options.signal || options.signal.aborted ||
            setupPolicy.inventoryState(setupPeer,JSON.parse(localStorage.getItem(savedKey)||'[]'))!=='saved'))
          throw Error('Setup handoff unavailable.');
        if(op==='saved-tittles'){const result=saved(method,b,options.signal);if(method==='DELETE'){if(probeIntent?.ip===b.ipAddress)probeIntent=null;if(control?.ip===b.ipAddress)control=null;bridge?.forget(b.ipAddress);}return json(result);}
        if(op==='rename'){
          if(method!=='POST' || u.search || u.hash || !validRename(b))throw Error('Invalid rename request. Rename not sent.');
          if(!control || control.ip!==b.ip || mac(readRows().find(r=>r.ipAddress===b.ip)||{})!==b.expectedMac)
            throw Error('Discover and select this Tittle first. Rename not sent.');
          if(options.signal?.aborted)throw Error('Rename cancelled. Rename not sent.');
          phase='unknown';
          return await native(op,{...b,selection:control.selection},options.signal);
        }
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
        if(op==='studio/modes' && method==='GET')return json({policy:'bundled',presets:await catalog()});
        if(op==='studio/device/play'){
          // Callers choose exactly one catalog item. Only this adapter supplies target proof.
          if(method!=='POST' || u.search || u.hash || !b || typeof b!=='object' || Array.isArray(b) ||
              Object.keys(b).some(k=>!['ip','id','originalSlug','brightness','cacheOnly','brightnessKey','resumeTicket'].includes(k)) ||
              ('id' in b)===('originalSlug' in b) ||
              ('id' in b ? !Number.isSafeInteger(b.id) || b.id<0 || b.id>0x7fffffff : !originals.has(b.originalSlug)) ||
              ('brightness' in b && (!Number.isInteger(b.brightness) || b.brightness<0 || b.brightness>255)) ||
              ('resumeTicket' in b && ('brightnessKey' in b || !b.originalSlug || b.cacheOnly!==true || !b.brightness ||
                typeof b.resumeTicket!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(b.resumeTicket))) ||
              ('brightnessKey' in b && (!b.originalSlug || b.cacheOnly!==true || !('brightness' in b) ||
                typeof b.brightnessKey!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(b.brightnessKey))) ||
              ('cacheOnly' in b && b.cacheOnly!==true))throw Error('Invalid gallery selection. Nothing sent.');
        }
        if(method==='POST' && ['light','off','studio/device/play'].includes(op)){
          if(!control || control.ip!==b.ip)throw Error('Probe and select the device again. Nothing sent.');
          b.selection=control.selection;
          const expected=mac(readRows().find(r=>r.ipAddress===b.ip)||{});if(expected)b.expectedMac=expected;
        }
        if(method==='POST' && op==='probe'){
          if(Object.prototype.hasOwnProperty.call(b,'includeProbeReply'))throw Error('Invalid probe option.'); // Native-only typed field.
          if(!u.search && !u.hash && b.includeCurrentMode===true && probeReplyHeader(options))b.includeProbeReply=true;
          return await inventoryRead(op,b,options.signal);
        }
        if(method==='GET' && op==='interfaces')return await inventoryRead(op,b,options.signal);
        if(method==='POST' && ['scan','light','off','studio/modes/start','studio/weather/start','studio/device/play'].includes(op)){
          phase='unknown'; // A bridge exception is not a socket receipt.
          return await native(op,b,b.setupDevice || op==='studio/modes/start' || op==='studio/weather/start' || (op==='studio/device/play' && b.originalSlug) ? options.signal : undefined);
        }
        throw Error('This operation requires an enabled private Lumatess server. Nothing sent.');
      }catch(e){
        if(op==='rename')return json({ok:false,error:phase==='unknown' ? 'Rename unconfirmed. Check the Tittle.' :
          'Check the name and select the saved Tittle again. Rename not sent.'},409);
        return json({ok:false,error:e.message,...(outcomeKey?{[outcomeKey]:phase}:{})},409);
      }
    };
  }
  if(!local){
    let serverFetch=fetchStatic;const lan=window.LumatessLanServer,serverName=lan?lan.authority():location.host;
    if(lan){
      let next=0;const waiting=new Map();
      window.lumatessLanReply=(id,status,data,playback)=>{
        const pending=waiting.get(id);if(!pending)return;
        waiting.delete(id);
        const response=json(data,status);
        try{publishPlayback(response,pending.op,playback);}catch{/* Preserve the control response. */}
        pending.resolve(response);
      };
      serverFetch=(url,opts={})=>{
        const u=new URL(url,location.href),prefix=new URL('api/',location.href).href;
        if(!u.href.startsWith(prefix))return fetchStatic(url,opts);
        const method=opts.method||'GET',route=u.href.slice(prefix.length),body=opts.body||'';
        let probeReply='';
        if(method==='POST' && route==='probe' && probeReplyHeader(opts)){
          try{if(JSON.parse(body)?.includeCurrentMode===true)probeReply='1';}catch{/* Send the original body without diagnostic opt-in. */}
        }
        return new Promise((resolve,reject)=>{const id=++next;waiting.set(id,{resolve,op:method==='POST'?route:null});try{lan.request(id,method,route,body,probeReply);}catch(e){waiting.delete(id);reject(e);}});
      };
    }
    // Report the real capability read; don't invent a session from a rendered shell.
    const show=text=>{serverHealth=text;const e=document.getElementById('android-server-status');if(e)e.textContent=text;};
    window.fetch=async(url,opts)=>{
      const u=new URL(url,location.href);
      if(u.origin!==location.origin)throw Error('External requests blocked.');
      // Older page code or a direct adapter call must not opt a stable client into raw replies.
      if(!allowReplyBytes && opts?.headers){
        const headers=new Headers(opts.headers);
        headers.delete('X-Lumatess-Probe-Reply');headers.delete('X-Lumatess-Receive-Bytes');
        if(headers.get('X-Lumatess-Log')==='reply')headers.set('X-Lumatess-Log','events');
        opts={...opts,headers};
      }
      // A standalone return must never silently become ordinary server control.
      if(/\/api\/(?:probe|light)$/.test(u.pathname) && opts?.body!=null){
        let body;
        try{body=JSON.parse(opts.body);}catch{/* Reject non-JSON forwarding. */}
        if(!body || typeof body!=='object' || Array.isArray(body) || Object.hasOwn(body,'setupDevice'))
          return json({ok:false,error:'Unsupported device request.'},409);
      }
      if(u.pathname.endsWith('/api/rename')){
        let body;
        try{body=JSON.parse(opts?.body);}catch{/* reject below */}
        if(u.href!==new URL('api/rename',location.href).href || opts?.method!=='POST' || !validRename(body))
          return json({ok:false,error:'Invalid rename request. Rename not sent.'},409);
        return serverFetch(u.href,{...opts,mode:'same-origin',redirect:'error'});
      }
      if(u.pathname.endsWith('/api/saved-tittles') && !['GET','POST','DELETE'].includes(opts?.method||'GET'))
        return json({ok:false,error:'Unsupported saved device operation.'},409);
      if(url!=='api/studio/modes')return serverFetch(url,opts);
      try{const r=await serverFetch(url,opts);if(!r.ok || !Array.isArray((await r.clone().json()).presets))throw Error('Lumatess capability read refused');show('Connected to '+serverName);return r;}
      catch(e){show('Lumatess server unavailable at '+serverName+'. Check its base URL and permissions.');throw e;}
    };
  }
  window.addEventListener('DOMContentLoaded',async()=>{
    // Keep the trusted tap synchronous so WebView can open the keyboard.
    // The heading also receives programmatic focus after selecting a result;
    // that focus alone must not reopen search.
    const city=document.getElementById('weather-query');
    document.getElementById('weather-location')?.addEventListener('click',event=>{
      if(event.isTrusted && city && !city.disabled)city.focus();
    });
    const open=document.getElementById('setup-help-open'), guide=document.getElementById('setup-help');
    if(local)document.getElementById('setup-hosted').remove();
    const ap=document.getElementById('setup-ap-native');
    if(local && typeof bridge?.openApSetup==='function'){
      ap.hidden=false;ap.onclick=()=>{guide.close();bridge.openApSetup();};
    }
    const smart=document.getElementById('setup-smart-native');
    if(local && typeof bridge?.openSmartSetup==='function'){
      smart.hidden=false;smart.onclick=()=>{guide.close();bridge.openSmartSetup();};
    }
    const cues=guide.querySelectorAll('.setup-option:not([hidden]) .setup-cue');
    const stops=[];
    let visit=0;
    function stopCues(){
      ++visit;
      for(const stop of stops.splice(0))stop();
      // The shared decoder may have replaced a failed illustration with text.
      for(const cue of cues)cue.replaceChildren();
    }
    async function showCues(){
      stopCues();
      if(!local || !cues.length)return;
      const ticket=visit;
      try{
        const {waterfall}=await import('./setup-waterfall.js');
        if(ticket!==visit || !guide.open)return;
        for(const cue of cues)stops.push(waterfall(cue,[cue.dataset.color]));
      }catch{
        if(ticket!==visit || !guide.open)return;
        stopCues();
        for(const cue of cues)cue.textContent=cue.getAttribute('aria-label');
      }
    }
    open.onclick=()=>{guide.showModal();guide.scrollTop=0;showCues();};
    document.getElementById('setup-help-close').onclick=()=>guide.close();
    // A queued close event from a previous visit must not stop a reopened dialog.
    guide.addEventListener('close',()=>{if(!guide.open){stopCues();open.focus();}});
    window.addEventListener('pagehide',stopCues);
    window.addEventListener('pageshow',event=>{if(event.persisted && guide.open)showCues();});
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