import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const src=readFileSync(new URL('../app/public/setup-wizard.js',import.meta.url),'utf8');
const fn=name=>src.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`,'m'))[0].trim();
// Isolated presentation functions only; no wizard, native bridge or transport.
function specimen(mac=false){
 const renders=[],buttons=[],checks=[];let resolve;
 const ctx={method:'ap',macHost:mac,winAPPrepare:!mac,macWifiAutofill:mac,macPermission:async()=>'allowed',step:0,inlineAP:null,main:{},actions:{querySelector:()=>null},pendingReturn:null,status:{},draft:{ssid:'Fixture'},verifyingAP:'Checking',requireDraft:()=>true,controller:{signal:{}},onReturn:()=>{},settings:()=>({remove(){}}),cue:()=>{},cancelButton:()=>{},validIp:()=>false,validMac:()=>false,live:t=>t===ctx.step,summary:()=>assert.fail('unexpected home summary'),screen:title=>{renders.push(title);return ++ctx.step},node:()=>({setAttribute(){},remove(){},append(){}}),button:(_p,label)=>({label,remove(){}}),connectButton:(_t,label)=>{const b={label};buttons.push(b);return b},wrongWifi:()=>checks.push('wrong'),api:path=>{checks.push(path);return new Promise(r=>{resolve=r})}};
 for(const name of ['prepare','checkAP'])ctx[name]=runInNewContext(`(${fn(name)})`,ctx);
 return {ctx,renders,buttons,checks,reply:x=>resolve(x)};
}
test('Windows hotspot verification enables explicit send in the existing preparation step',async()=>{
 const {ctx,renders,buttons,checks,reply}=specimen();ctx.prepare();assert.equal(buttons.length,1,'missing inline send');assert.equal(buttons[0].label,'Send Wi-Fi details to Tittle');assert.equal(buttons[0].disabled,true);
 const p=ctx.checkAP();assert.deepEqual(renders,['Prepare your Tittle']);assert.equal(buttons[0].disabled,true);reply({ready:true});await p;assert.deepEqual(renders,['Prepare your Tittle']);assert.equal(buttons[0].disabled,false);assert.ok(!checks.includes('Fixture'));assert.deepEqual(checks.filter(x=>x.startsWith('setup/')),['setup/ap-prepare']);
});
test('Mac verifies its own hotspot and permission before enabling inline send',async()=>{
 const {ctx,renders,buttons,checks,reply}=specimen(true);ctx.prepare();assert.equal(buttons.length,1);assert.equal(buttons[0].disabled,true);
 const p=ctx.checkAP();await Promise.resolve();await new Promise(r=>setImmediate(r));reply({ready:true});await p;
 assert.deepEqual(renders,['Prepare your Tittle']);assert.equal(buttons[0].disabled,false);assert.equal(buttons[0].label,'Send Wi-Fi details to Tittle');assert.deepEqual(checks.filter(x=>x.startsWith('setup/')),['setup/ap-check']);
});
test('failed or stale verification never enables the send button',async()=>{
 for(const stale of [false,true]){const {ctx,buttons,reply}=specimen();ctx.prepare();const p=ctx.checkAP();if(stale)++ctx.step;reply({ready:stale});await p;assert.equal(buttons[0].disabled,true);}
});
