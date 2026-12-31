import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as policy from '../app/public/studio-completion.js';
const src = path => readFileSync(new URL('../'+path, import.meta.url),'utf8');
const wizard = src('app/public/setup-wizard.js'), session = src('app/src/setup-session.js');

test('BSSID edits group hex without discarding invalid input or truncating extra digits',()=>{
  assert.deepEqual(policy.formatRadio('aa-bB 00112233',5),{text:'AA:BB:00:11:22:33',caret:5});
  assert.deepEqual(policy.formatRadio('aa:bb:c',7),{text:'AA:BB:C',caret:7});
  for (const value of ['aa#bb','a'.repeat(13),' '.repeat(65)]) assert.equal(policy.formatRadio(value,0),null);
});
test('AP home return is bounded, visit-bound and never renewed by a claim',()=>{
  for (const path of ['app/src/setup-session.js','app/src/server.js','platforms/desktop/main.cjs','app/public/setup-wizard.js'])
    assert.ok(src(path).includes('ap-return'),path);
  assert.equal(session.split('j.returnUntil=').length,2);
  assert.ok(session.includes('homeDeadline(j.operation.stopAt,now)'));
  assert.ok(session.includes('performance.now()<j.returnUntil'));
  assert.ok(src('app/public/studio.js').includes("dialog.dataset.apReturn === 'waiting'"));
  assert.ok(wizard.includes('delete dialog.dataset.apReturn'));
});
test('manual targets are not sender proof and confirmed is not complete',()=>{
  assert.ok(session.includes('!pinned.ssid || !pinned.bssid'));
  assert.ok(wizard.includes('sender.crossBand'));
  const ap=wizard.slice(wizard.indexOf('async function checkAP()'),wizard.indexOf('async function checkSmart('));
  assert.ok(ap.includes('Connected to the temporary hotspot') && ap.includes('connectButton(step)'));
  assert.doesNotMatch(ap,/passwordWarning|Only continue if you trust this hotspot/);
  assert.ok(wizard.slice(wizard.indexOf('function details(sender)'),wizard.indexOf('function connectButton(')).includes('passwordWarning();'));
  assert.ok(wizard.includes('Do you see the purple waterfall animation on your Tittle?'));
  assert.ok(wizard.includes("key==='ok'?'Setup complete':'Setup confirmed'"));
  assert.ok(wizard.includes('Use Probe and select in Settings.'));
});

test('shared phase clocks include verification and cannot extend the operation',async()=>{
  const {homeDeadline,followupDeadline}=await import('../app/src/setup-session.js');
  assert.equal(homeDeadline(300000,20000),140000);
  assert.equal(homeDeadline(300000,203000),300000);
  assert.equal(homeDeadline(300000,300000),null);
  assert.equal(homeDeadline(Infinity,100),null);
  assert.equal(followupDeadline(25000,5000,false),15000);
  assert.equal(followupDeadline(8000,5000,false),8000);
  assert.equal(policy.setupTiming.receipt,20000);
  assert.equal(policy.setupTiming.lamp,10000);
});
test('Android cancellation reports an allowlisted cause, not a browser event or exception',()=>{
  const js=src('platforms/android-test/studio/android.js');
  for(const reason of ['handoff-hidden','handoff-route','handoff-preference','handoff-error'])
    assert.ok(js.includes(`invalidate('${reason}')`));
  assert.ok(js.includes('window.lumatessCancelSetup?.(reason)'));
});

test('desktop and Android bind the same monotonic phase limits, including time before publication',()=>{
  const java=name=>src(`platforms/android-test/src/local/lumatess/preview/${name}.java`).replaceAll('_','');
  const ap=java('ApProvision'), smart=java('SmartProvision'), receipt=java('SetupCompletion');
  const desktop=src('platforms/desktop/main.cjs'), send=src('app/src/setup-smart.js'), transport=src('app/src/setup-ap.js');
  assert.ok(desktop.includes("id==='smart'?60000:300000"));
  for(const tag of ['TOTALMS=60000','TXMS=45000','drainReports(2000)'])assert.ok(smart.includes(tag),tag);
  for(const tag of ['env.now()+60000','env.now()-start>=45000','first),2000'])assert.ok(send.includes(tag),tag);
  for(const tag of ['connect+300000','now+120000','now+70000','45000,75000,30000,5000'])assert.ok(ap.includes(tag),tag);
  for(const tag of ['apReportMs = 45000','apPurpleWindowMs = 75000','apFinishMs = 70000','Math.min(stepMs, 5000)'])assert.ok(transport.includes(tag),tag);
  for(const [key,ms] of [['PROBEMS',policy.setupTiming.selection],['LAMPMS',policy.setupTiming.lamp],['RETURNMS',policy.setupTiming.receipt]])assert.ok(receipt.includes(`${key}=${ms};`));
  assert.ok(java('ApSetupActivity').includes('wifi.limitCompletion(homeDeadline)'));
  assert.ok(smart.includes('wifi.startReceipt()') && java('ApSetupActivity').includes('wifi.startReceipt()'));
  assert.ok(session.includes('Math.min(j.returnUntil,performance.now()+setupTiming.receipt)'));
  assert.ok(src('app/src/network-log.js').includes("'unknown-band':"));
});

test('AP drains late callbacks on both platforms and never replaces the chosen report',()=>{
  const js=src('app/src/setup-ap.js'), android=src('platforms/android-test/src/local/lumatess/preview/ApProvision.java');
  assert.ok(js.includes('reports.seal()') && js.includes('drainMs = 1000'));
  assert.ok(android.includes('finishAttempted?1000:500') && android.includes('++duplicateCount>16'));
});

test('an ACK survives conflicts even while a cancellation resolves',()=>{
  assert.ok(session.includes("result.completion==='confirmed'?'confirmed-conflict':'ambiguous'"));
  assert.ok(wizard.slice(wizard.indexOf('async function cancelJob')).includes("if(job.state==='confirmed-conflict')return done('confirmed-conflict')"));
});
test('native store checks the original row before normalizing legacy records',async t=>{
  const {createSavedStore}=await import('../app/src/rc-saved.js');
  const {acceptsSetupSave}=await import('../app/src/setup-session.js');
  const {mkdtemp,rm,writeFile,readFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'saved-policy-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=createSavedStore(dir),path=join(dir,'saved-tittles.json');
  const device={ipAddress:'10.7.1.3',name:'Desk',macAddress:'02:ab:11:22:33:44',firmwareVersionLabel:'2.10',port:9999,source:'device-info'};
  const record=policy.inventoryRecord(device);
  const guard=(rows,max)=>{if(!acceptsSetupSave(device,record,rows,max))throw Error('conflict');};
  for(const invalid of [{macAddress:null},{port:9876},{ambiguous:true},{customName:true}]){
    const raw=JSON.stringify([{...record,macAddress:'',...invalid}]);
    await writeFile(path,raw);
    await assert.rejects(store('POST',record,guard),/conflict/);
    assert.equal(await readFile(path,'utf8'),raw);
  }
  await writeFile(path,JSON.stringify([{...record,macAddress:''}]));
  await store('POST',record,guard);
  assert.equal(policy.inventoryState(device,await store('GET')),'saved');
});