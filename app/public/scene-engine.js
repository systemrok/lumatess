// Portable scene data: no files, device APIs, DOM, or runtime dependencies.
import {expression,coordinate} from './voxel-expression.js';
const MAX = { source: 65536, title: 120, loop: 1024, tick: 60000, ops: 512, points: 256, hold: 1024, offset: 1023 };

/** Returns {title, loop, tick, ops}. Each op has type and rgb: [r,g,b], plus:
 * point: x,y,z; fall: x,z,hold,offset; path: hold,offset,points: [[x,y,z],...].
 * ops is ordered: drawing a voxel replaces all three channels.
 */
export function parseScene(source) {
  if (typeof source !== 'string') throw new TypeError('Scene source must be text');
  if (source.length > MAX.source) throw new RangeError(`Scene exceeds ${MAX.source} characters`);
  const scene = { ops: [] };
  const lines = source.split(/\r\n|\n|\r/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [type, ...args] = line.split(/[ \t]+/);
    const fail = reason => { throw new SyntaxError(`Line ${index + 1}: ${reason}`); };
    const arity = n => { if (args.length !== n) fail(`${type} needs ${n} arguments`); };
    const integer = (text, lo, hi, field) => {
      const n = Number(text);
      if (!/^[0-9]+$/.test(text) || n < lo || n > hi) fail(`${field} must be a decimal integer ${lo}..${hi}`);
      return n;
    };
    const coord = text => integer(text, 0, 7, 'coordinate');
    const colorAt = i => args.slice(i, i + 3).map(text => integer(text, 0, 255, 'RGB channel'));
    const timingAt = i => ({ hold: integer(args[i], 1, MAX.hold, 'hold'), offset: integer(args[i + 1], 0, MAX.offset, 'offset') });

    if (type === 'title' || type === 'loop' || type === 'tick') {
      if (Object.hasOwn(scene, type)) fail(`duplicate ${type}`);
      if (type === 'title') {
        const title = line.slice(type.length).trim();
        if (!title || title.length > MAX.title || /[\x00-\x1f\x7f]/.test(title)) fail(`title needs 1..${MAX.title} printable characters`);
        scene.title = title;
      } else {
        arity(1);
        scene[type] = integer(args[0], 1, MAX[type], type);
      }
      continue;
    }
    if (scene.ops.length >= MAX.ops) fail(`maximum ${MAX.ops} drawing commands`);
    if(scene.ops.length && ((type==='plot') !== (scene.ops[0].type==='plot'))) fail('cannot mix a program and a legacy scene');
    switch (type) {
      case 'plot': {
        if(scene.ops.length>=8)fail('maximum 8 plot statements');
        const m=/^plot\s+#([0-9a-fA-F]{6})\s+x\s*=\s*(.+?)\s+y\s*=\s*(.+?)\s+z\s*=\s*(.+)$/.exec(line);
        if(!m)fail('plot needs #RRGGBB x=expression y=expression z=expression');
        scene.ops.push({type,rgb:m[1].match(/../g).map(n=>parseInt(n,16)),code:m.slice(2).map(e=>expression(e,fail))});break;
      }
      case 'point':
        arity(6);
        scene.ops.push({ type, x: coord(args[0]), y: coord(args[1]), z: coord(args[2]), rgb: colorAt(3) });
        break;
      case 'fall':
        arity(7);
        scene.ops.push({ type, x: coord(args[0]), z: coord(args[1]), ...timingAt(2), rgb: colorAt(4) });
        break;
      case 'path': {
        arity(6);
        const vertices = args[5].split(';');
        if (vertices.length > MAX.points) fail(`maximum ${MAX.points} waypoints per path`);
        const points = vertices.map(vertex => {
          const xyz = vertex.split(',');
          if (xyz.length !== 3) fail('each waypoint needs x,y,z');
          return xyz.map(coord);
        });
        scene.ops.push({ type, ...timingAt(0), rgb: colorAt(2), points });
        break;
      }
      default: fail(`unknown command: ${type}`);
    }
  }
  for (const field of ['title', 'loop', 'tick']) {
    if (!Object.hasOwn(scene, field)) throw new SyntaxError(`Missing ${field} directive`);
  }
  if (!scene.ops.length) throw new SyntaxError('Scene needs at least one drawing command');
  return scene;
}

/** Render one logical phase of a parsed scene; tick controls preview playback only. */
export function renderPage(scene, phase) {
  if (!Number.isSafeInteger(phase)) throw new RangeError('Phase must be a safe integer');
  const page = new Uint8Array(1536);
  phase = ((phase % scene.loop) + scene.loop) % scene.loop;
  for (const op of scene.ops) {
    if(op.type==='plot'){
      for(let i=0;i<8;i++){const [x,y,z]=op.code.map(c=>coordinate(c,phase,i));page.set(op.rgb,3*(x+8*(7-y)+64*z));}
      continue;
    }
    let { x, y, z } = op;
    if (op.type !== 'point') {
      const step = Math.floor((phase + op.offset) / op.hold);
      if (op.type === 'fall') {
        y = 7 - (step % 9);
        if (y < 0) continue;
      } else {
        [x, y, z] = op.points[step % op.points.length];
      }
    }
    page.set(op.rgb, 3 * (x + 8 * (7 - y) + 64 * z));
  }
  return page;
}

export const SCENE_GUIDE = `Write plain scene source for an 8 by 8 by 8 RGB Tittle. Return only the source: no Markdown fences, JavaScript, expressions, or prose. A blank line or a line starting with # is ignored. Put comments on their own lines. Commands are lowercase; numbers are unsigned decimal integers.

Include each of these once:
title TEXT     A human-readable name (1..${MAX.title} characters).
loop STEPS     Number of phases (1..${MAX.loop}); after the last phase, start again at phase 0.
tick MS        Milliseconds per phase in the preview (1..${MAX.tick}); illustrative, not device timing.

Add 1..${MAX.ops} drawing commands, one per line, in paint order. Each phase starts black. The last command to paint a voxel wins. Coordinates X,Y,Z are 0..7; Y=7 is the top and Y=0 is the floor. RGB channels are 0..255.
point X Y Z R G B                         A fixed light in every phase.
fall X Z HOLD OFFSET R G B                Descend one voxel at a time: Y=7,6,5,4,3,2,1,0, then absent. Repeat.
path HOLD OFFSET R G B x,y,z;x,y,z;...    One moving light, cycling through 1..${MAX.points} listed waypoints. Do not insert spaces inside the list. No interpolation or trail.

HOLD (1..${MAX.hold}) is phases per state. OFFSET (0..${MAX.offset}) is a head start measured in phases, not states. The state index is floor((phase + OFFSET) / HOLD), modulo the number of states. For a seamless loop choose STEPS divisible by each motion's HOLD times its state count. Keep source under or equal to ${MAX.source} UTF-16 code units.

Example:
title Lights in the snow
loop 18
tick 120
point 3 0 3 224 97 10
fall 0 3 2 0 148 181 198
path 3 1 74 110 140 1,4,1;2,5,1;3,4,1`;

export const STARTER_SOURCE = `# Snow Globe at Midnight — 9004 v2
# Eight snowflakes pass a cranberry cottage. All coordinates fit the 8×8×8 Tittle.
title Snow Globe at Midnight

# The fast lanes repeat every 18 phases and the slow lanes every 27.
# They meet again at phase 54. The preview tick below is illustrative:
# changing it changes playback speed, not the 54 captured RGB pictures.
loop 54
tick 120

# Snow first, so the cottage would stay in front at a shared voxel.
# fall X Z HOLD OFFSET R G B: fix a column on the ground (X,Z).
# Each flake visits height 7 down to 0, then spends one state out of sight.
# HOLD is 2 or 3 phases per height; OFFSET staggers the arrivals at the top.
# Rotate through frost, slate blue and deep blue, rather than lighting every lane white.
fall 0 3 2 0  148 181 198
fall 2 0 3 7   74 110 140
fall 4 6 2 9   46  85 118
fall 7 4 3 16 148 181 198
fall 1 7 2 14  74 110 140
fall 5 1 3 23  46  85 118
fall 6 7 2 5  148 181 198
fall 3 0 3 2   74 110 140

# Cottage roof. Each pair marks the same roof height at two depths:
# shaded rear gable at Z=5, bright front gable at Z=2. Meet at Y=4.
# point X Y Z R G B: a fixed voxel, repainted after the snow each phase.
point 1 2 5  68 4 11
point 1 2 2 148 5 22
point 2 3 5  68 4 11
point 2 3 2 148 5 22
point 3 4 5  68 4 11
point 3 4 2 148 5 22
point 4 3 5  68 4 11
point 4 3 2 148 5 22
point 5 2 5  68 4 11
point 5 2 2 148 5 22

# Two darker ridge lights join the peaks through the depth of the Tittle.
point 3 4 3 88 4 15
point 3 4 4 88 4 15

# Siding: two short uprights from the floor to the front eaves.
point 1 0 2 86 7 15
point 5 0 2 86 7 15
point 1 1 2 86 7 15
point 5 1 2 86 7 15

# A single amber window between the uprights stays lit all night.
point 3 1 2 224 97 10
`;
