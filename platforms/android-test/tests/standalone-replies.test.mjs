'use strict';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {installLocalLogs} from '../../../app/public/local-logs.js';

const adapter=readFileSync(new URL('../studio/android.js',import.meta.url),'utf8');
const ip='10.77.0.91';
function fixture(version='v1.0.0') {
  const location=new URL('https://offline.lumatess.invalid/studio.html');
  const calls=[], stored=new Map([['android.prefsImported.v1','1']]);
  const listeners=new Map();
  const window={location,addEventListener(k,f){listeners.set(k,f);},fetch(){assert.fail('unexpected network');},
    AndroidStudio:{request(id,op,raw){calls.push([op,JSON.parse(raw)]);window.androidReply(id,...window.reply);}}};
  const open={},copy={after(){assert.fail('unexpected control')},focus(){}},close={};
  const field={focus(){},select(){this.selected=this.value;}};
  const dialog={addEventListener(){},showModal(){this.open=true;}};
  const panel={querySelectorAll:()=>[open,copy,close],querySelector:s=>s==='dialog'?dialog:field};
  const document={defaultView:window,baseURI:location.href,documentElement:{dataset:{helpEdition:'android'}},
    createElement:s=>s==='div'?panel:{setAttribute(){},addEventListener(k,f){this[k]=f;}},getElementById:()=>({append(){}}),
    querySelector:()=>({textContent:version}),execCommand:cmd=>{assert.equal(cmd,'copy');return true;}};
  field.ownerDocument=document;
  vm.runInNewContext(adapter,{window,document,location,URL,Response,Headers,setTimeout,clearTimeout,
    localStorage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)}});
  const nativeFetch=window.fetch;
  window.fetch=(input,init)=>{
    const headers=new Headers(init?.headers);
    assert.equal(headers.has('X-Lumatess-Transport'),false);
    assert.equal(headers.has('X-Lumatess-Receive-Bytes'),false);
    return nativeFetch(input,init);
  };
  const logs=installLocalLogs(document);
  async function send(op,body,result,records,omittedBytes=0) {
    window.reply=[result,{receivedReplies:{records,omittedBytes},secret:'PRIVATE'}];
    const res=await window.fetch('api/'+op,{method:'POST',body:JSON.stringify(body)});
    assert.equal(res.ok,result.ok!==false);
    assert.equal(Object.hasOwn(res,'receivedReplies'),false);
    return [res,await res.json()];
  }
  function snapshot(){
    open.onclick();copy.onclick();assert.equal(copy.textContent,'Copied');assert.equal(field.selected,field.value);
    assert.deepEqual([...stored],[['android.prefsImported.v1','1']]);
    assert.doesNotMatch(field.value,/PRIVATE|proof|de ad be ef/);
    return field.value;
  }
  const nativeLamp=detail=>listeners.get('lumatess-verified-lamp')?.({detail});
  return {calls,send,snapshot,logs,nativeLamp};
}
const tcp=hex=>({protocol:'TCP',hex});
const selected={ok:true,controlSelection:'proof',device:{ipAddress:ip}};
const status='60020a000100410000000000000000000000000000000000000d0a';
test('ordinary status and Lamp use a local log without a second request',async()=>{
  const {send,calls,snapshot}=fixture();
  const lamp={ip,red:222,green:173,blue:190,intensity:239};
  const ack={ok:true,lightOutcome:'acknowledged',responseHex:'00 00 10 00 0d 0a'};
  assert.deepEqual((await send('probe',{ip},selected,[tcp(status)]))[1],selected);
  assert.deepEqual((await send('light',lamp,ack,[tcp(status),tcp('000010000d0a')]))[1],ack);
  const log=snapshot();
  assert.doesNotMatch(log,/Reply:|RECEIVE/);
  assert.deepEqual(calls,[['probe',{ip}],['light',{...lamp,selection:'proof'}]]);
});

test('unsolicited native metadata is not copied',async()=>{
  const {nativeLamp,snapshot,calls}=fixture();
  nativeLamp({receivedReplies:{records:[tcp(status),tcp('000010000d0a')],omittedBytes:0},secret:'PRIVATE'});
  const text=snapshot();
  assert.doesNotMatch(text,/Reply:|RECEIVE/);assert.deepEqual(calls,[]);
});

test('current mode probe keeps raw metadata out of controls and logs',async()=>{
  const {send,logs,snapshot}=fixture(),capture=logs.beginProbe();
  const mode='700540000000000008cb05203fffffffffff0d0a';
  const [res,body]=await send('probe',{ip,includeCurrentMode:true},{...selected,probeReplyHex:mode},[tcp(status),tcp(mode)]);
  assert.equal(capture,undefined);
  assert.doesNotMatch(snapshot(),/Reply:|RECEIVE/);
  assert.deepEqual(body,selected);
});

test('unexpected bridge metadata and control bytes are discarded',async()=>{
  const {send,snapshot}=fixture();
  const receivedReplies={records:[tcp('deadbeef')],omittedBytes:0};
  const [,body]=await send('probe',{ip},{...selected,receivedReplies},[tcp('ab12')]);
  assert.deepEqual(body,selected);
  assert.doesNotMatch(snapshot(),/Reply:|RECEIVE/);
});

test('discovery, upload failure, truncation and malformed captures preserve control outcomes',async()=>{
  const {send,calls,snapshot}=fixture();
  await send('scan',{localIp:ip},{devices:[]},[{protocol:'UDP',hex:'70044100'}]);
  const failed={ok:false,modeOutcome:'unknown',code:'music_final_ack_missing'};
  const [response,data]=await send('studio/modes/start',{ip,preset:'glow',selection:'proof'},failed,
    [tcp('00004101010d0a'),tcp('000024000d0a'),tcp('000124010d0a')],11);
  assert.equal(response.status,504);assert.deepEqual(data,failed);
  await send('probe',{ip},selected,[tcp('deadbeef'),tcp('not hex')]);
  const log=snapshot();
  assert.doesNotMatch(log,/Reply:|RECEIVE|Capture truncated/);
  assert.deepEqual(calls.map(([op])=>op),['scan','studio/modes/start','probe']);
});

for(const version of ['v1.0.0-beta.5','v1.0.0','v1.0.0-rc.0'])test(`no raw rows on ${version}`,async()=>{
  const {send,snapshot,logs,nativeLamp}=fixture(version);
  nativeLamp({receivedReplies:{records:[tcp(status)],omittedBytes:0}});
  assert.equal(logs.beginProbe(),undefined);
  const [,body]=await send('probe',{ip},selected,[tcp(status)]);
  assert.deepEqual(body,selected);
  const log=snapshot();assert.match(log,/Adapter result \| Probe/);assert.doesNotMatch(log,/Reply:|RECEIVE/);
});