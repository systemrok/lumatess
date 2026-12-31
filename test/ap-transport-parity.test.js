// Pure policy and static wiring only. Never start an AP backend, socket or wizard.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as ap from '../app/src/setup-ap.js';
const source=readFileSync(new URL('../app/src/setup-ap.js',import.meta.url),'utf8');

test('AP validates each unmodified field before inventory, packet construction or write',()=>{
  const guard=source.slice(source.indexOf('function validFields('),source.indexOf('export function createAPBackend'));
  assert.ok(guard.includes('Buffer.byteLength(text) >= min && Buffer.byteLength(text) <= max') && guard.includes("typeof text === 'string'"));
  assert.ok(guard.includes(String.raw`/[\0\r\n\uD800-\uDFFF]/u.test(text)`));
  assert.ok(guard.includes('validText(ssid, 1, 32)') && guard.includes('!!ssid.trim()') && guard.includes("ssid !== 'Tittle-AP'"));
  assert.ok(guard.includes("password === '' || validText(password, 8, 63)"));
  const run=source.slice(source.indexOf('async function runAP('));
  assert.ok(run.indexOf('if (!validFields(ssid, password)) throw failure();')>=0);
  assert.ok(run.indexOf('validFields(')<run.indexOf('await snapshot()'));
  assert.ok(run.includes('packet = configPacket(ssid, password, address)'));
  assert.ok(!/\b(?:ssid|password)\s*=|\.trim\(/.test(run));
});

// Test only the byte parser and callback evidence; no transport fixtures.
function frame(name, host=8, last=6) {
  return Buffer.concat([Buffer.from([0x70,8]),Buffer.from(name),Buffer.from([0,0x60,2,3,4,5,last,10,0,0,host,13,10])]);
}
const desk={ip:'10.0.0.8',mac:'60:02:03:04:05:06',name:'Desk'};
test('address proof needs exactly one bounded AP frame and a valid, unmodified UTF-8 name',()=>{
  assert.equal(typeof ap.parseReport,'function');
  for(const name of ['A',' Desk ','λ'.repeat(10),'🌕'.repeat(5)])
    assert.deepEqual(ap.parseReport(frame(name)),{...desk,name});
  const valid=frame('Desk');
  for(const bad of [null,[],new Uint8Array(valid),valid.subarray(0,-1),Buffer.concat([valid,valid]),
    ...['','  ','B\0D','\n','\u200d','\ufffd','\ufeffDesk','λ'.repeat(10)+'a',Buffer.from([0xc0,0x80])].map(n=>frame(n))])
    assert.equal(ap.parseReport(bad),null);
  for(const [offset,value] of [[0,0],[1,4],[7,1],[13,127],[17,0],[18,0]]){
    const bad=Buffer.from(valid);bad[offset]=value;assert.equal(ap.parseReport(bad),null);
  }
});

test('exact duplicates are harmless, including a fragmented duplicate during the final drain',()=>{
  assert.deepEqual(ap.createAPReports().result('confirmed',true),{ip:null,completion:'confirmed',finishAttempted:true});
  const data=frame('Desk');
  for(let cut=1;cut<data.length;cut++){
    const reports=ap.createAPReports();
    reports.begin()(data);
    const read=reports.begin();
    assert.equal(read(data.subarray(0,cut)),'fragment');
    assert.equal(reports.blocked,true);
    assert.equal(read(data.subarray(cut)),'reported');
    assert.equal(reports.blocked,false);
    assert.deepEqual(reports.result('confirmed',true),{...desk,completion:'confirmed',finishAttempted:true});
  }
});

test('conflicts cannot be cleared by a late match; no candidate or fallback survives a FIN receipt',()=>{
  for(const mismatch of [frame('Desk',9),frame('Desk',8,7),frame('Desk '),frame('desk')]){
    const reports=ap.createAPReports();
    reports.begin()(frame('Desk'));
    reports.begin()(mismatch);
    reports.begin()(frame('Desk'));
    assert.equal(reports.blocked,true);
    assert.equal(reports.result('not-sent',false).ambiguous,true);
    for(const completion of ['confirmed','unconfirmed']){
      // Session handles ambiguous before completion: post-write veto must use incompleteReport.
      assert.deepEqual(reports.result(completion,true),{ip:null,incompleteReport:true,completion,finishAttempted:true});
    }
  }
});

test('missing, malformed, oversized and trailing callback bytes never count as silence or as a match',()=>{
  const valid=frame('Desk');
  for(const chunks of [[],[valid.subarray(0,-1)],[frame('')],[Buffer.alloc(36),valid],[valid,Buffer.from([0])],[valid,valid]]){
    const reports=ap.createAPReports(),read=reports.begin();
    for(const chunk of chunks)read(chunk);
    reports.begin()(valid);
    assert.equal(reports.blocked,true);
    assert.deepEqual(reports.result('confirmed',true),{ip:null,incompleteReport:true,completion:'confirmed',finishAttempted:true});
  }
  const lost=ap.createAPReports();lost.veto();lost.begin()(valid);
  assert.equal(lost.result('confirmed',true).incompleteReport,true);
});

test('the transport rechecks callback evidence at write and drains even with a report, without replay',()=>{
  const run=source.slice(source.indexOf('async function runAP('));
  const observe=run.slice(run.indexOf("server.on('connection'"),run.indexOf('// Only bind failures'));
  assert.ok(observe.includes('const status = read(chunk)'));
  assert.match(observe,/if \(status === 'reported'\) \{\s*candidate\.resolve\(true\);/);
  assert.ok(run.includes("server.on('drop'"));
  assert.ok(run.includes('if (reports.blocked || (authorized && !authorized())'));
  assert.ok(run.includes("if (reports.blocked) return result('not-sent')"));
  assert.equal(run.match(/await write\(socket, packet/g)?.length,1);
  assert.equal(run.match(/await write\(finishSocket, FIN/g)?.length,1);
  const drain=run.slice(run.indexOf('if (finishAttempted && drainMs'),run.indexOf('return result(completion)'));
  assert.ok(drain.includes('Math.min(drainMs, 1000, deadline - performance.now())'));
  assert.ok(!drain.includes('candidate.promise') && !drain.includes('!report'));
  assert.ok(run.includes('performance.now() >= ackUntil'));
});

test('post-Finish callbacks cannot introduce a new target or bypass the duplicate limit',()=>{
  const desk=frame('Desk'), late=ap.createAPReports();
  late.seal();late.begin()(desk);
  assert.equal(late.result('confirmed',true).incompleteReport,true);
  const reports=ap.createAPReports();reports.begin()(desk);reports.seal();
  for(let i=0;i<16;i++)reports.begin()(desk);
  assert.equal(reports.blocked,false);
  reports.begin()(desk);
  assert.equal(reports.result('confirmed',true).incompleteReport,true);
});
