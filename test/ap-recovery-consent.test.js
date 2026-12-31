// Pure policy and source wiring only. No wizard, network or provisioning.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as policy from '../app/src/setup-session.js';
const source=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const device={ipAddress:'10.1.2.3',macAddress:'60:01:02:03:04:05',name:'Desk',firmwareVersionLabel:'2.10',port:9999,source:'device-info'};
const probe={ip:device.ipAddress,timeoutMs:10000,setupDevice:device};
const light={ip:device.ipAddress,red:0,green:255,blue:0,intensity:32,setupDevice:device};
test('verified handoff grants one automatic green command, never a second one',()=>{
  const make=()=>policy.handoffPermit(device,100);
  function selected(){const p=make();assert.ok(p.probe(probe,1));assert.ok(p.selected('fresh',2));return p;}
  const p=selected();assert.equal(p.light(light,3),'fresh');assert.equal(p.light(light,4),null);
  for(const t of [100,101,NaN])assert.equal(selected().light(light,t),null);
  const before=make();assert.equal(before.light(light,1),null);assert.equal(before.probe(probe,2),false);
  for(const wrong of [{ip:'10.1.2.4'},{green:254},{intensity:33},{setupDevice:{...device,name:'Other'}}]){
    const q=selected();assert.equal(q.light({...light,...wrong},3),null);assert.equal(q.light(light,4),null);
  }
  const stale=selected();stale.cancel();assert.equal(stale.light(light,7),null);
  assert.equal('allowGreen' in p,false);
});
test('only a transport-proven missing ACK with a report or verified hotspot pair permits home recovery',()=>{
  assert.equal(typeof policy.canRecoverAP,'function');
  const j={method:'ap',attempted:true,interfaceId:'radio',hotspot:'62:01:02:03:04:05',purpleConfirmed:true};
  const r={completion:'unconfirmed',finishAttempted:true,recoveryEligible:true,ip:null};
  const check=(a={},b={})=>policy.canRecoverAP({...j,...a},{...r,...b});
  assert.ok(check());
  const report={ip:device.ipAddress,mac:device.macAddress,name:device.name};
  assert.ok(check({purpleConfirmed:false},report));
  assert.ok(check({purpleConfirmed:false,hotspot:null},report));
  for(const invalid of [{attempted:false},{method:'smart'},{interfaceId:null},{hotspot:null},{hotspot:device.macAddress},{ambiguous:true},{purpleConfirmed:false}])assert.ok(!check(invalid));
  for(const invalid of [{completion:'confirmed'},{completion:'not-sent'},{finishAttempted:false},{recoveryEligible:1},{incompleteReport:true},{ambiguous:true},{name:'partial'},{mac:device.macAddress},{ip:device.ipAddress},{...report,mac:'60:01:02:03:04:06'},{...report,ip:'127.0.0.1'}])assert.ok(!check({},invalid));
});
test('desktop rejoin challenge is per prompt and per foreground visit; recovery shares the verified handoff',()=>{
  const s=source('app/src/setup-session.js'),server=source('app/src/server.js'),main=source('platforms/desktop/main.cjs');
  for(const file of [s,server,main])assert.doesNotMatch(file,/ap-green|allowGreen/);
  for(const action of ['ap-rejoin']){
    assert.ok(main.includes(`/api/setup/${action}`));assert.ok(server.includes(`'${action}'`));
    assert.ok(s.includes(`action==='${action}'`));
  }
  assert.equal(typeof policy.rejoinPrompt,'function');
  const p=policy.rejoinPrompt(), newer=policy.rejoinPrompt();
  assert.notEqual(p.id,newer.id);
  assert.equal(p.accept(newer.id),false);assert.equal(p.accept(p.id),true);assert.equal(p.accept(p.id),false);
  newer.cancel();assert.equal(newer.accept(newer.id),false);
  for(const text of ['onRejoin:', 'job.rejoin?.cancel()', 'canRecoverAP(job,result)', 'ap-recovery-offered',
    'owns(claim,visit)', 'handoffPermit(device,deadline)', "if(j.recovery)trace('recovery-green')",
    'home-recovery-verified', 'j.recovery===true', 'b.recovery!==true'])assert.ok(s.includes(text),text);
  const sequence=s.slice(s.indexOf("if(action==='claim-device'"));
  assert.ok(sequence.indexOf('b.recovery!==true')>=0 && sequence.indexOf('b.recovery!==true')<sequence.indexOf('findHomeDevices('));
});
test('desktop rejoin keeps watching local job expiry without auto-submitting the prompt',()=>{
  const ui=source('app/public/setup-wizard.js');
  const rejoin=ui.slice(ui.indexOf("case 'ap-rejoin':"),ui.indexOf("case 'ap-incomplete-ack':"));
  assert.match(rejoin,/cancelButton\(\);\s*break;\s*\}\s*$/);
  assert.match(ui,/\}\s*schedule\(\);\s*\}\s*function schedule\(/);
  assert.match(ui,/if\(!current\(target,token\)\)return;\s*accept\(data\);/);
  assert.match(ui,/job\.prompt===target\.prompt[^;]+schedule\(\);else result\(\);/);
  assert.equal(rejoin.match(/api\('setup\/ap-rejoin'/g)?.length,1);
  assert.match(rejoin,/if\(!event\.isTrusted[^;]+return;[\s\S]*api\('setup\/ap-rejoin'/);
});

test('eligible recovery uses the normal return and live selection; only Lamp ACK earns ready',()=>{
  const ui=source('app/public/setup-wizard.js'), device=source('app/public/studio-device.js'), shell=source('app/public/studio.js');
  assert.doesNotMatch(ui+shell,/recoveryChoice|Check green Lamp|Discover and save|ap-green|AP finish was not confirmed/);
  assert.match(ui,/case 'ap-recovery-offered':return watch\(\)/);
  assert.match(ui,/case 'ap-rejoin':[\s\S]*setup\/ap-rejoin/);
  assert.match(ui,/onReturn\(claim\)[\s\S]+async function claim\(\)[\s\S]+data\.recovery!==true[\s\S]+validIdentity[\s\S]+await window\.lumatessCompleteSetup\(device\)/);
  assert.match(ui,/key==='ok'\?'Tittle connected and ready':'Check your Tittle'/);
  assert.match(ui,/if\(key==='ok'\)node\(image/);
  const hook=device.slice(device.indexOf('if (!stillSelected())'),device.indexOf('return control.setupLamp'));
  assert.match(hook,/sameCommand\(selectedEpoch\)[\s\S]+hasFocus\(\)/);
  assert.doesNotMatch(hook,/await recovery/);
});
test('recovery diagnostics are timestamped, correlated and allowlisted without arbitrary data',async()=>{
  const {createSetupNetworkLog}=await import('../app/src/network-log.js');
  for(const platform of ['win32','darwin']){
    const log=createSetupNetworkLog(platform,()=>({})),trace=log.beginSetup('ap');
    const codes=['ap-link-lost','rejoin-check','rejoin-verified','report-rearmed','report-address-changed',
      'report-cycle-expired','report-received','finish-written','finish-reply-started','finish-reply-eof','finish-reply-lost',
      'finish-reply-timeout','finish-reply-mismatch','ap-recovery-offered','home-recovery-requested',
      'home-recovery-verified','recovery-green'];
    for(const code of codes)trace(code,{message:'private sentinel'});
    trace('private sentinel');
    const {events}=log.snapshot();assert.equal(events.length,codes.length);
    assert.equal(new Set(events.map(e=>e.outcome.split(' (+')[0])).size,codes.length);
    assert.ok(events.every(e=>e.operation==='AP setup' && e.operationId===events[0].operationId && Number.isFinite(Date.parse(e.time))));
    assert.doesNotMatch(JSON.stringify(events),/private sentinel/);
  }
});
