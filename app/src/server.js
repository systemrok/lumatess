// Release entry point. Only the routes used by the shipped Lumatess are registered.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScene } from './studio-build.js';
import { ModelTestError, RevisionError, listModels, modelStatus, reviseScene, testModel } from './studio-model.js';
import { createStudioSettings, directLocalRequest, publicSettings, readSettingsBody, SettingsInputError } from './studio-settings.js';
import { createModeTrial, createDesktopModes, createBundledModes, createModeSelection, ModeTrialError } from './studio-mode-trial.js';
import { createLibrary } from './studio-library.js';
import { createSlotManager } from './studio-slots.js';
import { createPlayer, handleDevicePlay } from './studio-device-play.js';
import { createDeviceOperations, DeviceError } from './rc-device.js';
import { createSavedStore, SavedInputError } from './rc-saved.js';
import { serveStatic } from './rc-static.js';
import { createSetupSession, SetupError } from './setup-session.js';
import { createWeather, weatherCities, WeatherError } from './studio-weather.js';

const methods = new Map(Object.entries({
  '/api/studio/settings':['GET','POST'], '/api/studio/model':['GET'],
  '/api/studio/model/list':['POST'], '/api/studio/model/test':['POST'],
  '/api/studio/revise':['POST'], '/api/studio/build':['POST'], '/api/studio/device/play':['POST'],
  '/api/interfaces':['GET'], '/api/scan':['POST'], '/api/probe':['POST'], '/api/light':['POST'], '/api/off':['POST'],
  '/api/studio/scenes':['GET','POST'], '/api/studio/modes':['GET'], '/api/studio/modes/start':['POST'],
  '/api/saved-tittles':['GET','POST','PATCH','DELETE'],
  '/api/studio/weather/cities':['GET'], '/api/studio/weather/current':['GET'], '/api/studio/weather/start':['POST'],
}));
const settingsRoutes = new Set(['/api/studio/settings', '/api/studio/model/test', '/api/studio/model/list']);
const sceneRoutes = new Set(['/api/studio/build', '/api/studio/revise']);
function studioOrigin(req, {configuredOnly = false} = {}) {
  if (req.rawHeaders.filter((v,i) => !(i%2) && v.toLowerCase() === 'host').length !== 1) return false;
  if (req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site'])) return false;
  const host = String(req.headers.host || '').toLowerCase();
  const origin = req.headers.origin;
  if (!configuredOnly && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host) &&
      (!origin || origin === `http://${host}` || origin === `https://${host}`)) return true;
  const configured = process.env.LUMATESS_PUBLIC_ORIGIN;
  if (!configured) return false;
  try {
    const url = new URL(configured);
    return ['https:', 'http:'].includes(url.protocol) && url.origin === configured && url.host === host && (!origin || origin === configured);
  } catch { return false; }
}
function json(res, status, value) {
  if (status >= 400 && res.lightOutcome) value = {...value, ok:false, lightOutcome:res.lightOutcome};
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(value));
}
class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
async function readObject(req, limit) {
  const oversized = () => new InputError('JSON body is too large.', 413);
  if (Number(req.headers['content-length']) > limit) throw oversized();
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > limit) throw oversized();
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return body;
  } catch { throw new InputError('Send a valid JSON object.'); }
}

export function createStudioServer({dataDir = process.env.TITTLE_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url)), deviceProtocol, managedPool, desktopModes=false, desktopPlatform, modeOptions, playbackOptions, authorizeClient, setupOptions, weatherOptions} = {}) {
  const weather=createWeather(weatherOptions);
  const settings = createStudioSettings(dataDir);
  const saved = createSavedStore(dataDir);
  const library=createLibrary(dataDir);
  const slots=createSlotManager(dataDir,{pool:managedPool});
  const player=createPlayer({...playbackOptions,library,slots});
  if(desktopModes && typeof authorizeClient!=='function')throw new TypeError('Desktop modes require a native session gate.');
  // Explicit legacy options (or standalone trial environment) keep their original semantics.
  const legacyEnv=['LUMATESS_ENABLE_MODE_TRIAL','LUMATESS_MODE_ASSET_DIR','LUMATESS_ENABLE_CLOCK_CACHE_FILL']
    .some(key=>Object.hasOwn(process.env,key));
  const bundled=modeOptions===undefined ? (desktopModes || !legacyEnv) : modeOptions.bundled===true;
  const modes=bundled ? createBundledModes(modeOptions) : desktopModes ? createDesktopModes(modeOptions) : createModeTrial(modeOptions);
  const selection=modes.withSelection ? modes : createModeSelection();
  const device=createDeviceOperations(deviceProtocol,undefined,modes.probe ? modeOptions?.neighbor : undefined);
  const smartReceiverCheck=desktopModes && desktopPlatform==='win32' && Boolean(setupOptions) && typeof authorizeClient==='function';
  // Only the packaged Mac launcher supplies this in-process adapter.
  const macWifiAutofill=desktopModes && desktopPlatform==='darwin' && setupOptions?.host==='mac' &&
    typeof setupOptions.macWifiAutofill==='function' && typeof authorizeClient==='function';
  const winAPPrepare=smartReceiverCheck && setupOptions.smartOnly!==true;
  const setup=setupOptions && typeof authorizeClient==='function' ? createSetupSession({interfaces:async()=>(await device('/api/interfaces')).interfaces,...setupOptions,
    smartReceiverCheck,winAPPrepare,listSaved:()=>saved('GET'),saveDevice:entry=>saved('POST',entry)}) : null;
  let testing = false, revising = false, scanning = false;
  const server=http.createServer(async (req, res) => {
    // Includes rejections at the HTTP/session gates, before the device operation runs.
    if (['/api/light','/api/off'].includes(req.url.split('?')[0])) res.lightOutcome='not-sent';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (authorizeClient && !authorizeClient(req)) return json(res, 403, {error:'Open this service in Lumatess.'});
      // Exact origin-form paths; do not normalize percent escapes or dot segments
      // into an allowed name. Static cache-busting queries are harmless.
      const route = req.url.split('?')[0];
      if (!route.startsWith('/') || route.startsWith('//')) return json(res, 404, {error:'Not found.'});
      if (!route.startsWith('/api/')) return await serveStatic(req, res, route, desktopModes ? desktopPlatform : undefined);
      if(route.startsWith('/api/setup/')){
        const action=route.slice('/api/setup/'.length);
        if(!studioOrigin(req))return json(res,403,{error:'Origin not permitted.'});
        const macWindow=macWifiAutofill && directLocalRequest(req) && req.headers.host===`127.0.0.1:${req.socket.localPort}`;
        if(action==='capabilities' && req.url===route && req.method==='GET')return json(res,200,{enabled:Boolean(setup),...(macWindow?{macWifiAutofill:true}:{}),...(winAPPrepare?{winAPPrepare:true,winAPPreflight:true}:{}),...(smartReceiverCheck?{smartReceiverCheck:true}:{}),...(setup && setupOptions.smartOnly===true ? {methods:['smart']} : setup && setupOptions.host==='mac' ? {host:'mac',methods:['ap','smart']} : {})});
        const winAPCheck=action==='ap-preflight' || action==='ap-prepare';
        if(action==='mac-wifi-autofill' && macWifiAutofill && !macWindow)return json(res,403,{error:'Open this service in Lumatess.'});
        if(!setup || (action==='mac-wifi-autofill' && !macWindow) || (winAPCheck && !winAPPrepare) || (action==='smart-prepare' && !smartReceiverCheck) || !['ap-preflight','ap-prepare','ap-check','ap-purple','ap-find','ap-choose','smart-networks','mac-wifi-autofill','smart-prepare','start','status','cancel'].includes(action))return json(res,404,{error:'Setup unavailable.'});
        const read=['ap-check','smart-networks','status'].includes(action);
        if(req.method!==(read?'GET':'POST'))return json(res,405,{error:'Method not permitted.'});
        if(action==='status'?!/^\/api\/setup\/status\?id=[\da-f-]{36}$/.test(req.url):req.url!==route)return json(res,400,{error:'Invalid setup URL.'});
        if(!read && req.headers.origin!==`http://${req.headers.host}`)return json(res,403,{error:'A matching Origin is required.'});
        if(!read && req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')return json(res,415,{error:'Send application/json.'});
        const payload=read?{id:req.url.split('?id=')[1]}:await readObject(req,2048);
        if(action==='mac-wifi-autofill'){
          if(Object.keys(payload).length)return json(res,400,{error:'Send an empty JSON object.'});
          let state;
          try{state=await setupOptions.macWifiAutofill();}catch{/* No native error details leave this process. */}
          return json(res,200,{state:['allowed','undecided','denied','restricted','disabled'].includes(state)?state:'unavailable'});
        }
        if(setupOptions.smartOnly===true && (action.startsWith('ap-') || action==='start' && payload.method!=='smart'))return json(res,404,{error:'Setup method unavailable.'});
        if((winAPCheck || ['start','ap-purple','ap-find','ap-choose','smart-prepare'].includes(action)) && scanning)return json(res,409,{error:'Wait for device discovery to finish.'});
        if(winAPCheck || ['smart-prepare','ap-find','ap-choose'].includes(action)){
          if(res.destroyed)return;
          const controller=new AbortController(),abort=()=>controller.abort();
          res.once('close',abort);
          try{return json(res,200,await setup.handle(action,payload,controller.signal));}
          finally{res.off('close',abort);}
        }
        return json(res,action==='start'?202:200,await setup.handle(action,payload));
      }
      const allowed = methods.get(route);
      if (!allowed) return json(res, 404, {error:'Unknown Lumatess operation.'});
      if (route === '/api/studio/device/play') {
        const configuredPlayback = process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK === '1' &&
          Boolean(req.headers.origin) && studioOrigin(req, {configuredOnly:true});
        return await handleDevicePlay(req, res, configuredPlayback, player);
      }
      const managesSettings = settingsRoutes.has(route);
      const allowSettings = () => directLocalRequest(req) || (
        process.env.LUMATESS_ENABLE_ORIGIN_SETTINGS === '1' && (req.method === 'GET' || Boolean(req.headers.origin)) &&
        studioOrigin(req, {configuredOnly:true}));
      const weatherRead=route==='/api/studio/weather/cities' || route==='/api/studio/weather/current';
      if ((!weatherRead && req.url !== route) || !(managesSettings ? allowSettings() : studioOrigin(req)))
        return json(res, 403, {error:managesSettings ? 'Model settings are not enabled for this address. Use localhost or the server’s enabled settings address.' : 'This origin is not enabled for Lumatess.'});
      if (!allowed.includes(req.method)) {
        res.setHeader('Allow', allowed.join(', ')); return json(res, 405, {error:`Use ${allowed.join(' or ')}.`});
      }
      if (req.method !== 'GET' && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return json(res, 415, {error:'Send application/json.'});
      if(weatherRead){const raw=req.url.slice(route.length);return json(res,200,await (route.endsWith('/cities')?weatherCities(raw):weather.current(raw)));}
      const weatherStart=route==='/api/studio/weather/start';
      if (desktopModes && (weatherStart || route==='/api/probe' || route.startsWith('/api/studio/modes')) && (!directLocalRequest(req) || (req.method!=='GET' && !req.headers.origin)))
        return json(res,403,{error:'Open the local desktop window to use this operation.'});
      if (route === '/api/studio/modes') return json(res,200,await modes.list());
      if (weatherStart || route === '/api/studio/modes/start') {
        if (!req.headers.origin || !(directLocalRequest(req) ||
            (process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK==='1' && studioOrigin(req,{configuredOnly:true}))))
          return json(res,403,{error:'A matching, enabled playback Origin is required.'});
        const body=await readObject(req,1024);
        if(res.destroyed)return;
        try {return json(res,200,weatherStart ? await weather.start(body,selection,()=>!res.destroyed) : await modes.start(body));}
        catch(e){if(!(e instanceof ModeTrialError || e instanceof WeatherError))throw e;
          return json(res,e.status,{ok:false,[weatherStart?'weatherAckVerified':'modeAckVerified']:false,code:e.code,error:e.message});}
      }
      if (route === '/api/studio/scenes') {
        if(req.method==='POST' && !req.headers.origin) return json(res,403,{error:'A matching Origin is required to save animations.'});
        try {
          if(req.method==='GET')return json(res,200,{scenes:await library.list()});
          const body=await readObject(req,96*1024);
          return json(res,200,{scene:await library.save(body)});
        } catch(e){if(Number.isInteger(e.status)&&e.status>=400&&e.status<=599)return json(res,e.status,{error:e.message});throw e;}
      }
      if (route === '/api/studio/settings') {
        if (req.method === 'GET') return json(res, 200, publicSettings(await settings.config()));
        return json(res, 200, await settings.update(await readSettingsBody(req)));
      }
      if (route === '/api/studio/model') return json(res, 200, modelStatus(await settings.config()));
      if (route === '/api/studio/model/test' || route === '/api/studio/model/list') {
        const discovery = route.endsWith('/list');
        const config = await settings.preview(await readSettingsBody(req), discovery);
        if (testing) return json(res, 409, {error:'A model test is already running.'});
        testing = true;
        try { return json(res, 200, await (discovery ? listModels(config) : testModel(config))); }
        catch (e) {
          if (e instanceof ModelTestError || (discovery && [502,504].includes(e.status))) return json(res, e.status, {error:e.message});
          throw e;
        } finally { testing = false; }
      }
      const body = req.method === 'GET' ? undefined : await readObject(req, sceneRoutes.has(route) ? 96*1024 : 16*1024);
      if (route === '/api/saved-tittles') {
        const tittles=await saved(req.method,body);
        if(req.method==='DELETE')selection.forget(body.ipAddress);
        return json(res,200,{ok:true,tittles});
      }
      if (!sceneRoutes.has(route)) {
        if(route==='/api/scan' && (scanning || setup?.busy()))return json(res,409,{error:'Discovery or setup already running.'});
        if(route==='/api/scan')scanning=true;
        try {
          const result=route==='/api/probe' ? await selection.probe(body.ip,()=>device(route,body)) : await device(route,body,phase=>{res.lightOutcome=phase;});
          if(route==='/api/scan')modes.scanned?.(result.devices);
          return json(res,200,result);
        }
        catch (e) {
          if (e instanceof DeviceError) throw e;
          return json(res, 502, {error:'Could not complete the device request. Check the address and network.'});
        } finally {if(route==='/api/scan')scanning=false;}
      }
      if (typeof body.source !== 'string') throw new InputError('A scene source string is required.');
      if (route === '/api/studio/build') {
        let bytes;
        try { bytes = buildScene(body.source); }
        catch { throw new InputError('Cannot build this scene. Check the source and the native size limit.'); }
        res.writeHead(200, {'Content-Type':'application/octet-stream', 'Content-Disposition':'attachment; filename="scene-2.10.bin"', 'Content-Length':bytes.length});
        return res.end(bytes);
      }
      const config = await settings.config();
      if (!modelStatus(config).configured) return json(res, 503, {error:'No model configured. Open Settings to connect a provider or configure the server environment.'});
      if (revising) return json(res, 429, {error:'A model revision is already running. Try again when it finishes.'});
      revising = true;
      try { return json(res, 200, await reviseScene({source:body.source, prompt:body.prompt}, config)); }
      catch (e) {
        const reason = e instanceof RevisionError ? e.message : 'Could not submit this revision. Check the prompt and scene size.';
        return json(res, e instanceof RevisionError ? e.status : 422, {error:reason + ' Your current scene was not changed.'});
      } finally { revising = false; }
    } catch (e) {
      if (res.destroyed || res.headersSent) return;
      if(e instanceof WeatherError)return json(res,e.status,{code:e.code,error:e.message});
      if (e instanceof SetupError || e instanceof InputError || e instanceof DeviceError || e instanceof SettingsInputError || e instanceof SavedInputError) {
        if (e.status === 413) res.setHeader('Connection', 'close');
        return json(res, e.status, {error:e.message});
      }
      return json(res, 500, {error:'Unable to complete Lumatess request. Check the server data directory.'});
    }
  });
  server.on('close',()=>setup?.close());
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.LUMATESS_HOST || '127.0.0.1';
  const server = createStudioServer();
  server.listen(Number(process.env.PORT || 5177), host, () => console.log(`Lumatess listening at http://${host}:${server.address().port}`));
}
