import test from 'node:test';
import assert from 'node:assert/strict';
import {parseScene,renderPage} from '../app/public/scene-engine.js';
import {buildScene} from '../app/src/studio-build.js';
const head='title Moving bars\nloop 64\ntick 80\n';
const plot='plot #11aaff x=(t*(i+1))/8 y=i z=7-i';
test('program evaluates coordinates at the current time, preserving editable expressions',()=>{
 const s=parseScene(head+plot);for(const t of [0,1,8,63,64]){const p=renderPage(s,t);for(let i=0;i<8;i++){const x=(Math.floor((t%64)*(i+1)/8))%8,at=3*(x+8*(7-i)+64*(7-i));assert.deepEqual(Array.from(p.slice(at,at+3)),[17,170,255]);}}
});
test('program byte size does not grow with animation duration',()=>{const a=buildScene(head+plot),b=buildScene(head.replace('loop 64','loop 512')+plot);assert.equal(a.length,b.length);assert.ok(a.length<=4096);assert.notDeepEqual(a,b);});
test('program rejects foreign tokens, mixed scene ops and excessive per-phase work',()=>{for(const bad of [plot.replace('7-i','eval(7)'),plot+'\npoint 0 0 0 1 2 3',Array(9).fill(plot).join('\n'),plot.replace('7-i','1+'.repeat(65)+'i')])assert.throws(()=>parseScene(head+bad));});
