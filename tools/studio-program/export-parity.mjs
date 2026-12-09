// Use the real Studio compiler and JS preview, not the independent opcode fixture.
// Writes two new files and refuses to replace an existing result.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildScene } from '../../app/src/studio-build.js';
import { parseScene, renderPage } from '../../app/public/scene-engine.js';
const [sourcePath,out]=process.argv.slice(2);
if (!sourcePath||!out) throw Error('usage: node export-parity.mjs source.scene existing-output-directory');
const source=readFileSync(sourcePath,'utf8'),scene=parseScene(source);
if(!scene.ops.length||!scene.ops.every(op=>op.type==='plot')) throw Error('expected procedural plot records');
const bin=buildScene(source),rgb=Buffer.concat(Array.from({length:scene.loop},(_,t)=>renderPage(scene,t)));
writeFileSync(join(out,'program.bin'),bin,{flag:'wx'});
writeFileSync(join(out,'program.rgb'),rgb,{flag:'wx'});
console.log(`Wrote program.bin and program.rgb (${scene.loop} phases)`);
