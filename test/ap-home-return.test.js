import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as finder from '../app/src/setup-home-find.js';
const text=p=>readFileSync(new URL('../app/'+p,import.meta.url),'utf8');
const ui=text('public/setup-wizard.js').replaceAll('\r\n','\n'),session=text('src/setup-session.js');

test('AP hint needs exactly one readable active home WLAN, not a high-band exclusion',()=>{
  const hint=finder.homeSuggestion;
  assert.equal(typeof hint,'function');
  const row=name=>({ssid64:Buffer.from(name).toString('base64'),bssid:'02:00:00:00:00:12',otherBand:true});
  assert.equal(hint([row(' Home λ ')]),' Home λ ');
  for(const rows of [[],[row('A'),row('A')],[row('Tittle-AP')],[row('<unknown ssid>')],[row('  ')],
      [row('H\n')],[row('a'.repeat(33))],[{...row('LAN'),bssid:''}],[{...row('a'),ssid64:'/w=='}]])
    assert.equal(hint(rows),'');
});

test('only native setup requests a passive hint; stale hints cannot overwrite a field',()=>{
  assert.match(text('src/server.js'),/action==='ap-home-hint'/);
  assert.match(session,/action==='ap-home-hint'/);
  assert.match(ui,/api\('setup\/ap-home-hint',\{\},controller.signal\)/);
  const hint=ui.slice(ui.indexOf('async function homeDetails()'),ui.indexOf('function passwordWarning()'));
  assert.match(hint,/await api\('setup\/ap-home-hint'[\s\S]*if\(!live\(token\)\)return;[\s\S]*homeHint=data.ssid;\s*details\(\)/);
  assert.ok(ui.includes('homeHint=homeSuggestion(sender,networks);\n      const input=details(sender);'));
  assert.ok(ui.includes("ssid.value=draft?.ssid ?? (sender?.ssid || homeHint);\n    homeHint='';"));
  const expression=ui.match(/ssid.value=(draft\?\.ssid \?\? \(sender\?\.ssid \|\| homeHint\));/)[1];
  const initial=(draft,sender,homeHint)=>eval(expression);
  assert.equal(initial(undefined,undefined,'AP hint'),'AP hint');
  assert.equal(initial(undefined,{ssid:'Connected'},'Other'),'Connected');
  assert.equal(initial(undefined,{wired:true},'Connected'),'Connected');
  for(const ssid of ['Typed',''])assert.equal(initial({ssid},{ssid:'Connected'},'Other'),ssid);
  assert.ok(!ui.includes('Reconnect to your 2.4 GHz Wi-Fi, then return'));
  assert.ok(ui.includes('function dismiss(){homeHint='));
  assert.doesNotMatch(ui,/localStorage|sessionStorage/);
});

test('a missing AP report needs a unique observed station/hotspot pair, not just one reply',()=>{
  const match=finder.matchHotspot;
  assert.equal(typeof match,'function');
  const ap='62:01:94:AA:BB:CC', mac='60:01:94:aa:bb:cc';
  const row=['10.0.0.8',mac,'Desk'], other=['10.0.0.9','60:01:94:aa:bb:cd','Desk'];
  assert.deepEqual(match(ap,[other,row]),{ip:row[0],mac,name:row[2]});
  for(const rows of [[],[other],[row,['10.0.0.9',mac,'Desk']],[row,[row[0],other[1],'Desk']],
    [[row[0],mac,'']],[['127.0.0.1',mac,'Desk']],[[row[0],mac,'A\nB']],[row,[row[0],mac,'Other']]])
    assert.equal(match(ap,rows),null);
  for(const bad of [null,'',mac,'02:00:00:00:00:00','63:01:94:aa:bb:cc','62:01:94:aa:bb:ce'])assert.equal(match(bad,[row]),null);
});

test('an unfinished address callback cannot authorize a no-report home search',()=>{
  const ap=text('src/setup-ap.js');
  assert.match(ap,/peer\.localAddress !== address\) return peer\.destroy\(\);\s*const read = reports\.begin\(\);/);
  assert.ok(ap.includes('const reports = createAPReports()'));
  assert.ok(ap.includes('reports.result(completion, click ? finishAttempted : undefined)'));
  assert.ok(ap.includes('if (blocked()) return {ip:null') && ap.includes('{incompleteReport:true}'));
  assert.ok(session.indexOf('if(result.incompleteReport===true)')>0);
  assert.ok(session.indexOf('if(result.incompleteReport===true)')<session.indexOf('job.noReport='));
  const android=readFileSync(new URL('../platforms/android-test/src/local/lumatess/preview/ApProvision.java',import.meta.url),'utf8');
  assert.match(android,/if\(next==null\)continue;\s*pendingReports\+\+;/);
  assert.match(android,/peerReport=Report\.parse\(b,n\)\)!=null\)\{pendingReports--;return true;/);
  assert.match(android,/boolean mayHandoff\(String outcome\)\{return pendingReports==0&&/);
});

test('incomplete callbacks retain the actual finish result without a claimable state',async()=>{
  const {incompleteFinishState}=await import('../app/src/setup-session.js');
  const log=text('src/network-log.js');
  assert.equal(typeof incompleteFinishState,'function');
  for(const [finish,state,key] of [['confirmed','ap-incomplete-ack','incomplete'],
      ['unconfirmed','ap-finish-unconfirmed','unconfirmed'],['not-sent','ap-not-sent','stopped']]){
    assert.equal(incompleteFinishState(finish),state);
    assert.notEqual(state,'ap-completed');
    assert.ok(log.includes(`'${state}':`));
    assert.ok(ui.includes(`case '${state}':return void stopWith('${key}')`));
  }
  assert.equal(incompleteFinishState('unknown'),'unverified');
  assert.ok(session.includes('job.state=incompleteFinishState(result.completion)'));
  assert.ok(ui.includes("if(job.state==='ap-incomplete-ack')return done('incomplete')"));
  assert.ok(ui.includes("if(job.state==='ap-not-sent')return done('stopped')"));
});

test('Android checks queued callbacks even after purple confirmation and preserves ACK evidence',()=>{
  const src=readFileSync(new URL('../platforms/android-test/src/local/lumatess/preview/ApProvision.java',import.meta.url),'utf8');
  const finish=src.split('private String sendFinish(')[1].split('private boolean uniqueCallback(')[0];
  assert.doesNotMatch(src,/reported && !uniqueCallback/);
  assert.match(src,/if\(!uniqueCallback\(server\)\)return "finish-not-sent";\s*return sendFinish\(server\)/);
  assert.match(finish,/link\.connect\(\)[\s\S]+if\(server!=null && !uniqueCallback\(server\)\)[\s\S]+write\(s,FIN,null\)/);
  assert.match(finish,/ack\(s,finishAckMs\)[\s\S]+uniqueCallback\(server\)[\s\S]+return outcome;/);
  assert.ok(src.includes('if(pendingReports!=0 || reported && !checkedReport)return false;'));
  assert.match(src,/private boolean uniqueCallback[\s\S]*?pendingReports\+\+;[\s\S]*?extra!=null[\s\S]+pendingReports--;/);
});

test('AP recovery is limited to an acknowledged purple fallback and cannot replace a report',()=>{
  const ap=text('src/setup-ap.js'),home=text('src/setup-home-find.js');
  assert.ok(ap.includes('onAPBinding?.(initial.id,initial.bssid)'));
  assert.ok(ap.includes('[LumatessWlan]::Inspect()'));
  assert.ok(session.includes('j.purpleConfirmed=true'));
  assert.ok(session.includes('j.noReport && j.purpleConfirmed'));
  assert.ok(session.includes('reportOnly:true'));
  assert.ok(home.includes('matchHotspot(hotspot,replies)'));
  assert.ok(home.includes('await verify(match.ip)'));
  assert.ok(home.includes('d.mac!==match.mac'));
  assert.ok(home.includes('d.name!==match.name'));
  assert.ok(home.includes('onVerifiedLink(pinned)'));
  assert.ok(session.includes('receiptDevice('));
});

test('both methods use the same illustrated receipt, never a green success on partial handoff',()=>{
  const done=ui.slice(ui.indexOf('function done(key,device)'),ui.indexOf('async function stopWith('));
  assert.ok(done.includes('if(receipt){'));
  assert.ok(done.includes("receiptImage(image,key==='ok')"));
  assert.ok(done.includes("if(key==='ok')"));
  for(const field of ['Tittle name','IP address','MAC address','Firmware'])assert.ok(done.includes(field));
  assert.doesNotMatch(done,/api\(|\.send\(|\.fetch\(/);
  const art=text('public/setup-waterfall.js');
  assert.ok(art.includes('export function receiptImage('));
  assert.ok(art.includes('lampPoints('));
});

test('ambiguous Windows snapshots cannot supply the pre-switch suggestion',async()=>{
  const {readWindowsWlan}=await import('../app/src/setup-smart.js');
  const rows=[{interface:'Wi-Fi',ssid64:'SG9tZQ==',bssid:'02:00:00:00:00:12'}];
  const root=process.env.SystemRoot;
  try{
    process.env.SystemRoot??='C:/Windows';
    for(const [extra,expected] of [[{},'Home'],[{active:2},''],[{failed:true},''],[{denied:true},''],[{openError:5},'']]){
      const run=async()=>({stdout:JSON.stringify({rows,active:1,...extra})});
      const result=await readWindowsWlan(run,undefined,undefined,{requireComplete:true});
      assert.equal(finder.homeSuggestion(result),expected);
    }
  }finally{if(root===undefined)delete process.env.SystemRoot;}
});

test('B5-020: only a confirmed, reportless Windows AP return can authorize wide Discover',async()=>{
  const {canDiscoverWideAP}=await import('../app/src/setup-session.js');
  const job={method:'ap',interfaceId:'a',attempted:true,purpleConfirmed:true,hotspot:'62:01:94:aa:bb:cc'};
  const receipt={ip:null,finishAttempted:true,completion:'confirmed'};
  assert.equal(canDiscoverWideAP(job,receipt),true);
  for(const change of [{ip:'10.0.0.8'},{ip:undefined},{name:'Other'},{mac:'60:01:94:aa:bb:cc'},
    {ambiguous:true},{incompleteReport:true},{completion:'unconfirmed'},{completion:'not-sent'},{finishAttempted:false}])
    assert.equal(canDiscoverWideAP(job,{...receipt,...change}),false);
  for(const change of [{method:'smart'},{interfaceId:''},{attempted:false},{purpleConfirmed:false},
    {ambiguous:true},{hotspot:'60:01:94:aa:bb:cc'},{hotspot:null}])assert.equal(canDiscoverWideAP({...job,...change},receipt),false);
  assert.match(session,/job.allowWideDiscover=options.winAPPrepare===true && canDiscoverWideAP\(job,result\)/);
  assert.doesNotMatch(session,/\bb\.allowWideDiscover/);
  assert.match(session,/allowWideDiscover:j.allowWideDiscover===true/);
  const watch=ui.slice(ui.indexOf('function watch()'),ui.indexOf('const recovering='));
  assert.match(watch,/winAPPrepare && job.state==='ap-completed' && !job.ip[^]*Discover[^]*button\(actions,'Continue'/);
});

test('large subnet recovery never accepts a neighbor as a live result',()=>{
  const ap='62:01:94:aa:bb:cc',pair=['10.0.0.8','60:01:94:aa:bb:cc'];
  assert.equal(finder.matchHotspot(ap,[pair]),null);
  assert.equal(finder.matchHotspot(ap,[pair],true).ip,pair[0]);
  assert.equal(finder.matchHotspot(ap,[pair,['10.0.0.9',pair[1]]],true),null);
  const recovery=text('src/setup-home-find.js').split('if(hotspot!==undefined){')[1].split('if(peer(link,ip))')[0];
  for(const part of ['wide?await cachedPeers','await verify(match.ip)','d.mac!==match.mac','!await pin(match.ip)'])assert.ok(recovery.includes(part));
});

test('a complete AP report checks just the reported endpoint on the same station, even on a wide LAN',()=>{
  const home=text('src/setup-home-find.js');
  const direct=home.slice(home.indexOf('if(reportOnly && (!expected'),home.indexOf('// Never broadcast across'));
  assert.ok(direct.includes("!peer(link,ip) || typeof onVerifiedLink!=='function'"));
  assert.ok(direct.includes('await inspect([[ip,expected]])') && direct.includes('!sameStation(link,await snapshot())'));
  assert.ok(direct.includes('!await pin(ip)') && direct.includes('if(reportOnly)return answer(true)'));
  assert.ok(!/discover\(|cachedPeers\(|candidateHints\(/.test(direct));
  assert.ok(home.includes("typeof ssid!=='string' || !ssid.trim() || ssid==='Tittle-AP'"));
  assert.ok(home.includes('const wide=link.bits>1023;'));
  assert.ok(home.includes('link.bits<=1023?await discover('));
});

test('an invalid station name cannot authorize hotspot recovery',()=>{
  const ap='62:01:94:aa:bb:cc', pair=['10.0.0.8','60:01:94:aa:bb:cc'];
  for(const name of ['\ud800','\udfff','\u200e','\ufffd','λ'.repeat(11)])
    assert.equal(finder.matchHotspot(ap,[[...pair,name]]),null);
  assert.equal(finder.matchHotspot(ap,[[...pair,'λ'.repeat(10)]]).name,'λ'.repeat(10));
});

test('B5-024: only a protected Windows home return may wait, without new setup authority',()=>{
 const claim=session.slice(session.indexOf("if(action==='claim-device'"),session.indexOf("if(action==='cancel')",session.indexOf("if(action==='claim-device'")));
 assert.match(claim,/j\.operation\.protect\([^]*findHomeDevices\([^]*wifiVisit:options\.winAPPrepare===true && !recovery && recover/);
 assert.match(claim,/\(\)=>currentVisit\(\) && withinReturn\(\)/);
 assert.doesNotMatch(claim,/b\.wifiVisit|b\.allowWideDiscover/);
 const uiClaim=ui.slice(ui.indexOf('async function claim()'),ui.indexOf('function result()'));
 assert.match(uiClaim,/winAPPrepare[^]*Waiting for Windows to reconnect to your home Wi-Fi/);
 assert.equal(uiClaim.split('setup/claim-device').length,2);
 assert.doesNotMatch(uiClaim,/setup\/start|setup\/ap-return|setup\/ap-purple|setInterval/);
 assert.match(text('src/network-log.js'),/'home-wifi-wait':/);
});