// Policy and static wiring only. No setup runner, wizard, listener, device, or store.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as policy from '../app/src/setup-session.js';
const text=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const src=name=>text(`app/src/${name}.js`);
const device=Object.freeze({name:'Desk',macAddress:'02:01:02:03:04:05',ipAddress:'10.7.8.9',
  firmwareVersionLabel:'2.10',port:9999,source:'device-info'});
const probe={ip:device.ipAddress,timeoutMs:10000,setupDevice:device};
const lamp={ip:device.ipAddress,red:0,green:255,blue:0,intensity:32,setupDevice:device};

test('post-setup selection has one ten-second budget on desktop and Android; regular probes are unchanged',async()=>{
  const {setupProbeMs}=await import('../app/public/studio-completion.js');
  assert.equal(setupProbeMs,10000);
  const deadline=policy.followupDeadline;
  // Windows RC4: status arrived at +1984 ms, link recheck still active at +3012 ms.
  assert.equal(deadline(20000,0,true),10000);
  assert.equal(deadline(6200,4000,true),6200);
  assert.equal(deadline(6200,6200,true),6200);
  assert.equal(deadline(20000,12100,false),20000);
  const gate=policy.handoffPermit(device,20000);
  assert.ok(gate.probe(probe,0));
  assert.ok(gate.selected('verified',4100));
  assert.equal(gate.light(lamp,4500),'verified');
  assert.equal(gate.light(lamp,4501),null);
  for(const timeoutMs of [3000,10001,'10000',null]){
    const bad=policy.handoffPermit(device,20000);
    assert.equal(bad.probe({...probe,timeoutMs},0),false);
    assert.equal(bad.selected('verified',4100),false);
    assert.equal(bad.light(lamp,4500),null);
  }
  const session=src('setup-session'),ui=text('app/public/studio-device.js');
  assert.ok(session.includes('followupDeadline(claim.deadline,performance.now(),probe)'));
  assert.ok(ui.includes('timeoutMs:policy.setupProbeMs, setupDevice:device'));
  assert.ok(ui.includes('const body = {ip, timeoutMs:3000}'));
  const android=text('platforms/android-test/src/local/lumatess/preview/SetupCompletion.java');
  const [,ms]=android.match(/static final int PROBE_MS\s*=\s*([\d_]+);/);
  assert.equal(Number(ms.replaceAll('_','')),setupProbeMs);
});

test('receipt gate consumes bad comparisons, requires the selected generation and never reopens',()=>{
  assert.equal(typeof policy.handoffPermit,'function');
  const issue=()=>policy.handoffPermit(device,100);
  for(const bad of [{ip:'10.7.8.10'},{timeoutMs:'3000'},{includeCurrentMode:false},
      ...Object.keys(device).map(k=>({setupDevice:{...device,[k]:null}})),{setupDevice:{...device,other:true}}]){
    const gate=issue();assert.equal(gate.probe({...probe,...bad},99),false);assert.equal(gate.probe(probe,99),false);
  }
  for(const now of [NaN,100,101])assert.equal(issue().probe(probe,now),false);
  for(const bad of [{red:1},{green:0},{blue:1},{intensity:'32'},{extra:true},{setupDevice:{...device,name:'Desk '}}]){
    const gate=issue();assert.ok(gate.probe(probe,1));assert.ok(gate.selected('proof',2));
    assert.equal(gate.light({...lamp,...bad},3),null);assert.equal(gate.light(lamp,4),null);
  }
  for(const stop of ['cancel','early','repeated','expired','missing','late']){
    const gate=issue();assert.ok(gate.probe(probe,1));
    if(stop==='early')assert.equal(gate.light(lamp,2),null);
    if(stop==='repeated')assert.equal(gate.probe(probe,2),false);
    gate.selected(stop==='missing'?null:'proof',stop==='late'?100:3);
    if(stop==='cancel')gate.cancel();
    assert.equal(gate.light(lamp,stop==='expired'?100:4),null);
    assert.equal(gate.light(lamp,5),null);
  }
  const gate=issue();assert.ok(gate.probe(probe,1));assert.ok(gate.selected('proof',2));
  assert.equal(gate.light(lamp,3),'proof');assert.equal(gate.light(lamp,4),null);
});
function order(content,...terms){
  let index=-1;
  for(const term of terms){index=content.indexOf(term,index+1);assert.ok(index>=0,term);}
}
test('desktop arms once at trusted Connect, never at dialog open, automatic return or receipt',()=>{
  const ui=text('app/public/setup-wizard.js'), shell=text('app/public/studio.js');
  assert.equal(ui.split('window.lumatessBeginSetup(').length,2);
  const connect=ui.slice(ui.indexOf("function connectButton("),ui.indexOf('async function lifetime('));
  const form=ui.slice(ui.indexOf('function details(sender)'),ui.indexOf('function connectButton('));
  order(form,"button(actions,'Continue'",'!event.isTrusted','return invalid(password,','saveDraft(');
  assert.doesNotMatch(form,/lumatessBeginSetup|void start\(/);
  order(connect,'!event.isTrusted','!live(token)','!document.hasFocus()','if(!requireDraft())return;',
    "if(window.lumatessBeginSetup(uiNote)!=='ok')","uiNote('handoff-busy')",'return;', 'void start(');
  assert.ok(shell.includes("if (document.hidden && !expectedReturn) leave('handoff-hidden')"));
  assert.ok(shell.includes("window.addEventListener('hashchange',"));
  assert.ok(shell.includes("deviceTools.beginSetup(control.commandEpoch(),nativeHost === 'android' ? code => localLogs?.setupHandoff?.(code) : note)"));
});

test('only the foreground document keeps the operation through the awaited completion',()=>{
  const main=text('platforms/desktop/main.cjs');
  for(const part of ['d.frame===wc.mainFrame', 'X-Lumatess-Visit', 'wc.mainFrame===owner', "window.on('blur'", 'did-navigate-in-page', 'operation?.completing()'])assert.ok(main.includes(part),part);
  const ui=text('app/public/setup-wizard.js');
  const claim=ui.slice(ui.indexOf('async function claim('),ui.indexOf('function result()'));
  assert.equal(claim.indexOf('await releaseSmart()')>claim.indexOf('await window.lumatessCompleteSetup(device)'),true);
  order(claim,"api('setup/claim-device'",'spent=true','await window.lumatessCompleteSetup(device)','current(target,token)','await releaseSmart()','current(target,token)','done(');
  const operation=policy.smartOperation(100,'ap');
  assert.equal(operation.completing(),false);
  assert.equal(operation.protect(1),false);
  operation.claim(operation.id,1);operation.deliver(2);
  assert.equal(operation.protect(3),true);assert.equal(operation.completing(),true);
  operation.revoke();assert.equal(operation.protect(4),false);
});

test('native completion checks canonical peer, contact and ACK; ordinary request policy stays separate',async()=>{
  assert.ok(src('setup-home-find').includes('onVerifiedLink'));
  const {lampAck,matchingStatus}=await import('../app/src/setup-handoff.js');
  const d={name:device.name,firmwareVersionHigh:2,firmwareVersionLow:10,
    firmwareVersion:'2.10',firmwareVersionLabel:'2.10'};
  assert.equal(matchingStatus(device,d),true);
  for(const key of Object.keys(d))assert.equal(matchingStatus(device,{...d,[key]:null}),false);
  for(const hex of ['', '0000', '000010000d0a00', '00000d0a00','000110000d0a','000020000d0a'])
    assert.equal(lampAck(Buffer.from(hex,'hex'),device,false),null);
  assert.equal(lampAck(Buffer.from('00000d0a','hex'),device,false),null);
  assert.deepEqual(lampAck(Buffer.from('00000d0a','hex'),device,true),{ok:true,lightOutcome:'acknowledged',
    responseHex:'00 00 0d 0a',lightAckVerified:true,lightAckFirmware:'2.10'});
  assert.deepEqual(lampAck(Buffer.from('000010000d0a','hex'),device,true),{ok:true,lightOutcome:'acknowledged',responseHex:'00 00 10 00 0d 0a'});
  const wire=src('setup-handoff');
  order(wire,'await checkLink(false)','socket.connect({host:ip','localAddress:localIp','await checkLink(true)',
    'createDeviceStatusPacket()', 'matchingStatus(device,status)','await checkLink(true)', 'createLightPacket(0,255,0,32)',"report('unknown')",'socket.write(');
  for(const part of ['readMacNeighbor','readWindowsNeighbor','readDirectRoute','socket.localAddress!==localIp',
    'socket.remoteAddress!==ip','signal.aborted','performance.now()>=deadline','statusDelayMs','waitForStatus',
    'sent-unverified','socket.destroy()','tcpTraffic'])assert.ok(wire.includes(part),part);
  assert.doesNotMatch(wire,/scanForTittles|sendLightCommand|probeTittle|sendCommandPacket/);
  assert.equal(wire.split('createLightPacket(').length,2);
});

test('setupDevice is intercepted before dispatch and only from the matching desktop claim',()=>{
  const server=src('server'),session=src('setup-session');
  order(server,"if (authorizeClient && !authorizeClient(req))", "req.headers['x-lumatess-visit']", "['ap-return','claim-device'].includes(action) && !visit", 'setup.handle(action,payload,controller.signal,visit)',
    "Object.hasOwn(body,'setupDevice')",'!setup || !visit', 'directLocalRequest(req)', "res.once('close',abort)", 'setup.followup(', 'selection.probe(body.ip,()=>device(');
  order(session,"action==='claim-device'",'j.consumed=true','j.operation.protect(', 'handoffPermit(', "j.method==='smart'",'reportOnly:true','onVerifiedLink');
  for(const part of ['options.smartOperation?.()===j.operation','j.operation.signal','selection.probe(', 'selection.withSelection(',
    'proof.current','permit.probe(','permit.selected(','permit.light(',"await saved('GET')",'inventoryState(', 'current===j',
    'smartLink(', 'sameRadio(', 'clientSignal','transportActive','AbortSignal.timeout(', 'handoff.controller.abort()'])assert.ok(session.includes(part),part);
  assert.match(src('rc-saved'),/guard[?]?[.]*\(items,limit\)/);
  assert.ok(server.includes('setup?.interrupt()'));
});

test('the native handoff cannot regain focus, outlive cancellation or accept incomplete save proof',()=>{
  const session=src('setup-session'),wire=src('setup-handoff');
  const claim=session.slice(session.indexOf("if(action==='claim-device' || action==='ap-return')"));
  order(claim,'j.operation.protect(', 'findHomeDevices(', 'j.operation.waitForHome(');
  assert.ok(session.includes('Promise.race([verify(proof),stopped])'));
  assert.ok(session.includes('claim.link.current()'));
  assert.ok(wire.includes('!pending && complete'));
  assert.ok(wire.includes('await neighbor(context)'));
  for(const method of ['smart','ap']){
    let active=true;
    const op=policy.smartOperation(100,method,()=>active);
    op.claim(op.id,1);op.deliver(2);assert.ok(op.protect(3));
    assert.equal(op.waitForHome(4),method==='ap');
    assert.equal(op.completing(),method!=='ap');
    assert.ok(op.protect(5));active=false;assert.equal(op.waitForHome(6),false);
    op.revoke();active=true;assert.equal(op.protect(7),false);
  }
  const {ipAddress:ip,macAddress:mac,firmwareVersionLabel:firmware}=device;
  for(const name of ['λ'.repeat(11),'a\ud800']){
    const d={ip,mac,name,firmware};assert.equal(policy.receiptDevice(d,d),null);
  }
});

test('an inventory row can veto but never redirect a setup save or displace another Tittle',async()=>{
  const {inventoryRecord}=await import('../app/public/studio-completion.js');
  const record=inventoryRecord(device);
  assert.equal(typeof policy.acceptsSetupSave,'function');
  const accepts=(rows,body=record,limit=2)=>policy.acceptsSetupSave(device,body,rows,limit);
  assert.equal(accepts([]),true);assert.equal(accepts([record]),true);
  assert.equal(accepts([{...record,firmwareVersionLabel:'unknown'}]),true);
  const blank={...record,macAddress:'',firmwareVersion:''};
  assert.equal(accepts([blank]),true);
  for(const patch of [{macAddress:null},{name:'Other'},{firmwareVersion:2.5},{ambiguous:true},{port:8888}])
    assert.equal(accepts([{...blank,...patch}]),false);
  assert.equal(accepts([blank,record]),false);
  assert.equal(accepts([record,record]),false);
  for(const change of [{name:'Other'},{macAddress:'02:01:02:03:04:06'},{firmwareVersionLabel:'2.5'},{ipAddress:'10.7.8.10'}]){
    assert.equal(accepts([{...record,...change}]),false);
    assert.equal(accepts([],{...record,...change}),false);
  }
  assert.equal(accepts([],{...record,migration:true}),false);
  assert.equal(accepts([{...record,ipAddress:'10.7.8.10',macAddress:'02:01:02:03:04:06'}],record,1),false);
  assert.ok(src('server').includes('visit && (!directLocalRequest(req)'));
  assert.ok(text('platforms/desktop/main.cjs').includes("wc.getURL()===origin+'/#settings'"));
  assert.ok(src('setup-session').includes('j.receiptUntil'));
});