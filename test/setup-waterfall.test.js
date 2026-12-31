import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {serveStatic} from '../app/src/rc-static.js';
const expected={
  "white": "c5dfd792e8549ceccd3257f082422c31a0980efe05be2e49692b69005716368f",
  "yellow": "1e19b8ec1851aa2744db40849b08a302b8943ec0aa0693bc74e8bfd9ddce91b0",
  "orange": "bcd1247cafd8ab7d1d6ca0e2101257f11847543bb9db60836181d3917df232d0",
  "purple": "3d1c63e25aa56d708fc87381079ea8efdc89798120623a6a146a1cfecce34be9",
  "blue": "e38ad3acc371f468db2cf0008e7eecdd72044a0fbe4e71a59f5f63f3864547d1"
};
async function get(path,platform){
  let code,headers,data;
  await serveStatic({method:'GET'},{setHeader(){},writeHead(s,h){code=s;headers=h},end(b){data=b}},path,platform);
  return {code,headers,data};
}
test('projected waterfall images are pinned across native builds and never expose a directory',async()=>{
  for(const [color,hash] of Object.entries(expected)){
    const path=`/setup/${color}.webp`;
    const file=await readFile(new URL('../platforms/android-test/assets'+path,import.meta.url));
    assert.equal(createHash('sha256').update(file).digest('hex'),hash);
    for(const platform of ['win32','darwin']){
      const res=await get(path,platform);assert.equal(res.code,200);
      assert.equal(res.headers['Content-Type'],'image/webp');assert.deepEqual(res.data,file);
    }
  }
  for(const path of ['/setup/not-a-color.webp','/setup/../studio.html','/setup/blue.webp.bak','/setup/'])assert.equal((await get(path,'win32')).code,404);
});
test('one complete pair of waterfall cycles per color, no wizard state or timer side effects',async()=>{
  const r=await get('/setup-waterfall.js','win32');assert.equal(r.code,200);
  assert.equal((await get('/studio-completion.js','darwin')).code,200);
  const {waterfallFrame}=await import('../app/public/setup-waterfall.js');
  for(const [ms,i,t] of [[0,0,0],[1099,0,99],[1100,0,0],[2199,0,99],[2200,1,0],[4399,1,99],[4400,2,0],[6599,2,99],[6600,0,0]])
    assert.deepEqual(waterfallFrame(ms,3),{index:i,frame:t});
  assert.deepEqual(waterfallFrame(4400,1),{index:0,frame:0});
});

test('AP explains the connection colors while sending, never unlocks Continue from illustration timing',async()=>{
  const read=n=>readFile(new URL('../'+n,import.meta.url),'utf8');
  const android=await read('platforms/android-test/src/local/lumatess/preview/ApSetupActivity.java');
  const desktop=await read('app/public/setup-wizard.js');
  const earlyAndroid=android.slice(android.indexOf('final ApProvision run='),android.indexOf('String outcome=run.send'));
  const earlyDesktop=desktop.slice(desktop.indexOf("case 'sending':case 'smart-checking':"),desktop.indexOf("case 'timed-out':"));
  for(const text of [earlyAndroid,earlyDesktop]){
    assert.match(text,/connectionGuide\(/);assert.doesNotMatch(text,/Continue|returnHome/);
  }
  for(const text of [android,desktop])for(const part of ['Blue: connecting to Wi-Fi','Orange: IP address assigned','Purple: finishing setup','Illustration only'])assert.ok(text.includes(part),part);
  assert.ok((await read('platforms/desktop/build_windows.py')).includes('app/src/setup-handoff.js'));
});
