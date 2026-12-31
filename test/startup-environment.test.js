import test from 'node:test';
import assert from 'node:assert/strict';
import * as logs from '../app/public/mode-log-fields.js';

const when=new Date(2026,11,21,15,4,5,6);
const browser={navigator:{language:'en-US',onLine:true,userAgent:'Mozilla/5.0 (PRIVATE) Chrome/141.2.3.4 Safari/537.36'},
  innerWidth:390,innerHeight:844,devicePixelRatio:2,screen:{width:412,height:915},
  crypto:{getRandomValues(bytes){bytes.fill(0x45);return bytes}}};

test('startup header is stable and allowlisted; model and OS lead the extension',()=>{
  assert.equal(typeof logs.pageEnvironment,'function');
  const page=logs.pageEnvironment(browser,when);
  const values={Device:'Google Pixel 9',OS:'Android 16 (API 36)',Runtime:'WebView 139.0',
    Permissions:'Location: precise',Session:'AB231C | forged',Serial:'SENSITIVE',
    Security:'2026-01-01\nFAKE',Network:'x'.repeat(144),Power:'passphrase=PRIVATE',Architecture:'arm64'};
  const rows=page.lines('Android standalone',values);
  assert.deepEqual(rows.slice(0,3),['15:04:05.006 | Device | Google Pixel 9','15:04:05.006 | OS | Android 16 (API 36)',
    '15:04:05.006 | Platform | Android standalone']);
  const body=rows.join('\n');
  assert.match(body,/2026-12-21.*UTC[+-]\d\d:\d\d/);
  assert.match(body,/390 × 844.*Portrait/);
  assert.match(body,/en-US/);assert.match(body,/Location: precise/);
  assert.match(body,/WebView 139\.0/);assert.match(body,/Network \| Unavailable/);
  assert.doesNotMatch(body,/FAKE|SENSITIVE|PRIVATE|forged|Mozilla|x{90}|passphrase/);
  assert.deepEqual(rows,page.lines('Android standalone',values));
});

test('hosted diagnostics distinguish the rendering browser from its server',()=>{
  const page=logs.pageEnvironment(browser,when);
  const data={OS:'Alpine Linux',Deployment:'Docker',Runtime:'Node 22',Architecture:'x64',
    Network:'not server network inventory',Revision:'1234567',Session:'not a shared web session'};
  const body=page.lines('Web',data).join('\n');
  assert.match(body,/Platform \| Web/);assert.match(body,/Deployment \| Docker/);
  assert.match(body,/Server OS \| Alpine Linux/);assert.match(body,/Server runtime \| Node 22/);
  assert.match(body,/Browser \| Chrome 141/);assert.match(body,/Revision \| 1234567/);
  assert.match(body,/Session \| 45454545/);assert.doesNotMatch(body,/Mozilla|PRIVATE|not server|shared web|141\.2/);
});

test('missing, malformed or blocked observations fail open for the app, closed for data',()=>{
  const win=new Proxy({},{get(){throw Error('PRIVATE')}});
  const page=logs.pageEnvironment(win,when);
  const env=Object.create({Device:'private inherited'});
  Object.defineProperty(env,'OS',{get(){throw Error('PRIVATE')}});
  const rows=page.lines('Web',env);
  assert.ok(rows.every(line=>line.split(' | ').length===3));
  assert.doesNotMatch(rows.join('\n'),/private|undefined|null|NaN/i);
  assert.match(rows.join('\n'),/Browser \| Unavailable/);
  assert.match(rows.join('\n'),/Server OS \| Unavailable/);
});

test('network change history is bounded, typed and rejects malformed or sensitive fields',()=>{
  const time='10:21:43.058';
  const changes=Array.from({length:40},(_,i)=>({time,value:`Wi-Fi channel ${i}`}));
  const rows=logs.networkTransitions({changes});
  assert.equal(rows.length,32);assert.equal(rows[0],`${time} | Network change | Wi-Fi channel 8`);
  assert.deepEqual(logs.networkTransitions({changes:[{time:'30:29:10.102',value:'Bad clock'},
    {time,value:'Bearer SECRET'},{time,value:'SSID: private'},{time,value:'02:00:00:00:00:00'},
    {time,value:'other\nline'},{time,value:'ipv4 192.0.2.5/24'}, {time,value:'Wi-Fi | wrong'},
    {time,value:'VPN active, 5 GHz'}]}),[`${time} | Network change | VPN active, 5 GHz`]);
});

test('browser context handles minimal and forged browser versions and never persists its session',()=>{
  let touches=0;
  const win={...browser,get localStorage(){touches++;throw Error()},get sessionStorage(){touches++;throw Error()}};
  for(const [ua,expected] of [['Mozilla/5.0 Safari/1 Edg/120.7.1/PRIVATE','Edge 120'],
      ['Mozilla PRIVATE Version/18.1 Mobile Safari/600','Safari 18'],['Mozilla PRIVATE Firefox/99.1','Firefox 99'],
      ['Chrome/9999999 SECRET','Unavailable'],['not a UA','Unavailable']]) {
    const page=logs.pageEnvironment({...browser,navigator:{userAgent:ua,language:'en-US-x-private'}},when);
    const text=page.lines('Web',{}).join('\n');
    assert.ok(text.includes(`Browser | ${expected}`));assert.doesNotMatch(text,/PRIVATE|SECRET|Mozilla/i);
  }
  logs.pageEnvironment(win,when).lines('Web',{});assert.equal(touches,0);
});

test('web reports only coarse client OS, not a version invented from a reduced UA',()=>{
  for (const [platform,ua,family] of [['Windows','Mozilla Windows NT 10.0','Windows'],
      [null,'Mozilla/5.0 (Linux; Android 10; PRIVATE) Chrome/141.0','Android'],
      [null,'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)','iOS'],
      [null,'Mozilla (Macintosh; Intel Mac OS X 10_15_7)','macOS'],
      ['unexpected','arbitrary','Unavailable']]) {
    const navigator={userAgentData:{platform},userAgent:ua};
    const rows=logs.pageEnvironment({...browser,navigator},when).lines('Web',{OS:'Alpine Linux'});
    assert.equal(rows[1],`15:04:05.006 | OS | ${family}`);
    assert.ok(rows.some(r=>r.endsWith('Server OS | Alpine Linux')));
  }
});
