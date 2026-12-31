// Drive the real setup HTTP routes with a synthetic Darwin station and a virtual OS decision.
// Only the three consent/inventory routes below can reach this ephemeral loopback server.
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {createStudioServer} from '../../app/src/server.js';
import {createMacWifiAutofill,readMacHints,listMacWifiRows} from '../../app/src/setup-mac.js';
import {smartNetworks} from '../../app/src/setup-smart.js';
const routes=new Set(['setup/capabilities','setup/smart-networks','setup/picker-log','setup/mac-wifi-autofill']);
const key=randomUUID(), list=()=>[{interface:'en7',address:'10.88.254.13',netmask:'255.255.255.0'}];
let elapsed=0,opened,requests=0;
const binding={authorization:()=>opened!==undefined && elapsed-opened>=90000?'allowed':'undecided',
  requestAuthorization(){requests++;opened=elapsed;return 'undecided';},
  snapshot(hints){return JSON.stringify([{interface:'en7',...(hints?{ssid64:'SG9tZQ==',...(binding.authorization()==='allowed'?
    {bssid:'02:00:00:00:fe:03'}:{access:'location-undecided'})}:{})}]);}};
const opts={binding,list};
const server=createStudioServer({desktopModes:true,desktopPlatform:'darwin',
  authorizeClient:req=>req.headers['x-lumatess-session']===key && routes.has(req.url.slice(5)),
  setupOptions:{host:'mac',macWifiAutofill:createMacWifiAutofill({binding}),smartNetworks:()=>smartNetworks({platform:'darwin',
    read:()=>readMacHints(opts),list:()=>listMacWifiRows(opts)})}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base=`http://127.0.0.1:${server.address().port}`;
try {
  for await(const line of createInterface({input:process.stdin})){
    const {path,method,body,ms}=JSON.parse(line);elapsed=ms;
    if(!routes.has(path))throw Error('Non-fixture route');
    const res=await fetch(`${base}/api/${path}`,{method,signal:AbortSignal.timeout(3000),headers:{'x-lumatess-session':key,origin:base,'content-type':'application/json'},
      ...(method==='POST'?{body:JSON.stringify(body)}:{})});
    console.log(JSON.stringify({status:res.status,data:await res.json(),requests}));
  }
} finally {server.closeAllConnections();server.close();}
