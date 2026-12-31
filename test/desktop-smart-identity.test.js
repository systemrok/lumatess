// Offline policy and source contracts only: no wizard, setup runner or socket execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as smart from '../app/src/setup-smart-completion.js';
const text=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const source=name=>text('app/src/'+name+'.js');
const peer=Object.freeze({name:'Desk λ',firmware:'2.10',ip:'192.0.2.12',mac:'02:00:00:00:00:12'});

test('only the exact identity and original deadline can spend the native permit once',()=>{
  assert.equal(typeof smart.finishPermit,'function');
  const controller=new AbortController();
  const issue=(signal=controller.signal)=>smart.finishPermit(peer,100,signal);
  for(const change of [{ip:'192.0.2.13'},{mac:'02:00:00:00:00:13'},{name:'Desk λ '},{firmware:'2.5'}]){
    const permit=issue();
    assert.equal(permit({...peer,...change},99),false);
    assert.equal(permit(peer,99),false);
  }
  assert.equal(issue()(peer,100),false);
  assert.equal(issue()(peer,NaN),false);
  const one=issue();assert.equal(one({...peer},99),true);assert.equal(one(peer,99),false);
  const pending=issue();controller.abort();assert.equal(pending(peer,99),false);
});

test('only the initiating foreground desktop operation can finish; no second approval or arbitrary URL',()=>{
  const main=text('platforms/desktop/main.cjs');
  for(const phrase of ['window.isFocused()', 'render-process-gone', 'did-start-navigation', 'window.isDestroyed()', 'signal.aborted',
    'operation===ticket','ms-settings:network-wifi','ms-settings:privacy-location','x-apple.systempreferences:',
    'event.senderFrame!==wc.mainFrame','new URL(event.senderFrame.url).origin!==origin'])assert.ok(main.includes(phrase),phrase);
  assert.doesNotMatch(main,/showMessageBox|Finish setup for this Tittle|openExternal\(id/);
  assert.ok(text('platforms/desktop/main-mac.cjs').includes("require('./main.cjs')"));
  assert.ok(!source('server').includes("'smart-confirm'"));
  const session=source('setup-session');
  for(const guard of ['current!==job','job.finishAttempted','operation.ready(performance.now())','operation.claim','operation.method!==method'])
    assert.ok(session.includes(guard),guard);
  assert.doesNotMatch(session,/options.confirmSmart|b.confirmSmart|smart-confirming/);
});

test('sender closes UDP before verification, never delegates an endpoint to the user',()=>{
  const tx=source('setup-smart');
  assert.ok(tx.indexOf('await Promise.all(sockets.map(close))')<tx.indexOf('await env.completeSmart('));
  assert.ok(tx.includes('stopAt,confirmSmart'));
  assert.ok(tx.includes('subnet(rows,iface,localIp)(value.ip)'));
  const wire=source('setup-smart-completion');
  const steps=['await identified()', 'await confirmSmart(', 'finishPermit(first', 'open(false)', 'permit(fresh', 'attempted=true;', 's.write(packet)'];
  let index=wire.indexOf('parseDeviceStatus(full)');
  for(const step of steps.slice(0,4)){
    index=wire.indexOf(step,index+1);assert.ok(index>=0,step);
  }
  const send=wire.slice(wire.indexOf("s.once('connect'"),wire.indexOf("s.on('data'"));
  assert.ok(send.includes('await identified()'));
  index=send.indexOf('await identified()');
  for(const step of steps.slice(4)) { index=send.indexOf(step,index+1);assert.ok(index>=0,step); }
  assert.ok(wire.includes('Math.min(stopAt,performance.now()+budgetMs)'));
  assert.ok(wire.includes('firstReply.equals(expectedReply)'));
  assert.ok(wire.includes('first.firmware!==fresh.firmware'));
  assert.ok(wire.includes('length===cap'));
});

test('desktop follows approved Smart/AP states, with an explicit Connect and a separate physical-light handoff',()=>{
  const ui=text('app/public/setup-wizard.js');
  for(const phrase of ['smart-checking','smart-not-sent','completion-unconfirmed','completed','Watch your Tittle',
    'Prepare your Tittle','Turn on your Tittle.', 'white waterfall animation','yellow waterfall animation','Check Wi-Fi',
    'Open Wi-Fi settings','Allow Wi-Fi access','App permissions','Network details','Wi-Fi password',
    'Connect your Tittle','Access point address (BSSID)','Yes, finish setup','Not yet','Return to your home Wi-Fi',
    'Connecting to your Tittle…','Finishing setup…','Setup complete','Your Tittle should now glow green.',
    'MAC address','IP address','Firmware','Tittle name','lamp-unconfirmed','lamp-not-sent','select-failed','save-failed',
    "Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area","['blue','orange','purple']",
    'When the purple waterfall animation ends on your Tittle, choose Continue.',"location.hash='#lamp'"])assert.ok(ui.includes(phrase),phrase);
  assert.doesNotMatch(ui,/smart-confirming|Finish setup for this Tittle|resend|resent|localStorage|sessionStorage|setup\/ap-choose/i);
  assert.equal(ui.split("api('setup/start'").length,2);
  assert.equal(ui.split('window.lumatessCompleteSetup(').length,2);
  assert.ok(ui.includes("connectButton(token,label='Connect')") && ui.includes("button(actions,label,event=>"));
  assert.ok(ui.includes("button(actions,'Continue',returnHome"));
  assert.ok(ui.includes("window.addEventListener('focus'"));
  assert.ok(ui.includes('window.lumatessBeginSetup(uiNote)') && ui.includes('window.lumatessCancelSetup()'));
  assert.ok(ui.includes("api('setup/claim-device'"));
  assert.ok(ui.includes('waterfall(') && ui.includes('cleanup()'));
});

import {readDirectRoute} from '../app/src/setup-ap-completion.js';

test('an effective Windows gateway or ambiguous lookup defeats even a matching cached neighbor',async()=>{
  const ctx={interface:'Fixture',ip:'10.1.0.24',localIp:'10.1.0.7',netmask:'255.255.255.0'};
  const shared={InterfaceIndex:7,InterfaceAlias:'Fixture'};
  const src={...shared,IPAddress:ctx.localIp};
  const hop={...shared,NextHop:'0.0.0.0',DestinationPrefix:'10.1.0.0/24'};
  const direct=rows=>readDirectRoute(ctx,{platform:'win32',root:'C:/Windows',run:async()=>({stdout:JSON.stringify(rows)})});
  assert.equal(await direct([src,hop]),true);
  for(const bad of [[src,{...hop,DestinationPrefix:ctx.ip+'/32',NextHop:'10.1.0.1'}],[src,hop,hop],[src,{...hop,InterfaceIndex:8}],[]]){
    assert.equal(await direct(bad),false);
  }
  const runner=source('setup-smart'),wire=source('setup-smart-completion');
  assert.ok(runner.includes('readDirectRoute(ctx)'));
  assert.ok(runner.includes("env.platform==='win32'"));
  assert.ok(runner.includes('netmask:sender.netmask'));
  assert.ok(wire.includes('await onLink(lifetime.signal)===true && live()'));
});

import * as sessions from '../app/src/setup-session.js';

test('a native operation needs delivery, is claimed once, and is revocable without HTTP',async()=>{
  assert.equal(typeof sessions.smartOperation,'function');
  const {smartOperation}=sessions;
  for(const stage of ['offered','claimed','delivered']){
    const op=smartOperation(100);
    assert.equal(op.claim('wrong',5),false);
    assert.equal(op.deliver(6),false);
    if(stage!=='offered'){
      assert.equal(op.claim(op.id,10),true);assert.equal(op.claim(op.id,11),false);
      assert.equal(op.ready(12),false);
      if(stage==='delivered'){
        assert.equal(op.deliver(20),true);assert.equal(op.deliver(21),false);
        assert.equal(op.ready(22),true);assert.equal(op.ready(100),false);
      }
    }
    op.revoke();assert.ok(op.signal.aborted);assert.equal(op.ready(30),false);
    assert.equal(op.deliver(31),false);assert.equal(op.claim(op.id,32),false);
    assert.equal(await op.delivery,stage==='delivered');
  }
  const late=smartOperation(100);assert.ok(late.claim(late.id,20));assert.equal(late.deliver(100),false);late.revoke();
});

test('native setup channel is confined to fixed settings and the lifetime of its own operation',()=>{
  const main=text('platforms/desktop/main.cjs');
  assert.ok(main.includes('smart-visit.cjs'));
  assert.ok(text('platforms/desktop/build_windows.py').includes('platforms/desktop/smart-visit.cjs'));
  const bridge=text('platforms/desktop/smart-visit.cjs');
  assert.ok(!/confirmSmart|beforeFinish|password|ssid|fetch\(/i.test(bridge));
  assert.ok(main.includes('event.senderFrame!==wc.mainFrame'));
  assert.ok(main.includes('operation.revoke()'));
  const session=source('setup-session');
  assert.ok(session.includes('await operation.delivery'));
  assert.ok(session.includes('operation.ready(performance.now())'));
  assert.ok(source('setup-smart').includes('options.stopAt'));
  const ui=text('app/public/setup-wizard.js');
  assert.ok(ui.includes('await releaseSmart()'));
  assert.ok(ui.includes('Cancellation could not be confirmed'));
});

test('only a matching confirmed native receipt may authorize the shell; status and discovery cannot save',()=>{
  const session=source('setup-session');
  assert.doesNotMatch(session,/saveDevice|ap-choose|savePending/);
  for(const guard of ["action==='claim-device'",'j.consumed=true','j.operation.ready(performance.now())',
    "j.state!=='ap-completed'",'r.devices.length!==1','j.reportMac','j.reportName','result?.ambiguous===true',
    'result.mac?.toLowerCase()===device.mac',"source:'device-info'",'port:9999'])assert.ok(session.includes(guard),guard);
  assert.ok(source('setup-ap-completion').includes('firmware:status.firmwareVersionLabel'));
  assert.ok(source('setup-ap').includes('!authorized()'));
  assert.ok(source('setup-ap').includes('!first.equals(data)'));
  const server=source('server');
  assert.ok(server.includes("['win32','darwin'].includes(desktopPlatform)"));
  assert.ok(server.includes("'claim-device'"));
});

test('exact report identity and supported firmware are required for the projected device',()=>{
  const match=sessions.receiptDevice;
  assert.equal(typeof match,'function');
  const expected={ip:'10.1.0.3',name:'Desk',mac:'02:01:02:03:04:05'};
  const verified={...expected,firmware:'2.10',secret:'unused'};
  assert.deepEqual(match(expected,verified),{name:'Desk',ipAddress:expected.ip,macAddress:expected.mac,firmwareVersionLabel:'2.10',port:9999,source:'device-info'});
  for(const change of [{ip:'10.1.0.4'},{name:'Desk '},{mac:'02:01:02:03:04:06'},{firmware:'2.2'},{firmware:undefined}])
    assert.equal(match(expected,{...verified,...change}),null);
  assert.equal(match({},verified),null);
  assert.equal(match({...expected,firmware:'2.5'},verified),null);
});

test('revocation at the original cutoff preserves finish evidence before timeout or cancellation',()=>{
  const status=sessions.stoppedSmart;
  assert.equal(typeof status,'function');
  for(const now of [99,100,110]){
    assert.equal(status({},now,100),now<100?'cancelled':'timed-out');
    assert.equal(status({identified:peer},now,100),'smart-not-sent');
    assert.equal(status({identified:peer,finishAttempted:true},now,100),'completion-unconfirmed');
  }
  assert.ok(source('setup-session').includes('stoppedSmart(job,performance.now(),stopAt)'));
  assert.ok(source('setup-smart-completion').includes('await onLink(lifetime.signal)!==true'));
});

test('a refused native start never locks out AP; cancellation loss allows one read, never another write',()=>{
  const ui=text('app/public/setup-wizard.js');
  const start=ui.slice(ui.indexOf('async function start(payload)'),ui.indexOf('function done('));
  const refusal=start.slice(start.indexOf('if(id===false)'),start.indexOf('ticket=id'));
  assert.ok(refusal.includes('choose();'));
  assert.ok(refusal.includes('No Wi-Fi details were sent.'));
  assert.ok(refusal.includes('return;') && !refusal.includes('unknownStart'));
  const cancel=ui.slice(ui.indexOf('async function cancelJob()'),ui.indexOf("dialog.addEventListener('cancel'"));
  assert.equal(cancel.split('setup/status?id=').length,2);
  assert.equal(cancel.split('setup/cancel').length,2);
  assert.ok(cancel.includes('job===target') && cancel.includes('step===token'));
});

test('a native ticket binds its method, owner, delivery and live focus',()=>{
  let front=true;
  const op=sessions.smartOperation(100,'ap',()=>front);
  assert.equal(op.method,'ap');
  assert.equal(op.claim(op.id,1),true);
  assert.equal(op.deliver(2),true);
  front=false;assert.equal(op.ready(3),false);
  op.revoke();front=true;assert.equal(op.ready(4),false);
  const late=sessions.smartOperation(100,'smart',()=>false);
  assert.equal(late.claim(late.id,1),false);
});

import * as radios from '../app/src/setup-smart.js';
const {sameRadio}=radios;
test('manual entry only fills withheld hints on an eligible sender and cannot contradict observations',()=>{
  const row={choice:'x',band:'2.4',interface:'wifi',localIp:'10.0.0.8',ssid:'Home',bssid:'02:aa:bb:cc:dd:01'};
  assert.equal(sameRadio(row,row,row),true);
  assert.equal(sameRadio({...row,bssid:''},{...row,bssid:''},row),true);
  for(const change of [{ssid:'Other'},{bssid:'02:aa:bb:cc:dd:02'},{bssid:''},{localIp:'10.0.0.9'},{interface:'Other'},{blocked:true}])
    assert.equal(sameRadio(row,{...row,...change},row),false);
  assert.equal(sameRadio(row,row,{...row,ssid:'Wrong'}),false);
  assert.equal(sameRadio(row,row,{...row,ssid:'Tittle-AP'}),false);
});
test('Smart stops transmitting and collects competing answers before independent verification',()=>{
  const tx=source('setup-smart');
  for(const term of ['first.ip!==value.ip','first.mac!==value.mac','ambiguous:true','!armed','await options.recheckRadio()',
    'options.authorized()','const onLink=async','env.clear(next)'])assert.ok(tx.includes(term),term);
  const session=source('setup-session');
  assert.ok(session.includes('sameRadio('));
});

test('radio checks require positive band evidence and reject contradictory observations',async()=>{
  const row={interface:'radio',address:'10.7.7.2',netmask:'255.255.255.0'};
  const observe=async records=>radios.smartNetworks({platform:'win32',list:()=>[row],read:async()=>records});
  const record={interface:row.interface,localIp:row.address,ssid64:'SG9tZQ==',bssid:'02:11:22:33:44:55'};
  assert.equal((await observe([])).length,0);
  assert.equal((await observe([record,record])).length,0);
  assert.equal((await observe([{...record,frequencyMHz:5220}]))[0].crossBand,true);
  for(const extra of [{},{channel:44},{frequencyMHz:5220,band:'2.4'},{otherBand:true},{band:'2.4',bssidReason:'association-changed'},{band:'2.4',ssid64:'VGl0dGxlLUFQ'}])
    assert.equal((await observe([{...record,...extra}]))[0].blocked,true);
  assert.ok(text('platforms/desktop/mac-wifi.m').includes('kCWChannelBand2GHz'));
  assert.ok(source('setup-mac').includes('r.otherBand===true'));
});

test('return checks never submit credentials; post-confirmation authority is one-shot and cancel invalidates it',()=>{
  const ui=text('app/public/setup-wizard.js');
  const claim=ui.slice(ui.indexOf('async function claim('),ui.indexOf('function result()'));
  let prior=-1;
  for(const guard of ['revoked || spent','setup/claim-device','current(target,token)','spent=true','current(target,token)','document.hasFocus()','window.lumatessCompleteSetup(device)','current(target,token)']){
    prior=claim.indexOf(guard,prior+1);assert.ok(prior>=0,guard);
  }
  assert.ok(ui.includes("onReturn(checkAP)") && ui.includes('onReturn(claim)'));
  assert.ok(ui.includes('if(!event.isTrusted || !live(token) || job') && ui.includes('if(!revoked){revoked=true;window.lumatessCancelSetup();}'));
  assert.ok(source('setup-home-find').includes('if(reportOnly)return answer(true)'));
  assert.ok(ui.includes('if(!live(token) || document.hidden || !document.hasFocus())return;'));
});