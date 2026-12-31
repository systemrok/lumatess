// Pure wire comparisons only. No socket, credential sender, or setup session.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as smart from '../app/src/setup-smart-completion.js';
import {createSetupNetworkLog} from '../app/src/network-log.js';

// Firmware 2.10, synthetic 10-byte UTF-8 name. NUL and CR/LF also occur inside
// the hardware and network fields: delimiter splitting would misidentify them.
const expected=Buffer.from('7003 507269736d20f09f9486 00 02030d0a0005 0a040009 0d0a'.replaceAll(' ',''),'hex');
test('Finish distinguishes each mismatched field without accepting any 25-byte near match',()=>{
  assert.equal(expected.length,25);
  assert.equal(typeof smart.compareSmartFinish,'function');
  for(let n=0;n<expected.length;n++)assert.equal(smart.compareSmartFinish(expected.subarray(0,n),expected),'pending');
  assert.equal(smart.compareSmartFinish(expected,expected),'confirmed');
  for(let i=0;i<expected.length;i++){
    const field=i<2?'header':i<12?'name':i===12?'separator':i<19?'mac':i<23?'ip':'terminator';
    for(let byte=0;byte<256;byte++){
      if(byte===expected[i])continue;
      const changed=Buffer.from(expected);changed[i]=byte;
      for (const n of [i+1,expected.length])
        assert.equal(smart.compareSmartFinish(changed.subarray(0,n),expected),'smart-reply-'+field);
    }
  }
  for(const tail of [Buffer.from([0]),expected])assert.equal(smart.compareSmartFinish(Buffer.concat([expected,tail]),expected),'smart-reply-extra');
  assert.equal(smart.compareSmartFinish(Buffer.from('00000d0a','hex'),expected),'smart-reply-header');
});

test('copyable Smart stages identify retry, timeout phase and first mismatched field without raw replies',()=>{
  const log=createSetupNetworkLog('win32',()=>({}));
  const trace=log.beginSetup('smart');
  const stages=['smart-connect','smart-connect-retry','smart-retry-link','smart-retry-denied','smart-connected',
    'smart-status-write','smart-status-received','smart-neighbor','smart-link',
    'smart-inventory','smart-path','smart-wifi-ok','smart-route-ok','smart-inventory-ok','smart-finish-connect','smart-finish-wait',
    'smart-reply-header','smart-reply-name','smart-reply-separator','smart-reply-mac','smart-reply-ip',
    'smart-reply-terminator','smart-reply-extra','smart-reply-partial','smart-reply-missing','smart-reply-timeout'];
  for(const stage of [...stages,'smart-reply-PRIVATE'])trace(stage,{data:'PRIVATE',ssid:'PRIVATE',raw:expected});
  const {events}=log.snapshot();
  assert.equal(events.length,stages.length);
  assert.equal(new Set(events.map(e=>e.outcome.split(' (+')[0])).size,stages.length);
  assert.ok(events.every(e=>e.operation==='Smart setup' && e.operationId===1 && e.step==='Verification'));
  assert.match(events.find((_,i)=>stages[i]==='smart-reply-ip').outcome,/IPv4/);
  assert.match(events.find((_,i)=>stages[i]==='smart-reply-mac').outcome,/MAC/);
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE|50726973|02:03|Prism|10\.4\.0/);
});

import * as policy from '../app/public/studio-completion.js';
import {readFileSync} from 'node:fs';
test('only a verified Smart target with an unconfirmed Finish can offer a manual address check',()=>{
  assert.equal(typeof policy.smartCheckAddress,'function');
  const result={state:'completion-unconfirmed',ip:'10.4.2.12',attempted:true,ambiguous:false};
  assert.equal(policy.smartCheckAddress('smart',result),result.ip);
  assert.equal(policy.smartCheckAddress('ap',result),null);
  for (const patch of [{state:'reported'},{state:'cancelled'},{state:'completed'},{state:'ap-finish-unconfirmed'},
    {ambiguous:true},{attempted:false},{ip:'10.2.3.4:9999'},{ip:'10.0.0.2\n'},{ip:'172.32.0.1'},
    {ip:'127.0.0.1'},{ip:'192.168.1.1'},{ip:'10.1.299.2'},{ip:'0.0.0.0'},{ip:'8.8.8.8'}])
    assert.equal(policy.smartCheckAddress('smart',{...result,...patch}),null);
});
test('manual fallback only fills Connect after release; does not save, start, select, confirm or operate a Tittle',()=>{
  const ui=readFileSync(new URL('../app/public/setup-wizard.js',import.meta.url),'utf8');
  const device=readFileSync(new URL('../app/public/studio-device.js',import.meta.url),'utf8');
  assert.match(device,/address\.id\s*=\s*'connect-address'/);
  const action=ui.split("button(actions,'Use address in Settings',")[1]?.split("button(actions,'Done'")[0];
  assert.ok(action?.includes('event.isTrusted') && action.includes('live(token)') && action.includes('ticket'));
  assert.match(action,/close\(\);[\s\S]+address\.value=checkIp;[\s\S]+address\.focus\(\)/);
  assert.doesNotMatch(action,/\.click\(|\bapi\(|\bfetch\(|\.dispatchEvent|\bprobe\(|\bclaim\(|\.submit\(|\bstart\(/);
  assert.match(ui,/waterfall[\s\S]{1,140}Probe and select/);
  assert.match(ui,/case 'completion-unconfirmed':return void stopWith\('smart-unconfirmed'\)/);
  assert.match(ui,/case 'ap-unconfirmed':case 'ap-finish-unconfirmed':return void stopWith\('unconfirmed'\)/);
});

test('a short identity uses its own field boundaries; malformed expectations cannot confirm themselves',()=>{
  const short=Buffer.from('700341000203040506070a0400090d0a','hex');
  assert.equal(smart.compareSmartFinish(short,short),'confirmed');
  for(const [offset,field] of [[2,'name'],[3,'separator'],[4,'mac'],[10,'ip'],[14,'terminator']]){
    const other=Buffer.from(short);other[offset]^=1;
    assert.equal(smart.compareSmartFinish(other,short),'smart-reply-'+field);
  }
  for(const malformed of [null,Buffer.alloc(0),short.subarray(1),short.subarray(0,-1),Buffer.alloc(25)])
    assert.notEqual(smart.compareSmartFinish(malformed,malformed),'confirmed');
});

test('Android field labels resolve to native and viewer events only after exact comparison fails',()=>{
  const src=name=>readFileSync(new URL(`../platforms/android-test/src/local/lumatess/preview/${name}.java`,import.meta.url),'utf8');
  const labels=[...src('SmartPolicy').matchAll(/return "(SMART_REPLY_[A-Z]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(labels).size,6);
  const log=src('SetupLog'),view=readFileSync(new URL('../app/public/local-logs.js',import.meta.url),'utf8');
  for(const label of [...labels,'VERIFY_RECONNECT','FINISH_REPLY_MISMATCH']){
    assert.match(log,new RegExp(`\\b${label}\\b`));assert.match(view,new RegExp(`\\b${label}\\b`));
  }
  assert.match(src('SmartProvision'),/if\(!Arrays\.equals\(reply,info\)\)\{[^}]+SmartPolicy\.mismatchField\(info,reply\)[^}]+throw new IOException\(\);/);
});
