import test from 'node:test';
import assert from 'node:assert/strict';
import * as adapter from '../app/src/setup-mac.js';

const radio='02:00:00:aa:bb:44', name64=Buffer.from('  Café  ').toString('base64');
// These are snapshot results. Power, station mode and double sampling belong to native tests.
const station=(fields={})=>({interface:'en7',ssid64:name64,bssid:radio,...fields});
function bindingFor(records,calls=[]) {
  return {snapshot(...args){calls.push(args);return JSON.stringify(records);}};
}
test('Wi-Fi snapshots expose only validated fields, and names-only reads do not request hints',async()=>{
  const calls=[], binding=bindingFor([station({bssid:radio.toUpperCase(),privateDetail:'not public'})],calls);
  assert.deepEqual(await adapter.readMacWifi({binding}),[{interface:'en7',ssid64:'',bssid:''}]);
  assert.deepEqual(await adapter.readMacWifi({binding,hints:true}),[{interface:'en7',ssid64:name64,bssid:radio,band:'unknown'}]);
  assert.deepEqual(calls,[[false,false],[true,false]]);
});

const localIp='192.168.9.11', ip='192.168.9.33', peerMac='02:0a:00:b0:c1:12';
const row=(name,address,netmask='255.255.255.0')=>({interface:name,address,netmask});
const wifi=row('en7',localIp), ethernet=row('en0','192.168.9.12'), vpn=row('utun3','10.0.2.4');
test('sender and hints intersect native names with unique local IPv4 rows, never guessing en0',async()=>{
  const calls=[], binding={...bindingFor([station()],calls),requestAuthorization(){calls.push('unexpected permission request');}},
    list=()=>[ethernet,wifi,vpn];
  assert.deepEqual(await adapter.listMacWifiRows({list,binding}),[wifi]);
  assert.deepEqual(await adapter.readMacHints({list,binding}),[{interface:'en7',localIp,ssid64:name64,bssid:radio,band:'unknown'}]);
  assert.deepEqual(calls,[[false,false],[true,true]]);
  for(const query of [adapter.listMacWifiRows,adapter.readMacHints]) {
    assert.deepEqual(await query({list:()=>[...list(),row('en0',localIp)],binding}),[]);
    assert.deepEqual(await query({list,binding:bindingFor([station(),station()])}),[]);
    for(const snapshot of [()=>'{',()=>'{}',()=>{throw Error('private fixture detail');}])
      assert.deepEqual(await query({list,binding:{snapshot}}),[]);
  }
});

const hint=async fields=>(await adapter.readMacHints({list:()=>[wifi],binding:bindingFor([station(fields)])}))[0];
test('CoreWLAN hints preserve only explicit known bands from a stable sample',async()=>{
  for(const band of ['2.4','5','6'])assert.equal((await hint({band})).band,band);
  for(const fields of [{band:5},{band:'7'},{band:'unknown'},{otherBand:true},{otherBand:false},
    {changed:true,band:'2.4'},{band:'2.4',otherBand:true}])assert.equal((await hint(fields)).band,'unknown');
});

test('invalid, missing or redacted hints do not suppress the other editable field',async()=>{
  for(const ssid64 of [null,'not/base64!',...[Buffer.from([255]),Buffer.alloc(33,65),Buffer.from('n\0x'),Buffer.from('<private>')].map(b=>b.toString('base64'))]) {
    const r=await hint({ssid64});assert.equal(r.ssid64,'');assert.equal(r.bssid,radio);
  }
  for(const bssid of [null,'ff:ff:ff:ff:ff:ff','00:00:00:00:00:00','<redacted>','02:00:00:00:00:00']) {
    const r=await hint({bssid});assert.equal(r.bssid,'');assert.equal(r.ssid64,name64);
  }
});

test('a changed association reported by native leaves both hints blank',async()=>{
  assert.deepEqual(await hint({ssid64:'',bssid:'',changed:true}),
    {interface:'en7',localIp,band:'unknown',ssid64:'',bssid:'',bssidReason:'association-changed'});
});

test('only an observed reason explains a blank radio BSSID; a blank alone is not denial',async()=>{
  for(const [fields,reason] of [
    ...['location-undecided','location-restricted','location-denied','authorized-no-bssid','location-off'].map(access=>[{access},access]),
    [{},'no-bssid'],[{bssidReadFailed:true},'read-error'],[{bssid:'<redacted>'},'redacted'],
    [{bssid:'02:00:00:00:00:00'},'redacted'],[{bssid:'fixture-malformed'},'invalid-bssid']
  ]) {
    assert.deepEqual(await hint({bssid:'',...fields}),{interface:'en7',localIp,band:'unknown',ssid64:name64,bssid:'',bssidReason:reason});
  }
});

test('preserve legitimate bracketed SSIDs, suppress privacy placeholders',async()=>{
  for(const [input,available] of [['<Workshop>',true],['<redacted>',false],['[REDACTED]',false],['<unknown ssid>',false]]) {
    const ssid64=Buffer.from(input).toString('base64');assert.equal((await hint({ssid64})).ssid64,available?ssid64:'');
  }
});

const context={ip,localIp,interface:'en7'};
const routeText=`   route to: ${ip}
destination: ${ip}
  interface: en7
      flags: <UP,HOST,DONE,LLINFO,WASCLONED,IFSCOPE,IFREF>
 recvpipe  sendpipe  ssthresh  rtt,msec    rttvar  hopcount      mtu     expire
       0         0         0         0         0         0      1500      1104`;
const arpText=`? (${ip}) at 2:a:0:b0:c1:12 on en7 ifscope [ethernet]`;
function neighborFixture({route=routeText,arp=arpText,list=()=>[wifi,ethernet,vpn],wireless=[station()],onArp}={}) {
  const calls=[];
  const run=async(file,argv,options)=>{
    calls.push([file,argv,options]);
    if(file==='/sbin/route') return {stdout:route};
    if(file==='/usr/sbin/arp'){onArp?.();return {stdout:arp};}
    throw Error('Unexpected utility');
  };const snapshots=[];return {list,run,calls,binding:bindingFor(wireless,snapshots),snapshots};
}
test('one direct dynamic neighbor on the selected Wi-Fi/local IPv4: read numeric route and scoped ARP only',async()=>{
  const f=neighborFixture();assert.equal(await adapter.readMacNeighbor(context,f),peerMac);
  assert.deepEqual(f.calls.map(([file,args])=>[file,args]),[
    ['/sbin/route',['-n','get',ip]],['/usr/sbin/arp',['-n','-i','en7',ip]]]);
  assert.ok(f.snapshots.length>0);assert.ok(f.snapshots.every(args=>args.length===2 && args.every(v=>v===false)));
  assert.ok(f.calls.every(([, ,o])=>o.timeout>0&&o.timeout<=2000&&o.maxBuffer<=16384));
});
test('no MAC from wrong interface/destination, routed, incomplete, ambiguous or static records',async()=>{
  for(const route of [routeText.replace('en7','en0'),routeText.replace('destination: '+ip,'destination: default'),
    routeText.replace('LLINFO','GATEWAY'),routeText.replace('DONE','STATIC'),routeText.replace('DONE','REJECT'),
    routeText+'\ninterface: utun0',routeText.replace('LLINFO','BLACKHOLE'),'',routeText.replace('interface:', 'gateway: 192.168.9.1\ninterface:')]) {
    assert.equal(await adapter.readMacNeighbor(context,neighborFixture({route})),null);
  }
  for(const arp of [arpText.replace(ip,localIp),arpText.replace('en7','en0'),arpText.replace('ifscope','permanent ifscope'),
    arpText.replace('2:a:0:b0:c1:12','(incomplete)'),arpText.replace('2:a:0:b0:c1:12','ff:ff:ff:ff:ff:ff'),
    arpText.replace('2:a:0:b0:c1:12','00:00:00:00:00:00'),arpText+'\n'+arpText,arpText.replace('[ethernet]','published [ethernet]')]) {
    assert.equal(await adapter.readMacNeighbor(context,neighborFixture({arp})),null);
  }
});
test('skip reads of unrelated peers; recheck address ownership and abort after command',async()=>{
  for(const input of [{ip:localIp},{ip:ethernet.address},{ip:'192.168.8.1'},{ip:'192.168.9.255'},{ip:'192.168.9.0'},
    {localIp:'invalid'},{interface:'en7 --other'},{interface:'en0'},{ip:'host.local'},{signal:AbortSignal.abort()}]) {
    const f=neighborFixture();assert.equal(await adapter.readMacNeighbor({...context,...input},f),null);
    assert.ok(!f.calls.some(([file])=>file==='/sbin/route'||file==='/usr/sbin/arp'));
  }
  let rows=[wifi];const ac=new AbortController();
  for(const f of [neighborFixture({list:()=>rows,onArp:()=>{rows=[row('en0',localIp)];}}),
    neighborFixture({wireless:[]}),neighborFixture({list:()=>[wifi,row('utun0',localIp)]}),neighborFixture({onArp:()=>ac.abort()})]) {
    assert.equal(await adapter.readMacNeighbor({...context,signal:ac.signal},f),null);
  }
});