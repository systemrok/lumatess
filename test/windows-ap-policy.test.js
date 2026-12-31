// Static contracts only. Never start the wizard, inventory, listener or sender.
import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
const source=name=>readFileSync(new URL('../app/'+name,import.meta.url),'utf8').replaceAll('\r\n','\n');
const ap=source('src/setup-ap.js'), session=source('src/setup-session.js');
const ui=source('public/setup-wizard.js'), log=source('src/network-log.js');
const native=readFileSync(new URL('../platforms/desktop/main.cjs',import.meta.url),'utf8');
function value(text,name) {
  const found=text.match(new RegExp('const '+name+' = (\\d+);'));
  assert.ok(found,name);return Number(found[1]);
}

test('Windows hotspot lookup uses a scoped active default route, not full adapter configuration',()=>{
  const ps=ap.split('const inventoryScript = `')[1].split('`;')[0];
  assert.ok(!ps.includes('Get-NetIPConfiguration'));
  for(const guard of ['GetConnectedSsid()',"$ssid -cne 'Tittle-AP'",'InterfaceGuid','-eq $guid',
    'Get-NetRoute -InterfaceIndex $index',"-DestinationPrefix '0.0.0.0/0'",'-PolicyStore ActiveStore',
    '$gateways.Count -ne 1','$ips.Count -ne 1',"$_.AddressState -eq 'Preferred'",'SkipAsSource',
    '$same.Count -ne 1',"Find-NetRoute -RemoteIPAddress '192.168.1.1' -LocalIPAddress $ip",
    '$route[0].InterfaceIndex -ne $index',"$route[0].NextHop -ne '0.0.0.0'"])assert.ok(ps.includes(guard),guard);
  assert.ok(ap.includes('gateway !== AP') && ap.includes('!sameBinding(form, initial)'));
  assert.match(ap,/await recheck\(\);[^\n]*\n\s*packet = configPacket/);
  assert.match(ap,/await recheck\(\);[^\n]*\n\s*await write\(finishSocket, FIN/);
});

test('both desktop AP transports keep Windows lookup and refused-connection headroom',()=>{
  const lookup=value(ap,'windowsLookupMs'),snapshot=value(ap,'windowsSnapshotMs'),fin=value(ap,'apFinishMs');
  const report=value(ap,'apReportMs'),window=value(ap,'apPurpleWindowMs');
  const step=Number(ap.match(/stepMs = (\d+)/)[1]),receiver=Number(ap.match(/receiverMs = (\d+)/)[1]);
  assert.deepEqual([report,window,fin],[45000,75000,70000]);
  assert.ok(lookup>8000 && snapshot>lookup && value(ui,'windowsPrepareMs')>lookup+receiver);
  assert.ok(fin>=3*snapshot+3*step+5000+1000);
  assert.ok(ap.includes('timeout: windowsLookupMs') && ap.includes('bounded(inspect(scope.signal), snapshotMs)'));
  assert.ok(ap.includes("snapshotMs = platform === 'win32' ? windowsSnapshotMs : stepMs"));
  for(const [option,cap] of [['reportMs','apReportMs'],['purpleMs','apPurpleWindowMs'],['finMs','apFinishMs']]){
    assert.ok(ap.includes(`${option} = ${cap}`) && ap.includes(`Math.min(${option}, ${cap})`),option);
  }
  assert.ok(ap.includes('bounded(ackReader.result, Math.min(stepMs, 5000), true)'));
  assert.ok(ap.includes("platform !== 'win32' || err?.code !== 'ECONNREFUSED'"));
  assert.ok(ui.includes('windowsPrepareMs : 15000'));
});

test('desktop session and visit deadlines cover the AP transport on both platforms',()=>{
  const overall=value(ui,'apVisitMs'),send=value(session,'apSendMs'),purple=value(session,'apPurpleMs');
  const pre=2*value(ap,'windowsSnapshotMs')+3*Number(ap.match(/stepMs = (\d+)/)[1])+value(ap,'apReportMs');
  const fin=value(ap,'apFinishMs'),window=value(ap,'apPurpleWindowMs');
  assert.deepEqual([send,purple,overall],[175000,150000,245000]);
  assert.ok(send>pre+fin && purple>window+fin);
  assert.ok(overall>=pre+purple && overall>pre+window+fin);
  assert.ok(overall+30000<Number(native.match(/'smart'\?60000:(\d+)/)[1]));
  assert.ok(/method==='ap'\s*\?\s*apVisitMs\s*:/.test(ui));
  for(const cap of ['apSendMs','apPurpleMs'])
    assert.ok(session.includes(`Math.min(${cap},Math.max(1,Math.ceil(stopAt-performance.now())))`));
  assert.ok(!/windows(?:Send|Purple|Visit)Ms/.test(session+ui));
});

test('typed Windows failures cross the boundary only as allowed, non-sensitive reasons',()=>{
  assert.ok(ap.includes("err?.killed===true") && ap.includes("'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'"));
  assert.ok(ap.includes("'AP_LOOKUP_TIMEOUT'") && ap.includes("trace(lookupReason(error))"));
  assert.ok(ap.includes('reason===') && ap.includes("'adapter-changed'"));
  assert.ok(ap.includes('!submitted && !reports.blocked && !scope.signal.aborted') && ap.includes('safe.apFailure'));
  assert.ok(session.includes('const apFailures=new Set(') && session.includes('apFailures.has(e?.apFailure)'));
  assert.ok(session.includes("j.state==='failed' && !j.attempted && j.apFailure"));
  assert.ok(session.includes('attempted:false,apFailure:j.apFailure'));
  assert.ok(session.includes('if(apFailures.has(code))reason=code') && session.includes('return {ready:false,reason}'));
  for(const code of ['lookup-timeout','lookup-failed','wrong-ap','adapter-changed','ap-connect-failed']) {
    assert.ok(log.includes("'"+code+"':"),code);assert.ok(session.includes("'"+code+"'"),code);
  }
  assert.ok(!session.includes('trace(e.message)') && !session.includes('trace(error.message)'));
  assert.ok(ap.indexOf('submitted = true;') < ap.indexOf('await write(socket, packet'));
  assert.ok(ap.indexOf("stage('attempted')") < ap.indexOf('socket.write(data'));
});

test('Windows verification stays visible until the first write and separates timeout from disconnect',()=>{
  assert.ok(ui.includes('Verifying connection to Tittle-AP…'));
  assert.ok(ui.includes('Windows took too long to check Wi-Fi') && ui.includes('Reconnect to Tittle-AP'));
  assert.ok(ui.includes('job.attempted===target.attempted') && ui.includes('!job.attempted'));
  assert.ok(ui.includes("error?.name==='TimeoutError'"));
  assert.ok(ui.includes('wrongWifi(checkAP,true,reason)'));
});

test('only a typed, terminal, explicitly unsent Windows attempt can reopen the form',()=>{
  const accept=ui.slice(ui.indexOf('function accept(data)'),ui.indexOf('async function start(payload)'));
  for(const guard of ["method==='ap'",'winAPPrepare',"data.state==='failed'",'data.attempted===false',
    '!attempted','!data.ambiguous','Object.hasOwn(apIssues,data.apFailure)'])assert.ok(accept.includes(guard),guard);
  const retry=ui.slice(ui.indexOf('async function offerAPRetry'),ui.indexOf('function result()'));
  assert.ok(retry.includes('await releaseSmart()') && retry.includes('current(target,token)'));
  assert.ok(retry.includes('job=null') && retry.includes('wrongWifi(checkAP,true,target.apFailure)'));
  assert.doesNotMatch(retry,/start\(|setup\/start|\.begin\(/);
  assert.ok(ui.includes('if(!ready)return wrongWifi(checkAP,true,reason);') && ui.includes('password.value=draft.password'));
  assert.ok(ui.includes('withinDraftWindow(draft,performance.now(),Date.now())') && ui.includes('setTimeout(forgetDraft,'));
  assert.ok(ui.includes('draft.expires=Math.min(draft.expires,performance.now()+ttl)'));
  assert.ok(retry.includes('if(!requireDraft())return;') && retry.includes('wrongWifi(checkAP,true,target.apFailure)'));
  for(const name of ['invalidate()','choose()','done(key,device)'])assert.ok(ui.includes(`function ${name}{\n    forgetDraft();`));
  assert.ok(ui.includes('if(attempted ||') && ui.includes('!event.isTrusted || !live(token) || job || ticket'));
  assert.equal(ui.match(/api\('setup\/start'/g)?.length,1);
  assert.doesNotMatch(ui,/localStorage|sessionStorage|JSON\.stringify\(draft|uiNote\([^\n]*draft/);
});

test('only initial bind failure allows retry; post-write listener loss vetoes handoff without discarding FIN evidence',()=>{
  const block=ap.slice(ap.indexOf('const candidate = Promise.withResolvers()'),ap.indexOf('const socket = await connect(address)'));
  assert.match(block,/server\.once\('error',reject\)/);
  assert.match(block,/server\.off\('error',reject\);[\s\S]*server\.on\('error',\s*\(\) => finishAttempted \? reports\.veto\(\) : stop\(\)\);[\s\S]*resolve\(\)/);
  assert.match(block,/if\(!scope\.signal\.aborted\)rejected\(error\?\.code==='EADDRINUSE'\?'port-busy':'bind-failed'\)/);
  assert.ok(ap.includes("!submitted && !reports.blocked && !scope.signal.aborted && !signal?.aborted"));
});

test('failure cleanup cannot call an untrusted stage callback or restore a cancelled visit',()=>{
  const tail=ap.slice(ap.indexOf('const safe = signal?.aborted'));
  assert.doesNotMatch(tail,/onStage\?\./);
  assert.ok(session.includes("if(job.apFailure==='ap-connect-failed')trace('ap-connect-failed')"));
  assert.ok(ui.includes('if(!current(target,token))return;') && ui.includes('if(!released)return unresolvedVisit();'));
  assert.ok(ui.includes('function invalidate(){\n    forgetDraft();') && ui.includes('invalidate();void releaseSmart();dismiss()'));
});