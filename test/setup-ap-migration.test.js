// Offline, pure policy and static source wiring only. No setup or network fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as ap from '../app/src/setup-ap.js';
const source = readFileSync(new URL('../app/src/setup-ap.js', import.meta.url), 'utf8');
const run = source.slice(source.indexOf('async function runAP('));

test('only the original verified radio and adapter can restore the report path', () => {
  assert.equal(typeof ap.apRejoinMode, 'function');
  // Binding snapshots already passed the native gateway and direct-route checks.
  const pinned = {id:'wifi', bssid:'02:11:22:33:44:55', address:'192.168.1.23', prefix:24};
  assert.equal(ap.apRejoinMode(pinned, {...pinned}), 'rearm');
  assert.equal(ap.apRejoinMode(pinned, {...pinned, address:'192.168.1.24'}), 'purple-only');
  for (const change of [{id:'other'}, {prefix:25}, {bssid:'02:11:22:33:44:56'}, {address:null}])
    assert.equal(ap.apRejoinMode(pinned, {...pinned, ...change}), null);
  for (const bad of [null, {}, {...pinned, id:''}, ...[null,'','not-a-radio','02:00:00:00:00:00','01:11:22:33:44:55'].map(bssid=>({...pinned,bssid}))]) {
    assert.equal(ap.apRejoinMode(bad, bad), null);
    assert.equal(ap.apRejoinMode(pinned, bad), null);
  }
});
test('one nominal report cycle starts at listener readiness and never renews the visit', () => {
  assert.equal(typeof ap.apCycleUntil, 'function');
  assert.equal(ap.apCycleUntil(100, 45000), 11100);
  assert.equal(ap.apCycleUntil(40000, 45000), 45000);
  for (const [now, deadline] of [[1,1],[5,4],[NaN,4],[1,Infinity],[1,undefined]])
    assert.equal(ap.apCycleUntil(now, deadline), null);
});
test('only a known completed Finish write and entirely absent receipt can offer recovery', () => {
  assert.equal(typeof ap.apRecoveryEligible, 'function');
  const evidence = {credentialAck:true, proof:'report', written:true, bytes:0, reply:'eof',
    completion:'unconfirmed', blocked:false, drained:true, authorized:true, now:10, deadline:11};
  for (const proof of ['report','purple']) for (const reply of ['eof','lost','timeout'])
    assert.equal(ap.apRecoveryEligible({...evidence, proof, reply}), true);
  for (const field of Object.keys(evidence)) {
    for (const value of [undefined,null,'true',NaN])
      assert.equal(ap.apRecoveryEligible({...evidence, [field]:value}), false, field);
  }
  for (const veto of [{credentialAck:false},{proof:'pending'},{proof:true},{written:false},{bytes:1},
      {bytes:4},{reply:'mismatch'},{completion:'not-sent'},{completion:'confirmed'},{blocked:true},
      {drained:false},{authorized:false},{now:11},{deadline:9},{deadline:Infinity}])
    assert.equal(ap.apRecoveryEligible({...evidence, ...veto}), false, JSON.stringify(veto));
});
test('listener replacement retains the same evidence and rejects stale generations', () => {
  assert.equal(run.match(/createAPReports\(\)/g)?.length, 1);
  assert.ok(run.includes('async function listenForReports()'));
  assert.equal(run.match(/await listenForReports\(\)/g)?.length, 2);
  const listener = run.slice(run.indexOf('async function listenForReports()'), run.indexOf('const socket = await connect(address)'));
  for (const guard of ['host: address, port: PORT, exclusive: true', 'peer.localAddress !== address',
    'peer.remoteAddress !== AP', 'server !== listener', 'reports.begin()', 'reports.veto()', "stage('report-received')"])
    assert.ok(listener.includes(guard), guard);
  assert.ok(run.includes('if (reports.blocked) return result(\'not-sent\')'));
  assert.ok(run.indexOf('reports.seal()') < run.indexOf('finishAttempted = true'));
  assert.equal(run.match(/await write\(socket, packet/g)?.length, 1);
  assert.equal(run.match(/await write\(finishSocket, FIN/g)?.length, 1);
  assert.doesNotMatch(run, /discover|findHomeDevices|verifyAPOnLan/i);
});
test('post-submit waiting uses bounded passive route reads, explicit rechecks and a single purple gate', () => {
  const submit = run.indexOf('await write(socket, packet');
  const wait = run.slice(submit, run.indexOf('reports.seal()'));
  assert.ok(submit > 0 && wait.includes('waitForDecision'));
  for (const part of ['Math.min(remaining, 2000)', 'await readLink(until)', 'sameBinding(active, current)',
    'retireListener()', 'ack.equals(ACK)', 'reports.blocked', 'clickSettled', "stage(reason==='uncertain'?'ap-link-uncertain':'ap-link-lost')",
    'await bounded(onRejoin(reason)', '!== true', 'await readLink(deadline)', 'apRejoinMode(initial, current)',
    "stage('rejoin-verified')", 'await restoreReports(mode)', "stage('report-cycle-expired')",
    'onAwaitPurple?.()', 'Math.min(stopAt,', 'purpleOffered', 'active = current'])
    assert.ok(wait.includes(part), part);
  assert.ok(wait.indexOf('retireListener()') < wait.indexOf('await bounded(onRejoin(reason)'));
  assert.ok(wait.indexOf('await bounded(onRejoin(reason)') < wait.indexOf('await readLink(deadline)'));
  assert.equal(run.match(/await bounded\(onRejoin\(reason\)/g)?.length, 1);
  assert.ok(run.includes('sameBinding(active, now)'));
  assert.ok(run.includes('connect(active.address,') && run.includes('write(finishSocket, FIN, active.address,'));
  assert.ok(run.includes('Math.min(stopAt, performance.now() + Math.min(finMs, apFinishMs))'));
  assert.ok(run.includes('revision !== generation') && run.includes('performance.now() >= deadline'));
});
test('the ACK observer counts through drain and a completed write is distinct from an attempt', () => {
  const finish = run.slice(run.indexOf('const openFinish ='), run.indexOf('const safe = signal?.aborted'));
  const ordered = ['await write(finishSocket, FIN', 'written = true', "stage('finish-written')",
    'await bounded(ackReader.result', 'await delay(', 'apRecoveryEligible(', 'recoveryEligible:true'];
  let index = -1;
  for (const marker of ordered) {
    const i = finish.indexOf(marker);
    assert.ok(i > index, marker);
    index = i;
  }
  for (const guard of ['observeFinAck(s,', 'observation.bytes += length', "s.once('end'", "s.once('close'",
    "s.once('error'", 'credentialAck:ack.equals(ACK)', 'blocked:reports.blocked', 'authorized?.() === true',
    'Number.isFinite(stopAt)', 'response.bytes', 'performance.now() >= ackUntil', 'revision === generation',
    'finish-reply-eof', 'finish-reply-timeout', 'finish-reply-lost', 'finish-reply-mismatch'])
    assert.ok(finish.includes(guard), guard);
  assert.equal(run.match(/recoveryEligible:true/g)?.length, 1);
});
test('neither another prompt nor a clipped passive read can restart the wait', () => {
  assert.ok(run.includes('until = Math.min(deadline, waitUntil, performance.now() + purpleBudget)'));
  assert.ok(run.includes('if (watch) deadline = until;'));
  assert.ok(run.includes('probe.abort()') && run.includes('Math.min(remaining, snapshotMs)'));
  assert.ok(run.includes('!listener ? click :') && run.includes("if (choice === false && !listener) return 'denied'"));
  const write = run.slice(run.indexOf('function write('), run.indexOf('const rejected ='));
  assert.ok(write.lastIndexOf('live();') > write.indexOf("stage('attempted')"));
  assert.ok(write.lastIndexOf('live();') < write.indexOf('socket.write(data'));
  const beforeFinish = run.slice(run.indexOf('// A report can beat'), run.indexOf('reports.seal()'));
  assert.ok(beforeFinish.includes('ack.length && !ack.equals(ACK)'));
});
test('reply classification never disguises late, negative or partial evidence as an absent ACK', () => {
  assert.equal(typeof ap.apReplyKind, 'function');
  assert.equal(ap.apReplyKind(true, 4, 'eof'), 'ack');
  assert.equal(ap.apReplyKind(false, 0, 'eof'), 'eof');
  assert.equal(ap.apReplyKind(false, 0, 'lost'), 'lost');
  assert.equal(ap.apReplyKind(null, 0, null), 'timeout');
  for (const args of [[true,5,'eof'],[false,4,'eof'],[false,2,'lost'],[false,0,null],
      [null,1,null],[null,4,'eof'],[false,0,'unknown'],[undefined,0,null],[true,0,null]])
    assert.equal(ap.apReplyKind(...args), 'mismatch');
});
test('a report may win through the final route check; sealing precedes only the single FIN write', () => {
  const finish = run.slice(run.indexOf('const openFinish ='));
  const lastCheck = finish.lastIndexOf('await recheck()');
  assert.ok(lastCheck >= 0 && finish.indexOf('reports.seal()') > lastCheck);
  assert.ok(finish.indexOf('reports.seal()') < finish.indexOf('ackReader.arm()'));
  assert.equal(run.match(/reports.seal\(\)/g)?.length, 1);
  assert.ok(run.includes("server.on('close'") && run.includes('server === listener'));
});
