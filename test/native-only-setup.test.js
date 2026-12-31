// No listener, credentials, offer, wizard or device. Exercise the real request gate.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {createStudioServer} from '../app/src/server.js';
const path=name=>new URL('../'+name,import.meta.url);
const text=name=>readFileSync(path(name),'utf8');

for(const [local,peer] of [['127.0.0.1','127.0.0.1'],['192.168.8.3','192.168.8.9']]){
  test(`Web setup remains unavailable with legacy opt-ins on ${local}`,async t=>{
    const host=local+':5177',origin='http://'+host;
    const overrides={LUMATESS_HOST:local,LUMATESS_PUBLIC_ORIGIN:local===peer?undefined:origin,
      LUMATESS_ENABLE_WEB_SMART:'1',LUMATESS_SMART_CLIENT:peer,LUMATESS_ENABLE_LAN_SMART:'1'};
    const set=(k,v)=>{if(v===undefined)delete process.env[k];else process.env[k]=v;};
    for(const [key,value] of Object.entries(overrides)){
      const prior=process.env[key];t.after(()=>set(key,prior));set(key,value);
    }
    const server=createStudioServer();assert.equal(server.listening,false);
    const [handle]=server.listeners('request');
    async function check(action,method,status){
      const headers={host,origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
      const req={method,url:'/api/setup/'+action,headers,rawHeaders:Object.entries(headers).flat(),
        socket:{localAddress:local,remoteAddress:peer,localPort:5177}};
      let code,data,cache,read=false;
      req.iterator=()=>{read=true;throw Error('Unexpected body read');};
      await handle(req,{setHeader(k,v){if(k.toLowerCase()==='cache-control')cache=v;},
        writeHead(n){code=n;},end(body){data=JSON.parse(body);}});
      assert.equal(code,status,action);assert.equal(cache,'no-store');assert.equal(read,false);
      if(action==='capabilities')assert.deepEqual(data,{enabled:false});
    }
    await check('capabilities','GET',200);
    await check('lan-link','GET',404);
    for(const name of ['start','status','cancel','smart-prepare','smart-radios','ap-prepare','ap-return','claim-device','web/start','web/status','web/finish','web/delivered','web/cancel','web/receipt'])
      await check(name,'POST',404);
  });
}

test('Node and Docker have no Web setup entry, service, sender opt-in or deployment overlay',()=>{
  for(const name of ['app/public/web-smart.js','app/src/web-smart.js','deploy/lan-smart/overlay.mjs','deploy/lan-smart/ingress.mjs'])
    assert.equal(existsSync(path(name)),false,name);
  for(const name of ['app/src/server.js','app/public/setup-wizard.js','app/src/rc-static.js','app/src/setup-smart.js',
    '.dockerignore','deploy/compose.yaml','deploy/compose.lan.yaml','deploy/Dockerfile','deploy/README.md','.github/docs/node-setup.md','README.md'])
    assert.doesNotMatch(text(name),/web-smart\.js|webSmart|LUMATESS_ENABLE_(WEB|LAN)_SMART|LUMATESS_SMART_CLIENT|iproute2-minimal|Optional Web Smart setup/i,name);
  const compose=text('deploy/compose.lan.yaml');
  for(const guard of ['network_mode: host','cap_drop: [ALL]','no-new-privileges:true','LUMATESS_LAN_BRIDGE'])assert.ok(compose.includes(guard));
  assert.ok(text('app/src/server.js').includes("setupOptions && typeof authorizeClient==='function'"));
  assert.ok(text('app/public/setup-wizard.js').includes('window.lumatessSmartVisit'));
});
