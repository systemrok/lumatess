// Control state only. No wizard, device, network, launcher or setup transaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=name=>readFileSync(new URL('../app/public/'+name,import.meta.url),'utf8').replaceAll('\r\n','\n');
const source=read('studio-control.js'),device=read('studio-device.js');
const part=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
function state(){
  assert.ok(source.includes('const selectionEpoch='),'missing owned selection transition');
  return runInNewContext(`
    const desktop=true;
    let target=null,shown=null,targetAbort=null,refusedSelection=null,deviceRevision=0;
    let busy=false,animationPending=false,generation=0,pending=null,lastColor='',resume,lastCommand;
    let lastNonzero,offLevel,offSensitivity,unsavedPower;
    const updateMusicLevels=()=>{},syncStarts=()=>{},weather=null,missing=new Set();
    const getDevice=()=>target;
    ${part('let acknowledged=null','const epochFor=')}
    ${part('const epochFor=', 'const selectionEpoch=')}
    ${source.split('\n').find(l=>l.includes('const selectionEpoch='))}
    ${part('const verified=()', 'async function show()')}
    ${part('function refreshDevice()', 'function cachedSelection(')}
    ({refresh(value){target=value;refreshDevice()},commandEpoch,selectionEpoch,
      command(){commandRevision++},start(){busy=true},animation(){animationPending=true},
      navigate(){generation++},gesture(){intent++}})`);
}
const sample={ip:'192.0.2.2',ipAddress:'192.0.2.2',port:9999,macAddress:'02:00:00:00:01:01',modeSelection:'selected'};
test('only the selected target refresh consumes the predicted intent change',()=>{
  for(const prior of [null,sample]){
    const c=state();c.refresh(prior);c.refresh(null);
    const probe=c.commandEpoch(),after=c.selectionEpoch(probe);
    assert.notEqual(after,probe);assert.equal(c.commandEpoch(),probe);
    c.refresh(sample);assert.equal(c.commandEpoch(),after);
    c.refresh({...sample});assert.equal(c.commandEpoch(),after);
    assert.equal(c.selectionEpoch(after),null);
    c.refresh({...sample,modeSelection:'other'});assert.notEqual(c.commandEpoch(),after);
  }
});
test('new control intent, work or navigation before or during publication cannot be absorbed',()=>{
  for(const change of ['command','navigate','gesture','animation','start']){
    const c=state(),before=c.commandEpoch(),next=c.selectionEpoch(before);
    c[change]();assert.equal(c.selectionEpoch(before),null);
    c.refresh(sample);assert.notEqual(c.commandEpoch(),next);
  }
});
test('desktop verifies the pre-probe token before publication, the predicted token and focus before Lamp',()=>{
  const finish=device.slice(device.indexOf('const probeEpoch ='),device.indexOf('return control.setupLamp'));
  assert.match(finish,/unchanged\(probeEpoch\)[\s\S]*freshSelection\([\s\S]*control\.selectionEpoch\(probeEpoch\)[\s\S]*target = selected;[\s\S]*syncActions\(\)[\s\S]*stillSelected\(\)[\s\S]*sameCommand\(selectedEpoch\)[\s\S]*hasFocus\(\)/);
});
