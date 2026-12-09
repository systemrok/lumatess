import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = 'title Signal\nloop 18\ntick 100\npoint 1 2 3 47 86 205\n';

test('a point builds a deterministic native overlay with a fixed executable prefix', async () => {
  const { buildScene } = await import('../app/src/studio-build.js');
  const first = await buildScene(source);
  assert.ok(Buffer.isBuffer(first) && first.length > 32 && first.length <= 4096);
  assert.deepEqual(first, await buildScene('# comment\n' + source.replace('Signal', 'Other').replace('tick 100', 'tick 200')));
  const other = await buildScene(source.replace('47 86 205', '47 99 205'));
  assert.equal(first.length, other.length);
  assert.equal(first.filter((byte, i) => byte !== other[i]).length, 1);
});

test('moving scenes encode parameters and waypoints, never a host frame table', async () => {
  const { buildScene } = await import('../app/src/studio-build.js');
  const example = readFileSync(new URL('../tools/studio-build/example.scene', import.meta.url), 'utf8');
  const prefix = readFileSync(new URL('../app/resources/studio-build/renderer-2.10.bin', import.meta.url));
  const payload = await buildScene(example);
  assert.deepEqual(payload.subarray(0, prefix.length), prefix);
  // little-endian extent and loop, then tagged point, fall and path operands.
  assert.deepEqual([...payload.subarray(prefix.length)], [36,0,18,0,
    1,213,47,63,255,1, 2,43,132,255,2,0,1,0,199,1,
    3,255,183,17,2,0,1,0,3,0,255,1,0,0,56,0]);
  assert.equal((await buildScene(example.replace('loop 18', 'loop 1024'))).length, payload.length);
  assert.equal((await buildScene(source)).length % 4, 0, 'flash-friendly word padding');
});

test('malformed source and valid scenes too large for the target are rejected', async () => {
  const { buildScene } = await import('../app/src/studio-build.js');
  assert.throws(() => buildScene(source + 'function render() {}'));
  // Valid DSL, too many waypoint bytes for the native overlay budget.
  const big = ('path 1 0 1 2 3 ' + Array(256).fill('0,0,0').join(';') + '\n').repeat(8);
  assert.throws(() => buildScene(source + big), /4096-byte native overlay/);
});
