import {directLocalRequest} from './studio-settings.js';
import {createReceivedCollector,createSetupNetworkLog,withProbeReplyConsent,withTransportSummary} from './network-log.js';

// Nothing outside these device operations can enter the hosted recorder.
const operations=new Map(Object.entries({
  '/api/scan':'Discover', '/api/probe':'Probe', '/api/light':'Lamp', '/api/off':'Off', '/api/rename':'Rename',
  '/api/studio/modes/start':'Clock / Music', '/api/studio/device/play':'Animation', '/api/studio/weather/start':'Weather'
}));
const noInventory=()=>({});
export function hostedLogStartup(bundled) {
  const {startup,app,version,build,capacity}=createSetupNetworkLog(undefined,undefined,{bundled}).snapshot();
  return {startup,app,version,build,capacity};
}

export function runHostedAction(req,res,permitted,handle) {
  const origin=req.headers.origin;
  // The normal handler still owns Host, Origin, fetch-site, session and body
  // validation. Ingress may supply forwarding metadata; never use it as proof.
  if(req.method==='POST' && req.url==='/api/probe' && req.headers['x-lumatess-probe-reply']==='1' && origin &&
     (origin===process.env.LUMATESS_PUBLIC_ORIGIN || origin===process.env.LUMATESS_EXTRA_APP_ORIGIN || directLocalRequest(req)))
    return withProbeReplyConsent(()=>runProtectedAction(req,res,permitted,handle));
  return runProtectedAction(req,res,permitted,handle);
}

function receiveAuthority(req) {
  const origin=req.headers.origin;
  if(!origin)return false;
  if(directLocalRequest(req))return true;
  if(origin!==process.env.LUMATESS_PUBLIC_ORIGIN && origin!==process.env.LUMATESS_EXTRA_APP_ORIGIN)return false;
  try {
    const url=new URL(origin);
    return (url.protocol==='http:' || url.protocol==='https:') && url.origin===origin && url.host===req.headers.host?.toLowerCase();
  } catch {return false;}
}

// Prepare the response after the route's HTTP authority check, so even a parse
// error keeps its status and fields. Only the device dispatch enters the scope.
export const unobserved=action=>action();
export function prepareReceivedAction(req,res) {
  const receive=req.headers['x-lumatess-receive-bytes']==='1';
  const trace=req.headers['x-lumatess-transport']==='1' && req.url!=='/api/scan';
  // Pinned HTTP clients cannot opt in to transport collection. Limit ordinary
  // response metadata to the configured hosted app and these playback routes.
  const identity=['/api/probe','/api/studio/device/play','/api/studio/modes/start'].includes(req.url) &&
    Boolean(req.headers.origin) && [process.env.LUMATESS_PUBLIC_ORIGIN,process.env.LUMATESS_EXTRA_APP_ORIGIN].includes(req.headers.origin);
  if((!receive && !trace && !identity) || req.method!=='POST' || !operations.has(req.url) ||
      res.destroyed || !receiveAuthority(req))return unobserved;
  const dispatch=trace || identity ? action=>withTransportSummary(req.url,res,action,trace) : unobserved;
  if(!receive)return dispatch;
  const collector=createReceivedCollector(), end=res.end;
  const discard=()=>{res.end=end;collector.finish();};
  res.once('close',discard);
  res.end=function(body,...rest) {
    res.off('close',discard);res.end=end;
    return end.call(res,JSON.stringify({...JSON.parse(body),receivedReplies:collector.finish()}),...rest);
  };
  return action=>dispatch(()=>collector.run(action));
}

function runProtectedAction(req,res,permitted,handle) {
  const route=req.url, mode=req.headers['x-lumatess-log'];
  if(req.method!=='POST' || (mode!=='events' && mode!=='reply') || !operations.has(route) || !permitted(req)) return handle(req,res);
  const recorder=createSetupNetworkLog(process.platform,noInventory,{replyDiagnostics:route==='/api/probe' && mode==='reply'});
  const operation=operations.get(route), local=(outcome,fields={})=>({time:new Date().toISOString(),operation,direction:'local',outcome,...fields});
  const requested=local('requested');
  let actionFields;
  // The device handlers return a single JSON string (including playback, which
  // owns its own status and error writer). Leave their status and headers intact.
  const end=res.end;
  res.end=function(body,...rest) {
    res.end=end;
    const {events,discarded,capacity}=recorder.snapshot();
    const fields=actionFields();
    if (fields.playback && !fields.playback.probe) requested.playback=fields.playback;
    events.unshift(requested);
    events.push(local('HTTP result',{code:res.statusCode,...fields}));
    const excess=Math.max(0,events.length-capacity);
    const networkLog={events:excess?events.slice(excess):events,discarded:discarded+excess};
    return end.call(res,JSON.stringify({...JSON.parse(body),networkLog}),...rest);
  };
  return recorder.run(route,read=>{actionFields=read;return handle(req,res);});
}
