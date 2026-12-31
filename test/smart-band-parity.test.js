// Offline selector and source contracts only. No native queries or setup execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {smartNetworks,sameRadio,sameSmartSender} from '../app/src/setup-smart.js';

const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const row={interface:'wifi',address:'10.7.7.2',netmask:'255.255.255.0'};
const home={ssid:' Home ',bssid:'02:aa:bb:cc:dd:01'};
const original='02:aa:bb:cc:dd:02';
async function offer(fields,platform='win32') {
  const record={interface:row.interface,localIp:row.address,ssid64:Buffer.from(home.ssid).toString('base64'),bssid:original,...fields};
  const [result]=await smartNetworks({platform,list:()=>[row],read:()=>[record]});
  return result;
}

test('only reliable band evidence enables wireless offers; preserve the observed sender',async()=>{
  for(const fields of [{},{channel:1},{channel:44},{otherBand:true},{otherBand:false},{frequencyMHz:null},
    {frequencyMHz:'2412'},{frequencyMHz:0},{frequencyMHz:5925},{frequencyMHz:5999},{band:5},
    {band:'unknown',frequencyMHz:2412},{band:'2.4',frequencyMHz:5180},{band:'2.4',otherBand:true}]){
    const n=await offer(fields);
    assert.equal(n.band,'unknown',JSON.stringify(fields));assert.equal(n.blocked,true);assert.equal(n.crossBand,undefined);
  }
  for(const [frequencyMHz,band] of [[2412,'2.4'],[2484,'2.4'],[5180,'5'],[5885,'5'],[5935,'6'],[5955,'6'],[7115,'6']]){
    for(const n of [await offer({frequencyMHz}),await offer({band},'darwin')]){
      assert.equal(n.band,band);assert.equal(n.blocked,undefined);assert.equal(n.crossBand,band==='2.4'?undefined:true);
      assert.equal(n.ssid,home.ssid);assert.equal(n.bssid,original);
    }
  }
});

test('only a complete high-band association can accept a distinct target on that exact SSID',async()=>{
  for(const band of ['5','6']){
    for(const missing of [{ssid64:null},{bssid:null},{bssid:'02:00:00:00:00:00'},
      {ssid64:'VGl0dGxlLUFQ'},{ssid64:'ICAg'},{bssidReason:'association-changed'}]){
      const n=await offer({band,...missing});
      assert.equal(n.band,band);assert.equal(n.blocked,true);assert.equal(n.crossBand,undefined);
    }
    const pinned=await offer({band});
    for(const check of [sameRadio,sameSmartSender]){
      assert.equal(check(pinned,{...pinned},home),true);
      for(const patch of [{choice:'other'},{localIp:'10.7.7.9'},{interface:'other'},{ssid:'Home'},
        {ssid:''},{bssid:''},{bssid:home.bssid},{bssid:'02:aa:bb:cc:dd:03'},{blocked:true},
        {band:'unknown'},{band:'2.4'},{band:band==='5'?'6':'5'},{crossBand:undefined}]){
        assert.equal(check(pinned,{...pinned,...patch},home),false,JSON.stringify(patch));
        assert.equal(check({...pinned,...patch},pinned,home),false,JSON.stringify(patch));
      }
      for(const patch of [{ssid:'Home'},{ssid:' home '},{bssid:original.toUpperCase()},{bssid:''},{bssid:'01:aa:bb:cc:dd:01'}])
        assert.equal(check(pinned,pinned,{...home,...patch}),false);
    }
  }
});

test('withheld 2.4 GHz observations may be filled, never contradicted or lost',async()=>{
  const n=await offer({band:'2.4',bssid:home.bssid});
  const blank=await offer({band:'2.4',bssid:'',ssid64:''});
  assert.equal(blank.blocked,undefined);
  for(const check of [sameRadio,sameSmartSender]){
    assert.ok(check(blank,blank,home));assert.ok(check(blank,n,home));assert.ok(check(n,n,home));
    assert.ok(!check(n,blank,home));assert.ok(!check(n,n,{...home,bssid:original}));
    assert.ok(!check(blank,{...n,ssid:'Other'},home));
    for(const patch of [{band:undefined},{band:'unknown'},{band:'6'},{crossBand:true},
      {choice:undefined},{interface:''},{localIp:undefined},{ssid:false},{bssid:0}]){
      const unsupported={...n,...patch};
      assert.ok(!check(unsupported,unsupported,home));assert.ok(!check(n,unsupported,home));
    }
  }
});

test('only Smart requests the Windows BSS cache, checked against a stable current association',()=>{
  const cs=source('app/src/setup-wlan.cs'),js=source('app/src/setup-smart.js');
  assert.ok(cs.includes('WlanGetNetworkBssList(h,ref id,IntPtr.Zero'));
  assert.doesNotMatch(cs,/WlanGetProfile|WlanConnect\(/);
  assert.doesNotMatch(cs.slice(cs.indexOf('public static Snapshot Inspect()')),/WlanScan/);
  assert.match(cs,/if \(refresh\)[\s\S]*WlanScan\(h,ref id,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero\)/);
  assert.match(cs,/size<Header \|\| size>MaxListBytes[\s\S]*Marshal.Copy\(data,list[\s\S]*DecodeFrequency\(list,record.bssid,record.ssid64\)[\s\S]*finally[^}]+WlanFreeMemory\(data\)/);
  assert.match(cs,/CachedFrequency\(h,id,record,result\)[\s\S]*Decode\(Current\(h,id,result\)\)[\s\S]*after.bssid==record.bssid && after.ssid64==record.ssid64[\s\S]*frequencyMHz=record.frequencyMHz/);
  assert.ok(js.includes('includeBand:true'));assert.ok(js.includes('[LumatessWlan]::Inspect($true)'));
});

test('CoreWLAN maps known channel bands inside both native samples; no inferred default',()=>{
  const native=source('platforms/desktop/mac-wifi.m');
  const sample=native.slice(native.indexOf('static NSDictionary *ReadHints'),native.indexOf('static NSData *StationJSON'));
  for(const key of ['kCWChannelBand2GHz','kCWChannelBand5GHz','kCWChannelBand6GHz','@"unknown"','@"band"'])assert.ok(sample.includes(key),key);
  assert.ok(native.includes('[first isEqualToDictionary:last]'));
});

test('Smart stops TX after collection but keeps validating replies through the synchronous Finish gate and ACK',()=>{
  const runner=source('app/src/setup-smart.js').split('export function createSmartRunner')[1];
  for(const term of ['env.now()+60000','env.now()-start>=45000','collect=env.later(()=>finish(null,first),2000)'])assert.ok(runner.includes(term),term);
  const receive=runner.slice(runner.indexOf("rx.on('message'"),runner.indexOf('async function watchRadio'));
  assert.doesNotMatch(receive,/if\(expired\(\)\)/,'collection settling must not disable later reports');
  assert.match(receive,/candidate\(frame,from,[^;]+[\s\S]*first.ip!==value.ip \|\| first.mac!==value.mac\)veto\('ambiguous'\)/);
  assert.match(runner,/if\(!finishAttempted\)completionController.abort\(\)/);
  assert.match(runner,/await close\(tx\)[\s\S]*beforeFinish=device=>[\s\S]*vetoed \|\| finishAttempted[\s\S]*options.beforeFinish\(device\)!==true[\s\S]*finishAttempted=true;[\s\S]*await env.completeSmart\([\s\S]*stopAt,confirmSmart,beforeFinish/);
  assert.match(runner,/completion,[\s\S]*completion==='confirmed'\?\{mac:value.mac\}[\s\S]*vetoed\?\{ambiguous:true\}[\s\S]*finally[\s\S]*await close\(rx\)/);
  assert.equal(runner.indexOf('await close(rx)'),runner.lastIndexOf('await close(rx)'));
  const completion=source('app/src/setup-smart-completion.js');
  assert.match(completion,/beforeFinish\(first\)!==true\)return fail\(\);\s*attempted=true;\s*\}\s*sent=true;s.write\(packet\)/);
});
