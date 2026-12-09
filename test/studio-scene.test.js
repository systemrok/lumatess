import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { parseScene, renderPage } from '../app/public/scene-engine.js';
import * as engine from '../app/public/scene-engine.js';

const header = 'title Cold window\nloop 18\ntick 120\n';

test('point scenes parse as data and paint independent RGB pages in source order', () => {
  const scene = parseScene('# winter\r\n\r\n' + header +
    'point 0 7 0 240 3 2\npoint 7 0 7 5 6 7\n  point 0 7 0 1 2 3\n');
  assert.deepEqual(scene, { title: 'Cold window', loop: 18, tick: 120, ops: [
    { type: 'point', x: 0, y: 7, z: 0, rgb: [240,3,2] },
    { type: 'point', x: 7, y: 0, z: 7, rgb: [5,6,7] },
    { type: 'point', x: 0, y: 7, z: 0, rgb: [1,2,3] },
  ] });
  const expected = new Uint8Array(1536);
  expected.set([1,2,3], 0);
  expected.set([5,6,7], 1533);
  const page = renderPage(scene, 0);
  assert.deepEqual(page, expected);
  page.fill(99);
  assert.deepEqual(renderPage(scene, 1), expected);
});

function oneVoxel(x, y, z, rgb) {
  const page = new Uint8Array(1536);
  if (y !== null) page.set(rgb, 3 * (x + 8 * (7 - y) + 64 * z));
  return page;
}

test('fall holds levels, disappears at the base, then starts again at the top', () => {
  const scene = parseScene(header + 'fall 3 6 2 1 17 33 65');
  const rgb = [17,33,65];
  assert.deepEqual(scene.ops, [{ type: 'fall', x: 3, z: 6, hold: 2, offset: 1, rgb }]);
  const heights = [7,6,6,5,5,4,4,3,3,2,2,1,1,0,0,null,null,7,7];
  heights.forEach((y, phase) => assert.deepEqual(renderPage(scene, phase), oneVoxel(3, y, 6, rgb)));
});

test('path uses phase offsets before holding, cycles waypoints and resets at scene wrap', () => {
  const scene = parseScene(header.replace('18', '7') + 'path 2 1 9 8 7 0,7,0;2,3,4;7,0,7');
  const points = [[0,7,0],[2,3,4],[7,0,7]], rgb = [9,8,7];
  assert.deepEqual(scene.ops, [{ type: 'path', hold: 2, offset: 1, rgb, points }]);
  [0,1,1,2,2,0,0,0,1].forEach((index, phase) => {
    assert.deepEqual(renderPage(scene, phase), oneVoxel(...points[index], rgb));
  });
  assert.deepEqual(renderPage(scene, -1), renderPage(scene, 6));
});

test('rejects malformed commands at their source line instead of coercing or executing them', () => {
  const bad = [
    'point 8 0 0 0 0 0', 'point 0 -1 0 0 0 0', 'point 0 0 0 1 2 256',
    'point 0 0 0 0xFF 2 3', 'point 0 0 0 1e2 2 3', 'point 0 0 0 1.1 2 3',
    'point 0 0 0 0 0', 'point 0 0 0 0 0 0 # comment', 'point (1+1) 0 0 0 0 0',
    'fall 0 0 0 0 0 0 0', 'fall 0 0 1 -1 0 0 0', 'fall 0 8 1 1 0 0 0',
    'path 1 0 255 2 1 7,7,8', 'path 1 0 1 2 3 1,2', 'path 1 0 1 2 3 1,,3',
    'path 1 0 1 2 3 0,0,0;', 'path 1 0 1 2 3', 'path 1 0 1 2 3 0,0,0 1,2,3',
    'constructor 1', 'unknown', 'title Second title', 'loop 8', 'tick 1',
  ];
  for (const line of bad) assert.throws(() => parseScene(header + line), /line 4\b/i, line);
});

test('requires a complete bounded scene, including finite timing and resource limits', () => {
  const point = 'point 0 0 0 0 0 0';
  for (const source of [null, '', '# only', header, header.replace('loop 18\n', '') + point,
    header.replace('tick 120\n', '') + point, header.replace('title Cold window\n', '') + point,
    ...['title', `title ${'a'.repeat(121)}`, 'loop 0', 'loop 1025', 'loop 2 extra', 'tick -1', 'tick 60001'].map(line =>
      header.replace(new RegExp('^' + line.split(' ')[0] + ' .*$', 'm'), line) + point),
    header + 'fall 0 0 1025 0 0 0 0', header + 'path 1 1024 0 0 0 0,0,0',
    header + (point + '\n').repeat(513), header + 'path 1 0 1 2 3 ' + Array(257).fill('0,0,0').join(';'),
    header + point + '\n#' + 'a'.repeat(65536),
  ]) assert.throws(() => parseScene(source));

  const limits = 'title ' + 'A'.repeat(120) + '\nloop 1024\ntick 60000\n';
  const longPath = 'path 1024 1023 255 255 255 ' + Array(256).fill('7,7,7').join(';');
  assert.equal(parseScene(limits + (point + '\n').repeat(511) + longPath).ops.length, 512);
  const scene = parseScene(header + point);
  for (const phase of [0.5, Infinity, NaN, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => renderPage(scene, phase), /phase/i);
  }
});

test('9004 v2 Snow Globe reproduces every page of the retained logical cycle', () => {
  const scene = parseScene(engine.STARTER_SOURCE);
  assert.match(scene.title, /Snow Globe/);
  assert.equal(scene.loop, 54);
  const hash = createHash('sha256');
  for (let phase = 0; phase < scene.loop; phase++) hash.update(renderPage(scene, phase));
  // SHA-256 of native-midnight-globe-v2/captured.rgb pages [3,57), zero-based.
  // The initial three pages are cadence checks, not the beginning of this cycle.
  assert.equal(hash.digest('hex'), 'cf8c45898fd4e29d5046081135087044a02b33256dd00d758802d6a35d32f9f9');
  assert.deepEqual(renderPage(scene, 54), renderPage(scene, 0));
});

test('the model guide includes a complete runnable example of all drawing commands', () => {
  assert.equal(typeof engine.SCENE_GUIDE, 'string');
  const [, example] = engine.SCENE_GUIDE.split('Example:\n');
  assert.deepEqual(parseScene(example).ops.map(op => op.type), ['point', 'fall', 'path']);
});
