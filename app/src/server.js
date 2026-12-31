// Release entry point. Only the routes used by the shipped Lumatess are registered.
import http from 'node:http';
import {createRequire} from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScene } from './studio-build.js';
import { ModelTestError, RevisionError, listModels, modelStatus, reviseScene, testModel } from './studio-model.js';
import { createStudioSettings, directLocalRequest, publicSettings, readSettingsBody, SettingsInputError } from './studio-settings.js';
import { createModeTrial, createDesktopModes, createBundledModes, createModeSelection, ModeTrialError } from './studio-mode-trial.js';
import { createLibrary } from './studio-library.js';
import { createSlotManager } from './studio-slots.js';
import { createPlayer, handleDevicePlay, confirmedOriginalSlug } from './studio-device-play.js';
import { createDeviceOperations, DeviceError } from './rc-device.js';
import { createPhysicalRename } from './physical-rename.js';
import { createSavedStore, SavedInputError } from './rc-saved.js';
import { serveStatic } from './rc-static.js';
import { createSetupSession, SetupError } from './setup-session.js';
import { readWindowsWifiPresence } from './lan-adapters.js';
import { hostedLogStartup, prepareReceivedAction, runHostedAction, unobserved } from './hosted-log.js';
import { createSetupNetworkLog, publicServerEnvironment, notePlaybackRequest, notePlaybackResult, resolveProbePlayback } from './network-log.js';
import { createWeather, weatherCities, WeatherError } from './studio-weather.js';

const methods = new Map(Object.entries({
  '/api/studio/settings':['GET','POST'], '/api/studio/model':['GET'],
  '/api/studio/model/list':['POST'], '/api/studio/model/test':['POST'],
  '/api/studio/revise':['POST'], '/api/studio/build':['POST'], '/api/studio/device/play':['POST'],
  '/api/interfaces':['GET'], '/api/scan':['POST'], '/api/probe':['POST'], '/api/light':['POST'], '/api/off':['POST'],
  '/api/studio/scenes':['GET','POST'], '/api/studio/modes':['GET'], '/api/studio/modes/start':['POST'],
  '/api/rename':['POST'],
  '/api/saved-tittles':['GET','POST','DELETE'],
  '/api/studio/weather/cities':['GET'], '/api/studio/weather/current':['GET'], '/api/studio/weather/start':['POST'],
}));
const settingsRoutes = new Set(['/api/studio/settings', '/api/studio/model/test', '/api/studio/model/list']);
const sceneRoutes = new Set(['/api/studio/build', '/api/studio/revise']);
const packageInfo=createRequire(import.meta.url)('../../package.json');
function studioOrigin(req, {configuredOnly = false, configured=process.env.LUMATESS_PUBLIC_ORIGIN} = {}) {
  if (req.rawHeaders.filter((v,i) => !(i%2) && v.toLowerCase() === 'host').length !== 1) return false;
  if (req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site'])) return false;
  const host = String(req.headers.host || '').toLowerCase();
  const origin = req.headers.origin;
  if (!configuredOnly && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host) &&
      (!origin || origin === `http://${host}` || origin === `https://${host}`)) return true;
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

export function createStudioServer({dataDir = process.env.TITTLE_DATA_DIR || fileURLToPath(new URL('../data/', import.meta.url)), deviceProtocol, renameConnect, managedPool, desktopModes=false, desktopPlatform, desktopStartup, modeOptions, playbackOptions, authorizeClient, setupOptions, weatherOptions} = {}) {
  const {version,buildNumber}=packageInfo;
  const candidate=typeof version==='string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}-(?:beta\.\d{1,3}\.)?rc\.[1-9]\d{0,2}$/.test(version) && Number.isSafeInteger(buildNumber) && buildNumber>=0;
  const weather=createWeather(weatherOptions);
  const settings = createStudioSettings(dataDir);
  const saved = createSavedStore(dataDir);
  const rename = createPhysicalRename(renameConnect);
  const library=createLibrary(dataDir);
  const slots=createSlotManager(dataDir,{pool:managedPool});
  const player=createPlayer({...playbackOptions,library,slots});
  if(desktopModes && typeof authorizeClient!=='function')throw new TypeError('Desktop modes require a native session gate.');
  // Explicit legacy options (or standalone trial environment) keep their original semantics.
  const legacyEnv=['LUMATESS_ENABLE_MODE_TRIAL','LUMATESS_MODE_ASSET_DIR','LUMATESS_ENABLE_CLOCK_CACHE_FILL']
    .some(key=>Object.hasOwn(process.env,key));
  const bundled=modeOptions===undefined ? (desktopModes || !legacyEnv) : modeOptions.bundled===true;
  const serverEnvironment=!desktopModes && !setupOptions && !authorizeClient ? publicServerEnvironment(bundled) : null;
  const modes=bundled ? createBundledModes(modeOptions) : desktopModes ? createDesktopModes(modeOptions) : createModeTrial(modeOptions);
  const selection=modes.withSelection ? modes : createModeSelection();
  const device=createDeviceOperations(deviceProtocol,undefined,modes.probe ? modeOptions?.neighbor : undefined);
  const smartReceiverCheck=desktopModes && desktopPlatform==='win32' && Boolean(setupOptions) && typeof authorizeClient==='function';
  // Only the packaged Mac launcher supplies this in-process adapter.
  const macWifiAutofill=desktopModes && desktopPlatform==='darwin' && setupOptions?.host==='mac' &&
    typeof setupOptions.macWifiAutofill==='function' && typeof authorizeClient==='function';
  const winAPPrepare=smartReceiverCheck && setupOptions.smartOnly!==true;
  let wifiPresencePending;
  const delayedFacts=desktopModes && typeof desktopStartup?.then==='function'
    ? Promise.resolve(desktopStartup).catch(()=>({})) : null;
  const networkLog=setupOptions && typeof authorizeClient==='function' ? createSetupNetworkLog(desktopPlatform,undefined,
    {desktop:delayedFacts?{}:desktopModes?desktopStartup:undefined,bundled,winAPPrepare,macWifiAutofill}) : null;
  const setup=desktopModes && ['win32','darwin'].includes(desktopPlatform) && setupOptions && typeof authorizeClient==='function' ? createSetupSession({interfaces:async()=>(await device('/api/interfaces')).interfaces,...setupOptions,
    beginSetup:networkLog?.beginSetup,onAPNetworkEvent:networkLog?.recordAP,smartReceiverCheck,macWiredReceiver:macWifiAutofill,winAPPrepare}) : null;
  let testing = false, revising = false, scanning = false;
  // Different peers may rename concurrently; discovery and setup need all of them idle.
  let activeRenames = 0;
  // This hosted service is behind the machine-local trusted ingress. Never
  // substitute forwarded headers for the socket peer or a secondary authority.
  const hostedLogPermitted=req=>!desktopModes && !setupOptions && !authorizeClient &&
    process.env.LUMATESS_ENABLE_LAN_LOGS==='1' && process.env.LUMATESS_ENABLE_ORIGIN_SETTINGS==='1' &&
    ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress) &&
    (req.method==='GET' || req.method==='HEAD' || Boolean(req.headers.origin)) &&
    studioOrigin(req,{configuredOnly:true});
  const prepareDeviceAction=desktopModes || setupOptions || authorizeClient ? ()=>unobserved : prepareReceivedAction;
  const handleRequest=async (req,res)=> {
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
      const visit=setup && req.headers['x-lumatess-visit'];
      if (!route.startsWith('/') || route.startsWith('//')) return json(res, 404, {error:'Not found.'});
      if (networkLog && desktopModes && req.method==='POST' && req.socket && directLocalRequest(req)) networkLog.beginAction(route,res);
      const pickerLogging=networkLog && desktopModes && setupOptions.smartOnly!==true && req.socket && directLocalRequest(req);

      if(route==='/api/logs/startup' || route==='/hosted-logs.js') {
        if(!hostedLogPermitted(req))return json(res,403,{error:'LAN logs are not enabled for this address.'});
        if(route==='/api/logs/startup') {
          if(req.url!==route)return json(res,404,{error:'Not found.'});
          if(req.method!=='GET'){res.setHeader('Allow','GET');return json(res,405,{error:'Use GET.'});}
          return json(res,200,hostedLogStartup(bundled));
        }
      }
      if (!route.startsWith('/api/')) return await serveStatic(req, res, route, desktopModes ? desktopPlatform : undefined);
      if(route.startsWith('/api/setup/')){
        const action=route.slice('/api/setup/'.length);
        if(setup && action==='ap-rejoin' && !visit)return json(res,403,{error:'No native setup visit.'});
        if(setup && ['ap-return','claim-device'].includes(action) && !visit)return json(res,403,{error:'No native setup visit.'});
        if(!studioOrigin(req) || (setup && !directLocalRequest(req)))return json(res,403,{error:'Origin not permitted.'});
        if(action==='network-log' && setup && setupOptions.smartOnly!==true){
          if(!directLocalRequest(req))return json(res,403,{error:'Local setup only.'});
          if(req.url!==route || req.method!=='GET')return json(res,400,{error:'Read-only setup log.'});
          return json(res,200,networkLog.snapshot(await delayedFacts));
        }
        const macWindow=macWifiAutofill && directLocalRequest(req) && req.headers.host===`127.0.0.1:${req.socket.localPort}`;
        if(action==='capabilities' && req.url===route && req.method==='GET')return json(res,200,{enabled:Boolean(setup),...(desktopModes && setup && setupOptions.smartOnly!==true && req.socket && directLocalRequest(req)?{networkLog:true}:{}),...(macWindow?{macWifiAutofill:true}:{}),...(winAPPrepare?{winAPPrepare:true,winAPPreflight:true}:{}),...(smartReceiverCheck?{smartReceiverCheck:true}:{}),...(setup && setupOptions.smartOnly===true ? {methods:['smart']} : setup && setupOptions.host==='mac' ? {host:'mac',methods:['ap','smart']} : {})});
        if(action==='ap-wifi-presence' && winAPPrepare && req.url===route && req.method==='GET'){
          // Don't delay startup or cache a negative result across USB adapter changes.
          wifiPresencePending??=Promise.resolve().then(setupOptions.readWifiPresence ?? readWindowsWifiPresence)
            .catch(()=>undefined).finally(()=>{wifiPresencePending=undefined;});
          const apWifiAvailable=await wifiPresencePending;
          return json(res,200,typeof apWifiAvailable==='boolean'?{apWifiAvailable}:{});
        }
        const winAPCheck=action==='ap-entry' || action==='ap-preflight' || action==='ap-prepare';
        if(action==='mac-wifi-autofill' && macWifiAutofill && !macWindow)return json(res,403,{error:'Open this service in Lumatess.'});
        if(action==='smart-radios' && !(smartReceiverCheck || macWindow))return json(res,404,{error:'Setup unavailable.'});
        if(action==='ap-names' && !(winAPPrepare || macWindow))return json(res,404,{error:'Setup unavailable.'});
        if(!setup || (action==='mac-wifi-autofill' && !macWindow) || (winAPCheck && !winAPPrepare) || (action==='smart-prepare' && !smartReceiverCheck && !macWindow) || !['ap-entry','ap-home-hint','ap-names','ap-preflight','ap-prepare','ap-check','ap-purple','ap-rejoin','ap-return','claim-device','smart-networks','smart-radios','picker-log','mac-wifi-autofill','smart-prepare','start','status','cancel'].includes(action))return json(res,404,{error:'Setup unavailable.'});
        if(action==='picker-log' && !pickerLogging)return json(res,404,{error:'Log unavailable.'});
        const read=['ap-check','smart-networks','status'].includes(action);
        if(req.method!==(read?'GET':'POST'))return json(res,405,{error:'Method not permitted.'});
        if(action==='status'?!/^\/api\/setup\/status\?id=[\da-f-]{36}$/.test(req.url):req.url!==route)return json(res,400,{error:'Invalid setup URL.'});
        if(!read && req.headers.origin!==`http://${req.headers.host}`)return json(res,403,{error:'A matching Origin is required.'});
        if(!read && req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')return json(res,415,{error:'Send application/json.'});
        const payload=read?{id:req.url.split('?id=')[1]}:await readObject(req,2048);
        if(action==='picker-log')return networkLog.recordPicker(payload)?json(res,200,{ok:true}):json(res,400,{error:'Invalid picker event.'});
        if(action==='smart-networks' && pickerLogging){
          const data=await setup.handle(action,payload);return json(res,200,{...data,pickerLog:networkLog.offerPicker('Smart setup',data.networks)});
        }
        if(action==='mac-wifi-autofill'){
          if(Object.keys(payload).length)return json(res,400,{error:'Send an empty JSON object.'});
          let state;
          try{state=await setupOptions.macWifiAutofill();}catch{/* No native error details leave this process. */}
          if(!['allowed','undecided','denied','restricted','disabled'].includes(state))state='unavailable';
          networkLog.beginSetup('mac')(state);
          return json(res,200,{state});
        }
        if(setupOptions.smartOnly===true && (action.startsWith('ap-') || action==='start' && payload.method!=='smart'))return json(res,404,{error:'Setup method unavailable.'});
        if(winAPCheck || ['start','ap-purple','ap-rejoin','ap-return','claim-device','smart-prepare'].includes(action)){
          if(scanning)return json(res,409,{error:'Wait for device discovery to finish.'});
          if(activeRenames)return json(res,409,{error:'Wait for Tittle renaming to finish.'});
        }
        if(winAPCheck || action==='ap-check' || action==='ap-names' || action==='ap-home-hint' || action==='smart-radios' || ['smart-prepare','ap-rejoin','ap-return','claim-device'].includes(action)){
          if(res.destroyed)return;
          const controller=new AbortController(),abort=()=>controller.abort();
          res.once('close',abort);
          try{return json(res,200,await setup.handle(action,payload,controller.signal,visit));}
          finally{res.off('close',abort);}
        }
        return json(res,action==='start'?202:200,await setup.handle(action,payload));
      }
      const allowed = methods.get(route);
      if (!allowed) return json(res, 404, {error:'Unknown Lumatess operation.'});
      if (route === '/api/studio/device/play') {
        const configuredPlayback = process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK === '1' &&
          Boolean(req.headers.origin) && studioOrigin(req, {configuredOnly:true});
        const dispatch=configuredPlayback || directLocalRequest(req) ? prepareDeviceAction(req,res) : unobserved;
        return await handleDevicePlay(req, res, configuredPlayback, (body,live)=>dispatch(()=>{setup?.interrupt();return player(body,live);}));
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
      const weatherStart=route==='/api/studio/weather/start', presetStart=route==='/api/studio/modes/start';
      const renameAllowed=route==='/api/rename' && req.headers.origin && (directLocalRequest(req) ||
        (!desktopModes && process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK==='1' && studioOrigin(req,{configuredOnly:true})));
      const playbackAllowed=!(weatherStart || presetStart) || (req.headers.origin && (directLocalRequest(req) ||
        (process.env.LUMATESS_ENABLE_ORIGIN_PLAYBACK==='1' && studioOrigin(req,{configuredOnly:true}))));
      const dispatch=(route==='/api/rename' ? renameAllowed : playbackAllowed) ? prepareDeviceAction(req,res) : unobserved;
      if (req.method !== 'GET' && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
        return json(res, 415, {error:'Send application/json.'});
      if(route==='/api/rename'){
        if(!renameAllowed)
          return json(res,403,{error:'Open Lumatess locally or use an enabled playback origin to rename a Tittle.'});
        const body=await readObject(req,512);
        if(res.destroyed)return;
        if(scanning || setup?.busy())return json(res,409,{error:'Wait for discovery or setup to finish. No rename sent.'});
        const controller=new AbortController(),abort=()=>controller.abort();
        res.once('close',abort);
        setup?.interrupt();activeRenames++;
        try{return json(res,200,await dispatch(()=>rename(body,controller.signal)));}
        finally{activeRenames--;res.off('close',abort);}
      }
      // Bind diagnostics to this request, never the latest selected city or a shared Web log.
      const recordWeather=event=>{
        if(desktopModes){
          if(networkLog && directLocalRequest(req))networkLog.recordWeather(event);
        }else if(!res.destroyed && !res.headersSent){
          res.setHeader('X-Lumatess-Weather',encodeURIComponent(JSON.stringify(event)));
        }
      };
      if(weatherRead){const raw=req.url.slice(route.length);return json(res,200,await (route.endsWith('/cities')?weatherCities(raw):weather.current(raw,recordWeather)));}
      if (desktopModes && (weatherStart || route==='/api/probe' || route.startsWith('/api/studio/modes')) && (!directLocalRequest(req) || (req.method!=='GET' && !req.headers.origin)))
        return json(res,403,{error:'Open the local desktop window to use this operation.'});
      if (route === '/api/studio/modes') return json(res,200,await modes.list());
      if (weatherStart || presetStart) {
        if (!playbackAllowed)
          return json(res,403,{error:'A matching, enabled playback Origin is required.'});
        const body=await readObject(req,1024);
        if(res.destroyed)return;
        try {return json(res,200,await dispatch(async()=>{
          setup?.interrupt();
          if (weatherStart) return weather.start(body,selection,()=>!res.destroyed,recordWeather);
          notePlaybackRequest(body);
          const result=await modes.start(body,()=>!res.destroyed);
          notePlaybackResult(result);
          return result;
        }));}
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
        if(visit && (!directLocalRequest(req) || (req.method==='POST' && req.headers.origin!==`http://${req.headers.host}`)))
          return json(res,403,{error:'Local setup only.'});
        if(req.method==='DELETE')setup?.interrupt();
        const guard=req.method==='POST'?setup?.saveGuard(visit,body,()=>!res.destroyed):undefined;
        let tittles;
        try {tittles=await saved(req.method,body,guard);}
        catch(error){guard?.trace('save-failed');throw error;}
        guard?.trace('saved');
        if(req.method==='DELETE')selection.forget(body.ipAddress);
        return json(res,200,{ok:true,tittles});
      }
      if ((route==='/api/probe' || route==='/api/light') && Object.hasOwn(body,'setupDevice')) {
        // Never fall through to the ordinary, unbound LAN operation, even on Web.
        if(!setup || !visit || !directLocalRequest(req) || req.headers.origin!==`http://${req.headers.host}`)
          return json(res,403,{error:'Native setup visit required.'});
        if(res.destroyed)return;
        if(scanning || activeRenames){setup.interrupt();return json(res,409,{error:'Device operation in progress.'});}
        const controller=new AbortController(),abort=()=>controller.abort();
        res.once('close',abort);
        try{return json(res,200,await setup.followup(route,body,visit,controller.signal,selection,saved,phase=>{res.lightOutcome=phase;}));}
        finally{res.off('close',abort);}
      }
      if (!sceneRoutes.has(route)) {
        if(['/api/probe','/api/scan','/api/off','/api/light'].includes(route))setup?.interrupt();
        if(route==='/api/scan'){
          if(activeRenames)return json(res,409,{error:'Wait for Tittle renaming to finish.'});
          if(scanning || setup?.busy())return json(res,409,{error:'Discovery or setup already running.'});
          scanning=true;
        }
        try {
          const result=await dispatch(()=>{
            if (route!=='/api/probe') return device(route,body,phase=>{res.lightOutcome=phase;});
            return selection.probe(body.ip,()=>device(route,body)).then(async response=>{
              await resolveProbePlayback(response.device,(...args)=>confirmedOriginalSlug(slots,...args));
              return response;
            });
          });
          if(route==='/api/interfaces' && serverEnvironment)result.serverEnvironment=serverEnvironment;
          if(route==='/api/interfaces' && pickerLogging)result.pickerLog=networkLog.offerPicker('Discover',result.interfaces);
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
  };
  const server=http.createServer((req,res)=>{
    // Strip optional byte consent BEFORE a hosted recorder or deferred device sink is created.
    if(!candidate){
      delete req.headers['x-lumatess-probe-reply'];
      delete req.headers['x-lumatess-receive-bytes'];
      if(req.headers['x-lumatess-log']==='reply')req.headers['x-lumatess-log']='events';
    }
    if(networkLog)return networkLog.run(req.url.split('?')[0],()=>handleRequest(req,res));
    if(desktopModes || setupOptions || authorizeClient)return handleRequest(req,res);
    return runHostedAction(req,res,hostedLogPermitted,handleRequest);
  });
  server.on('close',()=>setup?.close());
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.LUMATESS_HOST || '127.0.0.1';
  const server = createStudioServer();
  server.listen(Number(process.env.PORT || 5177), host, () => console.log(`Lumatess listening at http://${host}:${server.address().port}`));
}
