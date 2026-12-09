import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {smartNetworks} from '../app/src/setup-smart.js';
import {readMacHints,requestMacWifiAccess} from '../app/src/setup-mac.js';
const station={interface:'en0',address:'10.0.0.77',netmask:'255.255.255.0'};
const radio='02:12:34:ab:cd:ef',ssid64=Buffer.from('home').toString('base64');
test('Refresh adapters receives the BSSID from an already-authorized app without prompting or spawning',async()=>{
 let reads=0,spawns=0,requests=0;
 const binding={snapshot(hints,diag){assert.equal(hints,true);assert.equal(diag,true);reads++;return JSON.stringify([{interface:'en0',ssid64,bssid:radio}]);},requestAuthorization(){requests++;}};
 const list=()=>[station];const [row]=await smartNetworks({platform:'darwin',list,read:()=>readMacHints({list,binding,run:()=>{spawns++;throw Error();}})});
 assert.deepEqual([row.ssid,row.bssid,reads,spawns,requests],['home',radio,1,0,0]);
});
test('Wi-Fi adapter does not use any external interpreter to read, diagnose or request access',()=>{
 const text=readFileSync(new URL('../app/src/setup-mac.js',import.meta.url),'utf8');assert.doesNotMatch(text,/\/usr\/bin\/(?:osascript|swift)|requestAlwaysAuthorization/);
});
test('unavailable native permission request does not wait for a prompt that never opened',async()=>{
 let waits=0;
 const binding={authorization:()=> 'undecided',requestAuthorization:()=> 'unavailable'};
 assert.equal(await requestMacWifiAccess({binding,wait:async()=>{waits++;}}),'unavailable');
 assert.equal(waits,0);
});
test('the native prompt keeps one strong owner until a definite authorization result, not a deadline',()=>{
 const src=readFileSync(new URL('../platforms/desktop/mac-wifi.m',import.meta.url),'utf8');
 assert.ok(!/dispatch_after|NSTimer|performSelector:[^;]*afterDelay:/.test(src),'elapsed time must not discard a pending macOS client');
 assert.match(src,/static LumatessWiFiConsent \*pendingConsent;/);
 assert.match(src,/@property\(nonatomic, strong\) CLLocationManager \*manager/);
 assert.match(src,/pendingConsent = owner;[\s\S]*manager.delegate = owner;[\s\S]*\[manager requestWhenInUseAuthorization\]/);
 assert.match(src,/locationManagerDidChangeAuthorization:[\s\S]*pendingConsent == self && self.manager == manager[\s\S]*CurrentAuthorization\(\)/);
 const current=src.slice(src.indexOf('static NSString *CurrentAuthorization'),src.indexOf('@implementation'));
 assert.match(current,/@"denied"/);assert.match(current,/@"allowed"/);
 assert.doesNotMatch(current,/if \(!\[state isEqualToString:@"undecided"\]\)/); // unknown is not a decision
});
test('missing native binding cannot initiate a permission prompt',async()=>{assert.equal(await requestMacWifiAccess({binding:null}),'unavailable');});
