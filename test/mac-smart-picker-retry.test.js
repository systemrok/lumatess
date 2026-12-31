import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../app/public/setup-wizard.js',import.meta.url),'utf8');
const picker=source.match(/^  function radioPicker\([^]*?^  \}/m)[0];
async function fixture(replies,mac=true){
 let calls=0,clock=1000,active=true,delay,job,refresh,focus=true;const win=new EventTarget(),doc=new EventTarget(),controller=new AbortController();
 const elem=()=>Object.assign(new EventTarget(),{append(){},prepend(){},remove(){},insertBefore(){},replaceChildren(){},setAttribute(){},options:[],value:''});doc.createElement=elem;doc.hasFocus=()=>focus;doc.hidden=false;
 const sender={},draft={ssid:'fixture',sender};const c={title:elem(),window:win,document:doc,controller,draft,macHost:mac,macWifiAutofill:mac,requireDraft:()=>true,live:()=>active,node:elem,button:()=>refresh=elem(),performance:{now:()=>clock},timer:null,setTimeout:(cb,ms)=>{job=cb;delay=ms;return 7},clearTimeout:()=>{job=null},access:{},radioNotice(){},radioHintModel:rows=>({options:rows,suggestion:rows[0]?.bssid}),scanMessage:()=>'',accessRecovery:()=>({}),macPermission:async()=>'allowed',api:async()=>{++calls;clock+=21;const status=replies.shift();return {status,radios:status==='ok'?[{bssid:'02:11:22:33:44:55',dbm:-40}]:[]}}};
 const area=elem(),adv=elem(),radio=elem();radio.parentElement=elem();runInNewContext(`(${picker})`,c)(sender,1,radio,area,adv,()=>{},true);const settle=()=>new Promise(r=>setImmediate(r));await settle();return {selection:()=>radio.value,calls:()=>calls,delay:()=>delay,refresh,blur:()=>{focus=false;win.dispatchEvent(new Event('blur'));focus=true},leave:()=>{active=false;controller.abort()},tick:async()=>{const cb=job;job=null;clock+=delay||0;cb?.();await settle()}};
}
test('Mac scans now and retries unavailable once at the five-second start-to-start limit',async()=>{const s=await fixture(['unavailable','unavailable']);assert.equal(s.calls(),1);assert.equal(s.delay(),4979);await s.tick();assert.equal(s.calls(),2);await s.tick();assert.equal(s.calls(),2);assert.equal(s.refresh.disabled,false);});
test('a successful foreground retry fills the picker without manual refresh',async()=>{const s=await fixture(['unavailable','ok']);assert.equal(s.selection(),'');await s.tick();assert.equal(s.selection(),'02:11:22:33:44:55');assert.equal(s.calls(),2);assert.equal(s.refresh.disabled,false);});
test('changing view or losing focus cancels the deferred Mac scan',async()=>{for(const action of ['blur','leave']){const s=await fixture(['unavailable','unavailable']);s[action]();await s.tick();assert.equal(s.calls(),1);}});
test('no retry for successful or empty scans or Windows unavailable',async()=>{for(const [reason,mac] of [['ok',true],['no-match',true],['unavailable',false]]){const s=await fixture([reason],mac);assert.equal(s.calls(),1);assert.equal(s.delay(),undefined);}});
