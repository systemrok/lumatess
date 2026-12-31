// Static Android wiring and Logs only. Never import a wizard or run a transport.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installLocalLogs} from '../app/public/local-logs.js';

const read = name => readFileSync(new URL('../'+name,import.meta.url),'utf8').replaceAll('\r\n','\n');
const java = name => read('platforms/android-test/src/local/lumatess/preview/'+name+'.java');
function viewer(snapshot,standalone=true,edition='android') {
  const buttons=[{}, {focus(){}}, {}], dialog=new EventTarget();
  let copied,selected;
  const textarea={focus(){},select(){selected=this.value;}};
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new Event('close'));};
  const panel={querySelectorAll:()=>buttons,querySelector:key=>({dialog,textarea,input:new EventTarget()})[key]};
  const win=Object.assign(new EventTarget(),{location:new URL('https://offline.lumatess.invalid/studio.html'),
    lumatessSetupLog:snapshot,fetch:()=>assert.fail('Logs must not start requests')});
  const logs=installLocalLogs({documentElement:{dataset:{helpEdition:edition,androidStandalone:String(standalone),androidBuild:'65'}},
    defaultView:win,querySelector:()=>null,createElement:()=>panel,getElementById:()=>({append(){}}),
    execCommand:cmd=>{assert.equal(cmd,'copy');copied=selected;return true;}});
  return {win,logs,open(){buttons[0].onclick();},close(){buttons[2].onclick();},read(){
    buttons[1].onclick();assert.equal(copied,textarea.value);return copied;
  }};
}

test('AP listener open failures carry only a native stage and bounded errno',()=>{
  const v=viewer(['AP REPORT_OPEN_RETRY','AP REPORT_OPEN_BIND|98','AP REPORT_OPEN_NETWORK|0',
    'SMART REPORT_OPEN_BIND|98','AP REPORT_OPEN_BIND|99999','AP REPORT_OPEN_BIND|98|secret',
    'AP REPORT_OPEN_BIND|private','AP REPORT_OPEN_BIND|-1'].map(s=>'1790000000000 '+s).join('\n'));
  v.open();const text=v.read();
  assert.match(text,/AP \| REPORT_OPEN_RETRY/);
  assert.match(text,/AP \| REPORT_OPEN_BIND \| errno: 98/);
  assert.match(text,/AP \| REPORT_OPEN_NETWORK \| errno: unavailable/);
  assert.equal(text.match(/REPORT_OPEN_BIND/g)?.length,1);
});

test('home scan summary exposes only bounded AP counters and distinct stop reasons',()=>{
  const events=['HOME_NO_RESPONSES','HOME_INVALID_REPLIES','HOME_NO_PAIR','HOME_CONFLICT','HOME_INVALID_ROW','HOME_ROUTE_FILTERED','HOME_CHANGED','HOME_SCAN_LIMIT','HOME_SCAN_ERROR'];
  const v=viewer(['AP HOME_SCAN|3|12|7','AP HOME_SCAN|4|1|0','AP HOME_SCAN|1|2|3',
    'SMART HOME_SCAN|2|6|1','AP HOME_SCAN|1|9|2|secret','AP HOME_SCAN|1|secret|0',
    ...events.map(x=>'AP '+x)].map(s=>'1790000000000 '+s).join('\n'));
  v.open();const text=v.read();
  assert.match(text,/HOME_SCAN \| Sends: 3 \| Replies: 12 \| Rejected: 7/);
  assert.equal(text.match(/HOME_SCAN \|/g)?.length,1);
  for(const event of events)assert.ok(text.includes('AP | '+event),event);
  assert.doesNotMatch(text,/secret/);
});

test('replacement standalone Logs shows and copies the latest native snapshot without replay',()=>{
  const when=new Date(2026,0,3,12,34,56,789).getTime();
  const snapshot=[`${when} SMART ENTRY_OPEN`,`${when} AP WIFI_BLOCKED VPN`,
    `${when} AP WIFI_OBSERVED|My Wi-Fi|ac:12:34:56:78:90`,`${when} AP WIFI_BLOCKED secret`,
    `${when} SMART secret`,`${when} AP WIFI_OBSERVED|secret|ad:12:34:56:78:90`,
    `${when} AP WIFI_OBSERVED|secret\u202e|`,`${when} AP ENTRY_OPEN|secret|`].join('\n');
  const v=viewer(snapshot);v.open();
  const text=v.read();
  assert.match(text,/12:34:56\.789 \| Setup \| Smart \| ENTRY_OPEN/);
  assert.match(text,/Setup \| AP \| WIFI_BLOCKED \| VPN/);
  assert.match(text,/Setup \| AP \| WIFI_OBSERVED \| SSID: My Wi-Fi \| BSSID: ac:12:34:56:78:90/);
  assert.doesNotMatch(text,/secret/);
  v.win.lumatessSetupLog=snapshot+`\n${when} SMART ENTRY_CANCELLED`;
  v.win.dispatchEvent(new Event('lumatess-setup-log'));
  assert.match(v.read(),/ENTRY_CANCELLED/);
  v.close();v.open();assert.equal(v.read().split('ENTRY_CANCELLED').length,2);
  for(const hidden of [viewer(snapshot,false),viewer(snapshot,true,'web'),viewer(snapshot.repeat(500))]){
    hidden.open();assert.doesNotMatch(hidden.read(),/Setup \||secret/);
  }
});

test('host publishes only to its current offline view on ordinary return and after completion',()=>{
  const host=java('StudioActivity');
  assert.ok(host.includes('JSONObject.quote(SetupLog.snapshot())'));
  assert.ok(host.includes('window.lumatessSetupLog=') && host.includes('lumatess-setup-log'));
  assert.match(host.split('void onPageFinished')[1].split('@Override')[0],/if\(offline && web==v\)publishSetupLog\(\);[\s\S]*completion==null/);
  assert.ok(host.split('private void done()')[1].split('private void open(')[0].includes('publishSetupLog();'));
  assert.doesNotMatch(java('LanServer')+java('PinnedHttp'),/SetupLog/);
});

function has(source,...markers) {
  for(const marker of markers)assert.ok(source.includes(marker),'Missing '+marker);
}

test('the native and copyable event vocabularies agree; free text is not an event',()=>{
  const codes=java('SetupLog').split('enum Event {')[1].split('}')[0].match(/[A-Z_]+/g);
  const reasons=[...java('ApNetworkCheck').matchAll(/^        ([A-Z_]+)\("/gm)].map(m=>m[1]);
  const log=read('app/public/local-logs.js');
  for(const [key,expected] of [['setupEvents',codes],['setupReasons',reasons]]){
    const allowed=log.split(`const ${key}=new Set(\``)[1].split('`')[0].split(/\s+/);
    assert.deepEqual(allowed.sort(),expected.sort());
  }
  assert.doesNotMatch(java('SetupLog'),/getMessage|printStackTrace|SharedPreferences|android\.util\.Log|System\.out|Throwable|\.getText\(|\.getBytes\(/);
});

test('Android shows the sender frequency before rejection, never an arbitrary suffix',()=>{
  const v=viewer(['1790000000000 SMART WIFI_OBSERVED|Home|ac:12:34:56:78:90|6135',
    '1790000000001 SMART WIFI_OBSERVED|Home|ac:12:34:56:78:90|5180',
    '1790000000002 SMART WIFI_OBSERVED|Home|ac:12:34:56:78:90|2437',
    '1790000000003 SMART WIFI_OBSERVED|||0','1790000000004 SMART WIFI_BLOCKED UNKNOWN_BAND',
    '1790000000005 SMART WIFI_OBSERVED|secret||6135|extra',
    '1790000000006 SMART WIFI_OBSERVED|secret||NaN'].join('\n'));
  v.open();const out=v.read();assert.ok(out.includes('build 65'));
  for(const value of ['6135 MHz (6 GHz)','5180 MHz (5 GHz)','2437 MHz (2.4 GHz)','Frequency unknown','UNKNOWN_BAND'])assert.ok(out.includes(value),value);
  assert.doesNotMatch(out,/secret|NaN|extra/);
});

test('Smart: permission, observed association, blocked checks, single broadcast summary and exact finish',()=>{
  const ui=java('SmartSetupActivity'), job=java('SmartProvision');
  has(ui,'PERMISSION_REQUESTED','PERMISSION_GRANTED','PERMISSION_DENIED','WIFI_CHECK','WIFI_BLOCKED',
    'INPUT_RADIO_INVALID','INPUT_NETWORK_INVALID','INPUT_SECRET_INVALID',
    'ENTRY_CANCELLED','SETTINGS_UNAVAILABLE','CONNECT_REQUESTED');
  const wifi=java('SmartWifi');
  assert.equal((ui+wifi).match(/\.observed\(/g).length,1);
  const observe=wifi.indexOf('SetupLog.SMART.observed(ssid,radio,frequency)');
  assert.ok(observe>0 && observe<wifi.indexOf('Reason.UNKNOWN_BAND'));
  assert.doesNotMatch(ui,/\.observed\(/);
  has(java('WifiPeer'),'Reason.VPN','Reason.MULTIPLE_WIFI','Reason.NO_WIFI','Reason.ROUTE');
  has(job,'SMART.record(BROADCAST_START)','REPORT_RECEIVED','REPORT_CONFLICT','REPORT_EARLY',
    'VERIFY_FIRST','VERIFY_SECOND','VERIFY_MISMATCH','FINISH_REPLY_MISMATCH','SEND_CANCELLED','SEND_TIMEOUT',
    'RECEIPT_UNCONFIRMED','RECEIPT_COMPLETE','RECEIPT_NO_REPORT','SEND_BUSY');
  const loop=job.split('while(true){')[1].split('} finally {sender=null;')[0];
  assert.doesNotMatch(loop,/\.record\(|\.observed\(|\.blocked\(/);
  assert.doesNotMatch(ui+job,/\.record\([^;]*(?:ssid|pass|secret|marker|packet|bytes|\.length|getMessage)/);
  assert.ok(job.indexOf('SMART.record(BROADCAST_START)')<job.indexOf('tx.send(packet)'));
});

test('AP: link proof, independent credential/report/finish evidence and fresh home verification',()=>{
  const ui=java('ApSetupActivity'), job=java('ApProvision');
  has(ui,'PERMISSION_REQUESTED','PERMISSION_GRANTED','PERMISSION_DENIED','WIFI_CHECK','WIFI_BLOCKED',
    'AP.observed(link.ssid,link.radio)','AP.observed(net.ssid,net.bssid)','CONNECT_REQUESTED',
    'INPUT_NETWORK_INVALID','INPUT_SECRET_INVALID','ENTRY_CANCELLED','SETTINGS_UNAVAILABLE',
    'HOME_CHECK','HOME_TIMEOUT','HOME_BLOCKED','HOME_NO_REPORT','HOME_DISCOVERY','HOME_NOT_UNIQUE',
    'HOME_IDENTITY','HOME_VERIFIED','HOME_CANCELLED','PURPLE_PROMPT','completed.log()');
  assert.equal(ui.match(/\.observed\(/g).length,2);
  has(java('ApWifiObservation'),'String observed=w.getSSID()','radio(observed,expected,w.getBSSID())');
  has(job,'LISTENER_OPEN','DETAILS_CONNECT','DETAILS_ACK','DETAILS_TIMEOUT','DETAILS_UNEXPECTED',
    'DETAILS_PARTIAL','DETAILS_NO_REPLY','REPORT_EARLY','REPORT_RECEIVED','REPORT_TIMEOUT',
    'PURPLE_CONFIRMED','REPORT_CONFLICT','FINISH_CONNECT','FINISH_TIMEOUT',
    'FINISH_REPLY_MISMATCH','FINISH_NOT_SENT','FINISH_UNCONFIRMED','FINISH_ACKNOWLEDGED','SEND_CANCELLED');
  assert.doesNotMatch(ui+job,/\.record\([^;]*(?:ssid|pass|secret|marker|packet|bytes|\.length|getMessage)/);
  assert.equal(job.match(/write\(s,FIN,null\)/g).length,1);
  assert.equal(job.match(/write\(s,packet,server\)/g).length,1);
});

test('handoff distinguishes publish, native proof, save, selection and Lamp from the finish receipt',()=>{
  const host=java('StudioActivity'), gate=java('SetupCompletion');
  has(java('SetupScreen'),'SetupLog.SMART','SetupLog.AP','HANDOFF_PUBLISHED','HANDOFF_UNAVAILABLE');
  has(gate,'final SetupLog log','HANDOFF_NETWORK_CHANGED','HANDOFF_IDENTITY_MISMATCH',
    'SELECT_CHECK','LAMP_CHECK','HANDOFF_PROVEN');
  has(host,'HANDOFF_TIMEOUT','HANDOFF_STALE','HANDOFF_CANCELLED','HANDOFF_PROOF_FAILED',
    'SAVE_CHECK','SAVE_FAILED','SAVE_VERIFIED','SELECT_FAILED','SELECT_VERIFIED',
    'LAMP_NOT_SENT','LAMP_UNCONFIRMED','LAMP_ACKNOWLEDGED');
  const result=host.split('if("ok".equals(status) && !run.acknowledged)')[1].split('showReceipt(run,status)')[0];
  assert.ok(result.indexOf('stopCompletion()')<result.indexOf('LAMP_ACKNOWLEDGED'));
  assert.ok(result.indexOf('SAVE_FAILED')<result.indexOf('SAVE_VERIFIED'));
  assert.ok(result.indexOf('SELECT_FAILED')<result.indexOf('SELECT_VERIFIED'));
  assert.doesNotMatch(host+gate,/\.record\([^;]*(?:json|device\.|getMessage|ticket|\.name\(|ipAddress)/);
  assert.equal(host.match(/window\.lumatessAndroidSetup\(JSON\.parse/g).length,1);
  assert.ok(!java('LocalStudio').includes('@JavascriptInterface public String setup'));
});

test('cancellation is observable before a worker returns; home identity comes from the observed radio',()=>{
  for(const worker of ['ApProvision','SmartProvision']){
    const cancel=java(worker).split('void cancel(){')[1].split('\n    }')[0];
    has(cancel,'SEND_CANCEL_REQUESTED');
  }
  has(java('ApSetupActivity'),'AP.observed(net.ssid,net.bssid)');
  const delivery=java('StudioActivity').split('private void publishSetupLog()')[1].split('private void done()')[0];
  has(delivery,'web.getUrl()','ServerBase.OFFLINE+"studio.html"');
  const js=read('app/public/local-logs.js');
  assert.ok(js.includes("doc.defaultView.location.origin==='https://offline.lumatess.invalid'"));
});

test('native handoff failures retain their phase and typed reason, never the request or exception text',()=>{
  const local=java('LocalStudio');
  has(local,'setup!=null && ("probe".equals(op) || "light".equals(op))',
    'SELECT_TIMEOUT','LAMP_TIMEOUT','SELECT_REJECTED','LAMP_REJECTED','SmartWifi.reason(e)','HANDOFF_REVOKED');
  const setupFailure=local.split('if(setup!=null && ("probe".equals(op) || "light".equals(op))){')[1].split('}else result=')[0];
  // ControlTarget can wrap a read timeout after a potentially partial write.
  has(setupFailure,'e.getCause() instanceof SocketTimeoutException','System.nanoTime()>=setupEnd',
    'result=receipt.failure(', 'setup.attempted');
  assert.doesNotMatch(setupFailure,/getMessage\(|\.toString\(/);
  const record=local.split('\n').filter(line=>line.includes('.log.')).join('\n');
  assert.doesNotMatch(record,/getMessage\(|\braw\b|\bip\b|\btoken\b|\.toString\(/);
});

test('network and identity checkpoints survive Copy log with typed reasons only',()=>{
  const stages=`HANDOFF_NETWORK_CHECK HANDOFF_NETWORK_VERIFIED HANDOFF_IDENTITY_CHECK
    SELECT_NETWORK_CHECK SELECT_NETWORK_VERIFIED SELECT_IDENTITY_CHECK SELECT_IDENTITY_VERIFIED
    SELECT_IDENTITY_MISMATCH SELECT_NETWORK_RECHECK SELECT_NETWORK_FAILED
    LAMP_NETWORK_CHECK LAMP_NETWORK_VERIFIED LAMP_IDENTITY_CHECK LAMP_IDENTITY_VERIFIED
    LAMP_IDENTITY_MISMATCH LAMP_NETWORK_RECHECK LAMP_NETWORK_FAILED`.split(/\s+/);
  const v=viewer([...stages,'LAMP_NETWORK_FAILED CHANGED','SELECT_NETWORK_FAILED untrusted',
    'LAMP_IDENTITY_MISMATCH|untrusted|','HANDOFF_IDENTITY_CHECK extra'].map(s=>'1790000000000 SMART '+s).join('\n'));
  v.open();const copied=v.read();
  for(const stage of stages)assert.ok(copied.includes('Setup | Smart | '+stage),stage);
  assert.ok(copied.includes('LAMP_NETWORK_FAILED | CHANGED'));
  assert.doesNotMatch(copied,/untrusted|extra/);
});

test('post-setup selection phases and timeouts survive Copy log without free text',()=>{
  const stages=`SELECT_SETTLE SELECT_CONNECT SELECT_STATUS_READ SELECT_NEIGHBOR_CHECK SELECT_DEVICE_INFO_READ SELECT_RETRY
    SELECT_SETTLE_TIMEOUT SELECT_CONNECT_TIMEOUT SELECT_STATUS_TIMEOUT SELECT_NEIGHBOR_TIMEOUT
    SELECT_DEVICE_INFO_TIMEOUT SELECT_ROUTE_TIMEOUT`.split(/\s+/);
  const v=viewer([...stages,'SELECT_RETRY untrusted','SELECT_STATUS_TIMEOUT|untrusted|']
    .map(s=>'1790000000000 AP '+s).join('\n'));
  v.open();const copied=v.read();
  for(const stage of stages)assert.ok(copied.includes('Setup | AP | '+stage),stage);
  assert.doesNotMatch(copied,/untrusted/);
  const gate=java('SetupCompletion'), local=java('LocalStudio');
  for(const stage of stages)assert.ok((gate+local).includes(stage),stage);
  assert.match(local,/SELECT_STATUS_READ[\s\S]*?TittlePackets.status\(\)[\s\S]*?SELECT_NEIGHBOR_CHECK[\s\S]*?setup.probe\(/);
  assert.match(gate,/SELECT_DEVICE_INFO_READ[\s\S]*session.deviceInfo[\s\S]*SELECT_NEIGHBOR_CHECK[\s\S]*wifi.checkNeighbor/);
});

test('the native log distinguishes the initial route, identity, and final route checks',()=>{
  const gate=java('SetupCompletion'), local=java('LocalStudio');
  function ordered(source,...steps){
    let previous=-1;
    for(const step of steps){
      const i=source.indexOf(step,previous+1);
      assert.ok(i>previous,step); previous=i;
    }
  }
  ordered(gate,'HANDOFF_NETWORK_CHECK','SmartWifi.reopen(','HANDOFF_NETWORK_VERIFIED',
    'HANDOFF_IDENTITY_CHECK','fresh=identify(','HANDOFF_PROVEN');
  ordered(local,'SELECT_NETWORK_CHECK','WifiPeer.select(cm)','connectBound(socket,cm,active,ip,statusEnd)',
    'SELECT_NETWORK_VERIFIED','SELECT_IDENTITY_CHECK','setup.probe(','SELECT_NETWORK_RECHECK',
    'probeGuard.check()','out.put("setupVerified",true)');
  ordered(gate,'String probe(','fresh=identity(','SELECT_IDENTITY_MISMATCH','SELECT_IDENTITY_VERIFIED');
  ordered(local,'LAMP_NETWORK_CHECK','setup.check(bound,ip)','connectBound(socket,cm,bound,ip,connectEnd)',
    'LAMP_NETWORK_VERIFIED','setup.light(');
  ordered(gate,'byte[] light(','LAMP_IDENTITY_CHECK','fresh=identity(','LAMP_IDENTITY_MISMATCH',
    'LAMP_IDENTITY_VERIFIED','ControlTarget.light(','LAMP_NETWORK_RECHECK','guard.check()','LAMP_NATIVE_ACK');
  has(gate,'LAMP_NETWORK_FAILED','SELECT_NETWORK_FAILED');
  assert.doesNotMatch((gate+'\n'+local).split('\n').filter(l=>/\blog\./.test(l)).join('\n'),
    /getMessage\(|\braw\b|\.toString\(|\.name\(|\.address\b|\.mac\b/);
});

test('standalone AP recovery stages survive Copy log without exposing untyped detail',()=>{
  const stages='REPORT_POLL_FAILED REPORT_POLL_MIXED REPORT_ACCEPT_EMPTY REPORT_ACCEPT_STOPPED REPORT_ACCEPT_ABORTED REPORT_ACCEPT_FAILED REPORT_ENDPOINT_REJECTED REJOIN_CHECK_ONLY REJOIN_REPORT_UNCERTAIN REPORT_LISTENER_LOST REPORT_LISTENER_UNCERTAIN REPORT_PEER_OPEN REJOIN_NO_ACK REJOIN_BAD_ACK REJOIN_READER_ACTIVE REJOIN_REPORT_PENDING REJOIN_REPORT_UNCHECKED REJOIN_NO_WINDOW REJOIN_RADIO_INVALID REJOIN_LINK_UNPROVEN REJOIN_CLEANUP_FAILED REJOIN_NOT_WRITTEN REJOIN_SPENT REJOIN_FOCUS_LOST REJOIN_VISIT_ENDED AP_NETWORK_LOST FINISH_REPLY_EOF FINISH_REPLY_PARTIAL FINISH_READ_LOST HOME_RECOVERY_OFFERED HOME_RECOVERY_REQUESTED HOME_RECOVERY_VERIFIED AP_LINK_LOST REJOIN_CHECK REJOIN_BLOCKED REJOIN_VERIFIED REJOIN_EXPIRED REJOIN_CANCELLED FINISH_REQUESTED REPORT_REARMED REPORT_ADDRESS_CHANGED REPORT_CYCLE_EXPIRED REPORT_RECEIVED FINISH_WRITTEN FINISH_REPLY_STARTED RECOVERY_LAMP_REQUESTED RECOVERY_LAMP_SKIPPED LAMP_NOT_SENT LAMP_UNCONFIRMED LAMP_ACKNOWLEDGED'.split(' ');
  const v=viewer([...stages,'REJOIN_BLOCKED WRONG_SSID','REJOIN_CHECK untrusted','REJOIN_VERIFIED|untrusted|'].map(s=>'1790000000000 AP '+s).join('\n'));
  v.open();const copied=v.read();
  for(const stage of stages)assert.ok(copied.includes('Setup | AP | '+stage),stage);
  assert.ok(copied.includes('REJOIN_BLOCKED | WRONG_SSID'));
  assert.doesNotMatch(copied,/untrusted/);
});

test('only standalone logs fixed handoff reasons, never arbitrary detail',()=>{
  for(const standalone of [true,false]){
    const v=viewer('',standalone);
    v.logs.setupHandoff('handoff-hidden');
    v.logs.setupHandoff('handoff-hidden|untrusted');
    v.logs.setupHandoff({toString:()=> 'handoff-route'});
    v.open();const log=v.read();
    assert.equal(log.includes('handoff-hidden'),standalone);
    assert.doesNotMatch(log,/untrusted|handoff-route/);
  }
});
