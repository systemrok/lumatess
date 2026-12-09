import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('the four bundled guide chapters include their own instructions and resolve all local topics',async()=>{
 const file=new URL('../app/public/platform-guide-content.js',import.meta.url);
 assert.ok(await readFile(file,'utf8').catch(()=>''),'bundled guide module missing');
 const {guides}=await import(file);
 for(const [key,title,needle] of [['web','Web','npm start'],['windows','Windows','Windows-x64.zip'],['macos','macOS','Gatekeeper'],['android','Android','Android.apk']]){
  const html=guides[key];assert.match(html,new RegExp(`<h2[^>]*>${title} help</h2>`));assert.ok(html.includes(needle),key);
  assert.equal(html.includes('id="ap-setup"'),key==='windows'||key==='macos');
  const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);assert.equal(ids.length,new Set(ids).size);
  for(const [,id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(id),id);
  assert.doesNotMatch(html,/<script|<iframe| on[a-z]+=/i);
 }
});

test('Android Help describes the included Clock faces and Music effects', async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 const {presets}=JSON.parse(await readFile(new URL('../app/resources/mode-pack/manifest.json',import.meta.url),'utf8'));
 const help=guides.android.replace(/<[^>]+>/g,'');
 for (const [mode,label] of [['clock','Clock faces'],['music','Music effects']])
  assert.ok(help.includes(`${presets.filter(p=>p.mode===mode).length} ${label}`),label);
 assert.doesNotMatch(help,/optional preset pack/i);
});

test('Android guide and package README describe standalone New playback',async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 const text=await readFile(new URL('../platforms/android-test/README.md',import.meta.url),'utf8');
 for(const s of [guides.android.replace(/<[^>]+>/g,''),text.replaceAll('**','')]){
  assert.ok(s.includes('seven bundled animations without a server'));
  assert.doesNotMatch(s,/preview only on Android|Playing a New animation requires a compatible server/i);
 }
});

test('desktop release READMEs describe the shipped preset catalog without edition qualifiers', async()=>{
 const {presets}=JSON.parse(await readFile(new URL('../app/resources/mode-pack/manifest.json',import.meta.url),'utf8'));
 for (const platform of ['WINDOWS','MAC']) {
  const readme=await readFile(new URL(`../platforms/desktop/${platform}.md`,import.meta.url),'utf8');
  assert.doesNotMatch(readme,/optional preset pack|presets supplied with your edition/i,platform);
  for (const [mode,label] of [['clock','Clock faces'],['music','Music effects']])
   assert.ok(readme.includes(`${presets.filter(p=>p.mode===mode).length} ${label}`),`${platform}: ${label}`);
 }
});

test('each guide ends with the legal text in its release README, in order and verbatim', async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 for(const [edition,html] of Object.entries(guides)){
  // Mac packaging appends the Windows legal block; Android's package README has
  // no independent notice, so it and Web use the public release README.
  const desktop=['windows','macos'].includes(edition);
  const readme=await readFile(new URL(desktop?'../platforms/desktop/WINDOWS.md':'../README.md',import.meta.url),'utf8');
  const legal=readme.replaceAll('\r\n','\n').split('\n## Licenses\n')[1].split('\n## Rebuild')[0];
  const expected=['Licenses',...legal.trim().split(/\n\s*\n/).map(x=>x.replace(/^## /,'').trim())];
  const start=html.indexOf('>Licenses</h3>');assert.notEqual(start,-1,edition+' missing release notices');
  const text=html.slice(start+1).split(/<[^>]+>/).map(x=>x.trim()).filter(Boolean);
  assert.deepEqual(text,expected,edition);
 }
});

test('desktop guides distinguish each setup light sequence from completion and saving', async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 for(const key of ['windows','macos']){
  const [,ap,smart]=guides[key].split(/<h3 id="(?:ap|smart)-setup">/).map(x=>x.replace(/<[^>]+>/g,' '));
  assert.ok(/already powered on[\s\S]*5 seconds[\s\S]*blinks white[\s\S]*release[\s\S]*3 seconds[\s\S]*blinks yellow/i.test(ap),key+' AP entry');
  assert.ok(/blinking purple/i.test(ap) && /solid/i.test(ap),key+' AP indicators');
  assert.ok(/already powered on[\s\S]*5 seconds[\s\S]*blinks white/i.test(smart),key+' Smart entry');
  assert.ok(/blinking red[\s\S]*blinking green[\s\S]*usually goes dark/i.test(smart),key+' Smart indicators');
  assert.ok(/automatically saved/i.test(ap) && /automatically saved/i.test(smart),key+' after confirmed completion');
 }
});

test('each edition links to selection, controls and troubleshooting without requiring provisioning', async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 for (const [edition,html] of Object.entries(guides)) {
  for (const topic of ['find-and-select-your-tittle','use-the-controls','troubleshooting']) {
   assert.ok(html.includes(`href="#${topic}"`),`${edition}: missing shortcut to ${topic}`);
   assert.ok(html.includes(`id="${topic}"`),`${edition}: missing section ${topic}`);
  }
  for (const label of ['Mode at selection','Manage devices','Lamp','Brightness','next explicit start','Microphone sensitivity','Factory','New','Details'])
   assert.ok(html.includes(label),`${edition}: missing ${label}`);
  if (['web','android'].includes(edition)) {
   assert.doesNotMatch(html,/id="(?:ap|smart)-setup"|Send Wi-Fi credentials/);
   if(edition==='web') assert.match(html,/does not send Wi-Fi credentials/i);
   else {assert.match(html,/Open Android AP setup/);assert.match(html,/precise location/);assert.match(html,/without encryption/);assert.match(html,/Physical provisioning has not been verified/);}
  }
 }
});
