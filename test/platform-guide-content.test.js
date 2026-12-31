import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
test('the four bundled guide chapters include their own instructions and resolve all local topics',async()=>{
 const file=new URL('../app/public/platform-guide-content.js',import.meta.url);
 assert.ok(await readFile(file,'utf8').catch(()=>''),'bundled guide module missing');
 const {guides}=await import(file);
 for(const [key,title,needle] of [['web','Web','server'],['windows','Windows','Leave Windows Firewall enabled'],['macos','macOS','Location Services'],['android','Android','standalone mode']]){
  const html=guides[key];assert.match(html,new RegExp(`<h2[^>]*>${title} help</h2>`));assert.ok(html.includes(needle),key);
  assert.match(html,/<\/nav>\s*<p><strong>Tittle already on your network\?<\/strong>/,key);
  assert.ok(html.includes('<strong>Setting up a new Tittle?</strong>'),key);
  assert.ok(html.includes('Browse <strong>Factory</strong> or <strong>New</strong>. New animations upload only if the Tittle asks.'),key);
  assert.doesNotMatch(html,/Windows-x64\.zip|macOS-universal\.zip|Android\.apk|npm start|docker compose/i);
  assert.equal(html.includes('id="ap-setup"'),key!=='web');
  const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);assert.equal(ids.length,new Set(ids).size);
  for(const [,id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(id),id);
  assert.doesNotMatch(html,/<script|<iframe| on[a-z]+=/i);
 }
});

test('Help and documentation explain local log controls',async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 const docs=['README.md','docs/platform-help.md','docs/startup-diagnostics.md',
   'platforms/BUILD-POLICY.md','platforms/desktop/WINDOWS.md','platforms/desktop/MAC.md',
   'platforms/android-test/README.md','platforms/android-test/studio/setup-help.html','deploy/README.md'];
 // Public exports omit the private iPhone tree.
 if(existsSync(new URL('../platforms/ios/',import.meta.url)))
  docs.push('platforms/ios/README.txt','platforms/ios/TRACK.md','platforms/ios/ShellSource/platform-guide-content.js');
 const copies={...guides};
 for(const path of docs) copies[path]=await readFile(new URL('../'+path,import.meta.url),'utf8');
 for (const [name,body] of Object.entries(copies)) assert.ok(plain(body).trim(),name);
 for(const [key,html] of Object.entries(guides)){
  if(html.includes('Settings → Logs')) assert.match(plain(html),/Settings → Logs[^.]*\..*Copy log/,key);
 }
});

test('Beta 6 quick Help has one copy of each credit and no retired paragraphs',async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 for(const [key,html] of Object.entries(guides)){
  const quick=html.split('<h3 id="licenses">')[0];
  assert.doesNotMatch(quick,/Mode at selection|Manage devices|If a transfer stops|Check its time zone|Need help\?|A missing reply|Copy log/);
  for(const removed of ["Lumatess combines these sources for offline city search.", "Open Details and check the display before retrying.", "Current conditions require internet access."])assert.ok(!plain(html).includes(removed),key+': '+removed);
  assert.equal((html.match(/City directory data provided by/g)||[]).length,1);
 }
});

test('Beta 6 opens on a short guide with safety, controls and credits visible',async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 for(const [edition,html] of Object.entries(guides)){
  const compact=plain(html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g,''));
  assert.ok(compact.split(/\s+/).length<=500,edition+' exceeds the quick reference budget');
  for(const label of ['Discover','Use device','Brightness','Lamp','Clock','Music','Animation','New animations upload only if the Tittle asks','Check power, network and address.','Probe and select','OpenWeather','GeoNames','SPIN-R','Credits and licenses'])assert.ok(compact.includes(label),edition+': '+label);
  if(edition!=='web'){
   assert.ok(compact.includes('without encryption'),edition+' missing safety warning');
   assert.doesNotMatch(compact,/netsh wlan|sudo wdutil|75 seconds/);
   assert.equal((html.match(/<details class="help-topic">/g)||[]).length,2,edition);
  }
 }
});

const warning = "Your Wi-Fi password is sent without encryption and can be intercepted. Don't use in a crowded area";
const plain = s => s.replace(/<[^>]+>/g,' ').replaceAll('&amp;','&').replaceAll('**','').replace(/\s+/g,' ').trim();
async function nativeInstructions(method){
 const {guides}=await import('../app/public/platform-guide-content.js');
 const copies={};
 for (const [key,path] of Object.entries({windows:'desktop/WINDOWS.md',macos:'desktop/MAC.md',android:'android-test/README.md'})) {
  let html=guides[key];
  let md=(await readFile(new URL('../platforms/'+path,import.meta.url),'utf8')).replaceAll('\r\n','\n');
  if(method){
   html=html.split(`<h3 id="${method.toLowerCase()}-setup">`)[1]?.split('</section>')[0];
   md=md.split(`\n**${method} setup**\n`)[1]?.split(/\n(?:\*\*Smart setup\*\*|### Setup results)\n/)[0];
   assert.ok(html && md,`${key}: missing ${method} setup`);
  }
  copies[key+' Help']=plain(html);
  copies[key+' README']=plain(md);
 }
 return Object.entries(copies);
}
function inOrder(text,labels,source){
 let from=0;
 for (const label of labels) {
  const start=text.indexOf(label,from);
  assert.notEqual(start,-1,`${source}: missing or out of order: ${label}`);
  from=start+label.length;
 }
}

test('native AP instructions omit Back and the redundant home Wi-Fi review',async()=>{
 for(const [source,ap] of await nativeInstructions('AP'))assert.doesNotMatch(ap,/\b(?:Back|Edit)\b|home Wi-Fi name shown/,source);
});

test('every native guide explains cross-band Smart setup and its limits',async()=>{
 for(const [label,guide] of await nativeInstructions()){
  if(label.endsWith(' README'))assert.ok(guide.includes('trust this hotspot') && guide.includes('75 seconds'),label);
  for(const hint of ['Probe and select','5 or 6 GHz','same Wi-Fi name and password','2.4 GHz BSSID','multicast between bands'])assert.ok(guide.includes(hint),label+': '+hint);
 }
});

test('Smart setup checks editable Wi-Fi details before the white waterfall and explicit Connect',async()=>{
 for(const [source,smart] of await nativeInstructions('Smart')){
  const android=source.startsWith('android');
  assert.doesNotMatch(smart,/\bBack\b/,source);
  if(source.endsWith(' Help')){
   inOrder(smart,[android?'Your Wi-Fi':'Your home Wi-Fi','2.4 GHz Wi-Fi',android?'Check Wi-Fi':'Open Wi-Fi settings',
    'password',warning,'Select an access point','Advanced Wi-Fi settings','2.4 GHz BSSID','multicast between bands','Continue',
    'Prepare your Tittle','5 seconds','white waterfall','Connect once',
    '4. Connecting','one minute','Discover','Setup complete','green glow','Done'],source);
   assert.equal(smart.includes('Private Ethernet'),source.startsWith('windows'));
   assert.equal(smart.includes('Local Network'),source.startsWith('macos'));
   if(!android)assert.ok(smart.includes(source.startsWith('windows')?'Open Location settings':'Open Location Services'),source);
   assert.doesNotMatch(smart,/yellow waterfall|Finish setup for this Tittle/i,source);
   continue;
  }
  if(!android){
   assert.ok(smart.includes('Open Wi-Fi settings'),source);
   assert.ok(smart.includes('Turn on Wi-Fi'),source);
   assert.doesNotMatch(smart,/opens? automatically|at most once each|Lumatess opens .*Location/i,source);
   assert.ok(smart.includes('Wi-Fi name first, then the BSSID and signal strength'),source);
   inOrder(smart,['Before you enter a password',source.startsWith('windows')?'Allow location access':'Enable Location Services','Choose a nearby 2.4 GHz network','hidden network','Wi-Fi name (SSID)'],source);
   if(source.startsWith('windows'))assert.ok(smart.includes('choose Open Location settings'),source);
   if(source.startsWith('macos'))assert.ok(smart.includes('Open Location Services'),source);
  }
  inOrder(smart,[android?'Your Wi-Fi':'Your home Wi-Fi','2.4 GHz Wi-Fi',android?'Check Wi-Fi':'automatically','Retry','Wi-Fi name (SSID)','Wi-Fi password',
   warning,'Continue','2. Select an access point','Advanced Wi-Fi settings','Continue','3. Prepare your Tittle','5 seconds','white waterfall animation','Cancel','choose Connect once','4. Connecting','one minute','verifies','5. Setup complete'],source);
  for(const label of ['Cancel','if unsure','8–63','open network','Typed details','multicast between bands']) assert.ok(smart.toLowerCase().includes(label.toLowerCase()),source+': '+label);
  assert.doesNotMatch(smart,/Use Edit or Back|yellow waterfall|Tittle joined Wi-Fi;|I verified the sending network|Confirm this Tittle|Finish setup for this Tittle|including your decision/i,source);
  if(source.startsWith('windows')){
    inOrder(smart,['Private Ethernet','Privacy & security → Location','Location services','desktop apps','Retry','Wi-Fi name (SSID)','Select an access point','Wi-Fi adapter','cannot verify','forward multicast'],source);
   assert.doesNotMatch(smart,/Find access points/);
   assert.ok(smart.includes('Keep Ethernet connected'),source);
   assert.ok(smart.includes('You can leave Wi-Fi off on this PC'),source);
   assert.ok(smart.includes('enter the 2.4 GHz BSSID manually'),source);
  }else assert.doesNotMatch(smart,/Private Ethernet/,source);
  if(source.startsWith('macos')){
   inOrder(smart,['Ethernet on Mac','USB or Thunderbolt','Local Network','without Location Services','Select an access point','enter the 2.4 GHz BSSID manually','forward multicast'],source);
  }else assert.doesNotMatch(smart,/Ethernet on Mac/,source);
 }
});

test('2.4 GHz radio suggestions and manual fallback are covered by each supported native guide',async()=>{
 for(const [source,smart] of await nativeInstructions('Smart')){
  for(const phrase of ['Refresh access points','strongest','automatically','enter the BSSID manually'])assert.ok(smart.includes(phrase),source+': '+phrase);
  assert.doesNotMatch(smart,/Refresh 2.4 GHz radios|several radios match/);
  assert.doesNotMatch(smart.split('2. Select an access point')[0],/BSSID|Advanced Wi-Fi settings/);
  if(!source.startsWith('windows'))assert.doesNotMatch(smart,/allow desktop apps|Open settings/);
  if(source.startsWith('windows'))assert.ok(smart.includes('Wi-Fi adapter'),source);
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
  assert.ok(s.includes('eight bundled animations without a server'));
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

test('offline credits, platform-specific notices and unchanged legal warnings',async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 const read=async path=>(await readFile(new URL('../'+path,import.meta.url),'utf8')).replaceAll('\r\n','\n');
 const mit=plain(await read('LICENSE'));
 assert.ok((await read('README.md')).includes('Factory animations copyright 2016 SPIN-R Ltd.'));
 for(const path of ['SETUP.md','platforms/android-test/README.md','platforms/desktop/WINDOWS.md']){
  const md=await read(path);
  for(const word of ['OpenWeather','GeoNames','https://creativecommons.org/licenses/by/4.0/','Tittle weather service','Factory animations copyright 2016 SPIN-R Ltd.'])assert.ok(md.includes(word),`${path}: ${word}`);
  if(!path.includes('android-test'))for(const name of ['Electron','Chromium','Node.js','FFmpeg','Lesser General Public License'])assert.ok(md.includes(name),name);
 }
 for(const [edition,html] of Object.entries(guides)){
  const desktop=['windows','macos'].includes(edition);
  const readme=await read(desktop?'platforms/desktop/WINDOWS.md':'README.md');
  const warning=desktop?'Warning':'Disclaimer';
  const legal=readme.split(`\n## ${warning}\n`)[1].split('\n## Rebuild')[0];
  const start=html.indexOf(`>${warning}</h3>`);assert.notEqual(start,-1,edition+' missing disclaimer');
  assert.deepEqual(html.slice(start+1).split(/<[^>]+>/).map(x=>x.trim()).filter(Boolean),[warning,...legal.trim().split(/\n\s*\n/).map(x=>x.replace(/^## /,'').trim())],edition);
  const credit=html.slice(html.indexOf('<h3 id="licenses">'),start);
  for(const word of ['Credits and licenses','OpenWeather','GeoNames','CC BY 4.0','Factory animations copyright 2016 SPIN-R Ltd.'])assert.ok(credit.includes(word),`${edition}: ${word}`);
  for(const source of ['OpenWeather','GeoNames','CC BY 4.0'])assert.equal(credit.split(source).length,2,edition+': '+source);
  assert.doesNotMatch(credit,/Tittle weather service/i,edition);
  inOrder(credit,['Software.','Factory animations copyright','Weather.','OpenWeather','GeoNames','CC BY 4.0'],edition);
  assert.doesNotMatch(html,/Weather and location data|weather-notices|third-party-notices|delete this|Data and software notices/i);
  assert.doesNotMatch(html,/setup.results|This edition uses Electron|Desktop software licenses/i,edition);
  assert.equal((credit.match(/<summary>Open source licenses<\/summary>/g)||[]).length,desktop?1:0,edition);
  const notices=credit.match(/<details class="notices"><summary>Open source licenses<\/summary>([\s\S]*?)<\/details>/)?.[1]??'';
  assert.doesNotMatch(notices,/<details|<summary|Lumatess MIT License|Disclaimer/);
  const outside=credit.replace(notices,'');
  assert.doesNotMatch(outside,/Electron|Chromium|Node\.js|FFmpeg|Mantle|ReactiveObjC|Squirrel\.Mac|Bitswift/);
  const headings=[...notices.matchAll(/<h4>([^<]+)<\/h4>/g)].map(m=>m[1]);
  assert.deepEqual(headings,desktop?['Electron',...(edition==='macos'?['Mantle','ReactiveObjC','Squirrel.Mac']:[])]:[],edition);
  if(desktop)assert.match(notices,/Electron uses the MIT License[\s\S]*Chromium[\s\S]*Node\.js[\s\S]*FFmpeg[\s\S]*node-api-LICENSE\.txt/);
  assert.doesNotMatch(html,/Source URLs|<details class="sources"|#weather-notices/i,edition);
  assert.ok(plain(credit.replaceAll('&quot;','"')).includes(mit),edition+' missing full MIT text');
  assert.doesNotMatch(credit,/href="(?!#)|<script|<iframe|<img|\[.+?\]\(/);
  for(const word of ['Electron','Chromium','Node.js','FFmpeg','node-api-LICENSE.txt','LICENSES.chromium.html'])assert.equal(credit.includes(word),desktop,edition+': '+word);
  for(const word of ['Mantle','ReactiveObjC','Squirrel.Mac','Bitswift'])assert.equal(credit.includes(word),edition==='macos',word);
 }
});

test('Mac AP Help and README scope wired verification to a complete report and confirmed Finish',async()=>{
 for(const [source,ap] of await nativeInstructions('AP')){
  if(source.startsWith('macos'))inOrder(ap,['Keep your Mac connected to Ethernet','complete address report',
    'acknowledged Finish','directly after Continue','Open Wi-Fi settings'],source);
  else assert.doesNotMatch(ap,/Keep your Mac connected to Ethernet/,source);
 }
});

test('Windows AP Help and desktop instructions distinguish Ethernet from Wi-Fi return',async()=>{
 for(const [source,ap] of await nativeInstructions('AP')){
  if(source.startsWith('windows')){
   inOrder(ap,['Return to your home network','Private Ethernet',...(source.endsWith(' Help')?['Continue']:['address report','Finish','automatically']),'Open Wi-Fi settings','Discover'],source);
   assert.ok(!ap.includes('Return to your home Wi-Fi'),source);
  }else assert.doesNotMatch(ap,/Private Ethernet|Return to your home network/,source);
 }
});

test('AP instructions separate the missing-report fallback, physical waterfall and Wi-Fi return',async()=>{
 for(const [source,ap] of await nativeInstructions('AP')){
  if(source.endsWith(' Help')){
   inOrder(ap,['Your Wi-Fi','2.4 GHz','Wi-Fi name','password',warning,
    'Prepare your Tittle','5 seconds','white waterfall','3 seconds','yellow','Open Wi-Fi settings','Tittle-AP','without internet','Retry',
    ...(source.startsWith('android')?['Connect your Tittle','verified','choose Connect once']:['verified','choose Send Wi-Fi details to Tittle once']),
    'Watch your Tittle','blue → orange → purple','purple ends','Continue',
    source.startsWith('windows')?'Return to your home network':'Return to your home Wi-Fi','Reconnect to your home Wi-Fi','2.4, 5 or 6 GHz','return to Lumatess','Setup complete','Done','Discover'],source);
   assert.equal(ap.split(warning).length,2,source+' AP warning');
   assert.equal(ap.includes('no Wi-Fi adapter'),source.startsWith('windows'));
   assert.doesNotMatch(ap,/Send Wi-Fi credentials|blinks (white|yellow)/i,source);
   continue;
  }
  inOrder(ap,['Your Wi-Fi','Enter your 2.4 GHz home Wi-Fi details first','Wi-Fi name (SSID)','Wi-Fi password',warning,
   'Continue','memory','five minutes','Prepare your Tittle','5 seconds','white waterfall animation','3 seconds','yellow waterfall animation',
   'Open Wi-Fi settings','Tittle-AP','without internet','trust this hotspot','automatically checks','Retry',...(!source.startsWith('android')?['hotspot is verified','choose Send Wi-Fi details to Tittle once']:['Connect your Tittle','verifies the connection to Tittle-AP','choose Connect once']),'Blue means','Orange means','Purple means','no address report','purple waterfall animation','Yes, finish setup','Not yet',
   'Watch your Tittle','separate screen','Stay connected to Tittle-AP','blue → orange → purple','physical Tittle',
   'purple waterfall animation ends','Continue',source.startsWith('windows')?'Return to your home network':'Return to your home Wi-Fi','Reconnect to your home Wi-Fi','2.4, 5 or 6 GHz','return to Lumatess','independently verify'],source);
  assert.equal(ap.split(warning).length,2,source+' AP warning');
  assert.ok(ap.includes('suggested Wi-Fi name'),source);
  inOrder(ap,['suggested Wi-Fi name','nearby 2.4 GHz network','hidden network','Check Wi-Fi','Changing the network name clears the password'],source);
  if(source.startsWith('windows'))assert.match(ap,/AP setup is disabled when Windows confirms .+no Wi-Fi adapter/,source);
  assert.doesNotMatch(ap,/Send Wi-Fi credentials|Open Android AP setup|blinks (white|yellow)|choose its name from the results/i,source);
 }
});

test('each edition links to selection, controls and troubleshooting without requiring provisioning', async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 for (const [edition,html] of Object.entries(guides)) {
  for (const topic of ['find-and-select-your-tittle','use-the-controls','troubleshooting']) {
   assert.ok(html.includes(`href="#${topic}"`),`${edition}: missing shortcut to ${topic}`);
   assert.ok(html.includes(`id="${topic}"`),`${edition}: missing section ${topic}`);
  }
  for (const label of ['Discover','Saved devices','Use device','Probe and select','Lamp','Brightness','restores the last confirmed mode','Microphone sensitivity','Factory','New','Check power, network and address.'])
   assert.ok(html.includes(label),`${edition}: missing ${label}`);
  if(edition==='web') {
    assert.doesNotMatch(html,/id="(?:ap|smart)-setup"/);
    assert.match(html,/does not send Wi-Fi credentials/i);
    assert.match(html,/standalone Android/);
    assert.doesNotMatch(html,/BSSID|Send Wi-Fi credentials|Finish setup for this Tittle|off by default/);
  }else if(edition==='android') {
    for(const note of ['AP setup','Smart setup','BSSID','precise location','without encryption','Physical provisioning has not been verified'])
     assert.ok(html.includes(note),note);
  }
 }
});

test('verified setup saves and selects the same Tittle before one Lamp request; exceptions are separate',async()=>{
 for(const [source,s] of await nativeInstructions()){
  if(source.endsWith(' Help')){
   assert.doesNotMatch(s,/Setup results|Setup confirmed|Lamp unconfirmed|Couldn’t save|Selection failed|Trouble with setup/,source);
   assert.ok(s.includes('Setup complete') && s.includes('Done'),source);
   continue;
  }
  assert.ok(s.includes('Setup results') && s.includes('Setup confirmed'),source);
  const result=s.slice(s.lastIndexOf('Setup results'));
  inOrder(result,['Setup complete','one verified match','automatically saves','selects','one Lamp command','soft green','name','IP address','MAC address','firmware','Done'],source);
  assert.doesNotMatch(result.split('Done')[0],/Discover|Use device/i,source);
  inOrder(result,['Nothing sent','No reply','may have received','Setup interrupted','nothing was resent','not verified','More than one Tittle','finish command was not sent','No confirmation',
    'Couldn’t save','Selection failed','Lamp not sent','Lamp unconfirmed','not retry'],source);
  assert.doesNotMatch(s,/saved (but )?not selected|usually goes dark|does not .*change your preferred device/i,source);
 }
});

test('setup is native only; hosted Help redirects and permission instructions stay local',async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 const setup=await readFile(new URL('../SETUP.md',import.meta.url),'utf8');
  assert.doesNotMatch(setup,/\bcubes?\b/i,'Setup guide');
 for (const phrase of ['Windows, macOS and standalone Android','Web, Node.js, Docker and hosted Android',warning,'Connect','one Lamp command','soft green'])
  assert.ok(setup.includes(phrase),phrase);
 for(const [source,s] of await nativeInstructions()){
  if(source.startsWith('android')){
   assert.ok(s.includes('Hosted Android cannot set up Wi-Fi.'),source);
   assert.ok(s.includes('Android may request network and location permissions needed for wi-fi.'),source);
  }
  if(source.startsWith('macos'))for(const phrase of ['Open Anyway','Location Services'])assert.ok(s.includes(phrase),source+': '+phrase);
  assert.doesNotMatch(s,/\bcubes?\b/i,source);
 }
 assert.doesNotMatch(guides.web,/waterfall|setup results|Tittle-AP|Wi-Fi password|BSSID|Check Wi-Fi|Lamp unconfirmed/i);
});

test('Android chooser keeps native actions hidden by default and has no credential form',async()=>{
 const html=await readFile(new URL('../platforms/android-test/studio/setup-help.html',import.meta.url),'utf8');
 inOrder(html,['Use standalone mode','aria-label="Smart setup" id="setup-smart-native" hidden>Smart setup<br>',
  'Use your home Wi-Fi.','aria-label="AP setup" id="setup-ap-native" hidden>AP setup<br>',
  'Connect directly to your Tittle’s hotspot.','Already on your network?','Discover','Close'], 'Android chooser');
 assert.doesNotMatch(html,/<(?:form|input|select|textarea|script)\b|Wi-Fi password|phone|computer|Open Android/i);
});

test('manual qualification separates finish, live selection and a single Lamp from passive return',async()=>{
 const load=async name=>plain(await readFile(new URL(`../platforms/android-test/tests/${name}.md`,import.meta.url),'utf8'));
 const manual=await load('SETUP-MANUAL');
 inOrder(manual,['not run','Quick Test','Comprehensive Test',warning,'Connect','white waterfall','yellow waterfall',
  'Tittle-AP','automatically','Retry','Yes, finish setup','Not yet','Watch your Tittle','blue → orange → purple',
  'Continue','Return to your home Wi-Fi','2.4 GHz Wi-Fi','Check Wi-Fi','BSSID','Connect','original deadline',
  'verified','save','select','one Lamp command','soft green','unconfirmed'], 'manual');
 assert.doesNotMatch(manual,/Finish setup for this Tittle|Send Wi-Fi credentials|before approval|time expires at confirmation/);
 const ap=await load('AP-QUALIFICATION');
 inOrder(ap,['Connect','purple waterfall animation','Watch your Tittle','blue → orange → purple','Continue','Return to your home Wi-Fi','read-only','one Lamp command'], 'AP');
 const local=await load('LOCAL-WIFI-QUALIFICATION');
 inOrder(local,['verified','save','select','one Lamp command','passive','read-only'],'local return');
 assert.doesNotMatch(local,/no automatic selection of a setup result/);
});

test('native AP setup explains verified automatic recovery and the ready receipt',async()=>{
 for(const [key,text] of await nativeInstructions('AP')){
  if(key.endsWith(' Help')){
   inOrder(text,['Tittle-AP','without internet','Retry','rejoin Tittle-AP','Watch your Tittle','Continue',key.startsWith('windows')?'Return to your home network':'Return to your home Wi-Fi','Tittle connected and ready','Done','Discover'],key);
   assert.doesNotMatch(text,/Discover and save|Check green Lamp|No reply to Finish/);
   continue;
  }
  inOrder(text,['Reconnect to Tittle-AP','Open Wi-Fi settings','same hotspot','without internet',
    'does not resend','11 seconds','Yes, finish setup','purple waterfall animation',
    'Watch your Tittle','Continue',key.startsWith('windows')?'Return to your home network':'Return to your home Wi-Fi','automatically','saves','selects','soft green','Tittle connected and ready'],key);
  assert.doesNotMatch(text,/Discover and save|Check green Lamp|No reply to Finish/);
 }
});

test('native Help embeds the standalone guides with platform-specific launch paths and local links', async()=>{
 const {guides}=await import('../app/public/platform-guide-content.js');
 const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
 const retired=/Hyper-V|\bVPNs?\b|blink(?:s|ing)?|nicknames?/i;
 for(const [source,text] of await nativeInstructions())assert.doesNotMatch(text,retired,source);
 const index=await read('docs/platform-help.md'), setup=await read('SETUP.md');
 for(const [id,file] of [['smart-setup','Lumatess-Smart-Setup-and-BSSID.md'],['ap-setup','Lumatess-AP-Setup.md']]){
  const md=(await read('docs/'+file)).replaceAll('\r\n','\n');
  assert.doesNotMatch(md,retired,file);
  assert.ok(!index.includes(`](${file})`) && setup.includes(`](docs/${file})`),file);
  for(const key of ['windows','macos','android']){
   const html=guides[key];
   assert.ok(html.includes(`href="#${id}"`),key+': '+id);
   const topic=html.split(`<h3 id="${id}">`)[1].split('</section>')[0];
   assert.ok(topic.startsWith(md.split('\n')[0].slice(2)+'</h3>'),key);
   for(const [,heading] of md.matchAll(/^## (.+)$/gm)){
    if(id==='ap-setup' && key!=='android' && heading.startsWith('3. ')){assert.ok(!topic.includes('<h4>3. Connect your Tittle</h4>'));continue;}
    const title=id==='smart-setup' && heading==='1. Your home Wi-Fi' && key==='android'?'1. Your Wi-Fi':id==='ap-setup' && heading.startsWith('5. ')?
      (key==='windows'?'4. Return to your home network':key==='macos'?'4. Return to your home Wi-Fi':'5. Return to your home Wi-Fi'):id==='ap-setup' && key!=='android'?heading.replace(/^4\./,'3.').replace(/^6\./,'5.'):heading.replace(' (Android only)','');
    assert.ok(topic.includes(`<h4>${title}</h4>`),title);
   }
   assert.equal((topic.match(/<blockquote>/g)||[]).length,1,key);
   assert.doesNotMatch(topic,/setup-results|Setup results/i,key);
   assert.equal(topic.split('Settings → Set up a new Tittle →').length-1,1,key);
      assert.ok(!topic.includes('Settings → Set up a Tittle →'),key);
   assert.doesNotMatch(topic,/```|href="(?!#)|<script|\[\d+\]/,key);
   assert.ok(plain(topic).split(/\s+/).length<=250,`${key}: ${id} exceeds 250 words`);
   const commands=[...topic.matchAll(/<code>([^<]+)<\/code>/g)].map(m=>m[1]);
   const own={windows:['netsh wlan show interfaces'],macos:['sudo wdutil info'],android:[]};
   assert.deepEqual(commands,id==='smart-setup'?own[key]:[],`${key}: ${id} commands`);
   if(key!=='windows')assert.doesNotMatch(topic,/netsh|Command Prompt|Windows only|AP BSSID :/i);
   if(key!=='macos')assert.doesNotMatch(topic,/wdutil|sudo |Terminal|Mac login|2g6\/20/i);
   if(id==='smart-setup'){
    assert.match(topic,/router/i);
    if(key==='macos')inOrder(topic,['sudo wdutil info','Mac login password','not your Wi-Fi password'],key);
   }
  }
 }
 for(const [key,guide] of Object.entries(guides))assert.equal(guide.includes('Tittle connected and ready'), key!=='web',key);
 assert.doesNotMatch(guides.web,/setup-guide|wdutil|netsh|Tittle-AP|BSSID|#smart-setup|#ap-setup/);
});