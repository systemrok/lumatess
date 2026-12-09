// Tittle 2.10 animation content. No compiler, model, subprocess or device at export time.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseScene } from '../public/scene-engine.js';

const OVERLAY_BYTES = 4096;
const PREFIX_HASH = 'd9fe1f94fa5ced0c6222d90922fd8d93d40a519d2fe4d56e1327b312be42aed9';
function prefix210() {
  const prefix = readFileSync(new URL('../resources/studio-build/renderer-2.10.bin', import.meta.url));
  if (createHash('sha256').update(prefix).digest('hex') !== PREFIX_HASH) throw new Error('Invalid 2.10 renderer resource');
  return prefix;
}

function integer(v, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError('Scene value outside the native encoding range');
  return v;
}
const xyz = (x,y,z) => integer(x,0,7) | integer(y,0,7) << 3 | integer(z,0,7) << 6;

/** Build a fresh, bounded native animation for the 2.10 overlay ABI only. */
export function buildScene(source,{allowProgram=true}={}) {
  const scene = parseScene(source);
  if(scene.ops[0].type==='plot'){
    if(!allowProgram)throw new Error('Experimental programs are preview/build only');
    const prefix=readFileSync(new URL('../resources/studio-build/program-2.10.bin',import.meta.url));
    if(createHash('sha256').update(prefix).digest('hex')!=='73fcae02d0bfbf25e9df5eb61e436c8e3d4f3f84a778224c866fca6ca725eb05')throw Error('Invalid procedural renderer');
    const bytes=[0,0,scene.loop&255,scene.loop>>>8];
    for(const {rgb,code} of scene.ops)bytes.push(...rgb,...code.map(c=>c.length),...code.flat());
    bytes[0]=bytes.length&255;bytes[1]=bytes.length>>>8;
    const out=Buffer.alloc((prefix.length+bytes.length+3)&~3);
    if(out.length>OVERLAY_BYTES)throw RangeError('Program exceeds native size');
    prefix.copy(out);out.set(bytes,prefix.length);return out;
  }
  const prefix = prefix210();
  const data = Buffer.alloc(OVERLAY_BYTES - prefix.length);
  let at = 0;
  function room(n) { if (at + n > data.length) throw new RangeError('Scene exceeds the 4096-byte native overlay limit'); }
  function word(v) { room(2); data.writeUInt16LE(integer(v, 0, 65535), at); at += 2; }
  function byte(v) { room(1); data[at++] = integer(v, 0, 255); }
  word(0); word(integer(scene.loop, 1, 65535));
  for (const op of scene.ops) {
    const tag = op.type === 'point' ? 1 : op.type === 'fall' ? 2 : op.type === 'path' ? 3 : 0;
    if (!tag) throw new Error('Unsupported native operation');
    byte(tag);
    if (op.rgb.length !== 3) throw new Error('Expected one RGB triple');
    op.rgb.forEach(byte);
    if (tag === 1) {
      word(xyz(op.x, op.y, op.z));
    } else {
      word(integer(op.hold, 1, 65535)); word(op.offset);
      if (tag === 2) word(xyz(op.x, 0, op.z));
      else {
        word(integer(op.points.length, 1, 65535));
        for (const point of op.points) word(xyz(...point));
      }
    }
  }
  data.writeUInt16LE(at, 0);
  return Buffer.concat([prefix, data.subarray(0, (at + 3) & ~3)]);
}
