import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createLibrary, LibraryError } from '../app/src/studio-library.js';

const source = 'title Night sky ✨\r\nloop 3\r\ntick 50\r\npoint 0 0 0 255 0 0\r\n';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash = text => createHash('sha256').update(text).digest('hex');
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'studio-library-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, lib: createLibrary(dir) };
}

test('normal creates preserve exact source, allocate distinct IDs, and reopen from disk', async t => {
  const {dir, lib} = await fixture(t);
  assert.deepEqual(await lib.list(), []);
  const a = await lib.save({source}), b = await lib.save({source});
  for (const row of [a,b]) {
    assert.match(row.id, uuid);
    assert.deepEqual(row, { id: row.id, title: 'Night sky ✨', source, revision: hash(source) });
  }
  assert.notEqual(a.id, b.id);
  const reopened = createLibrary(dir);
  assert.deepEqual(await reopened.get(a.id), a);
  const moduleUrl = new URL('../app/src/studio-library.js', import.meta.url).href;
  const script = `const {createLibrary} = await import(process.argv[1]);
    console.log(JSON.stringify(await createLibrary(process.argv[2]).get(process.argv[3])));`;
  const cold = execFileSync(process.execPath, ['--input-type=module', '-e', script, moduleUrl, dir, a.id], {encoding: 'utf8'});
  assert.deepEqual(JSON.parse(cold), a);
  assert.deepEqual(new Set((await reopened.list()).map(r => r.id)), new Set([a.id,b.id]));
});

const status = code => e => e instanceof LibraryError && e.status === code;

test('updates preserve ID and compare the submitted revision before replacing source', async t => {
  const {lib} = await fixture(t);
  const original = await lib.save({source});
  const changed = source.replace('Night sky', 'Dawn');
  const update = {id: original.id, revision: original.revision, source: changed};
  const saved = await lib.save(update);
  assert.deepEqual(saved, {id: original.id, title: 'Dawn ✨', source: changed, revision: hash(changed)});
  await assert.rejects(lib.save({...update, source}), status(409));
  const unknown = randomUUID();
  await assert.rejects(lib.save({...update, id: unknown}), status(404));
  await assert.rejects(lib.get(unknown), status(404));
  assert.deepEqual(await lib.list(), [saved]);
});

test('only explicit imports deduplicate, by original exact source even after edits and restart', async t => {
  const {lib, dir} = await fixture(t);
  const imported = await lib.save({source, importLegacy: true});
  const ordinary = await lib.save({source});
  assert.notEqual(ordinary.id, imported.id);
  assert.deepEqual(await lib.save({source, importLegacy: true}), imported);
  const edited = await lib.save({id: imported.id, revision: imported.revision, source: source + '# edited'});
  const reopened = createLibrary(dir);
  assert.deepEqual(await reopened.save({source, importLegacy: true}), edited);
  const similar = await reopened.save({source: source.replaceAll('\r\n','\n'), importLegacy: true});
  assert.notEqual(similar.id, imported.id);
  assert.deepEqual(Object.keys(similar).sort(), ['id','revision','source','title']);
  assert.deepEqual(await reopened.get(edited.id), edited);
  assert.deepEqual((await reopened.list()).map(r => Object.keys(r).sort()), [edited,ordinary,similar].map(() => ['id','revision','source','title']));
});

test('only the three JSON request shapes and valid bounded scene text are accepted', async t => {
  const {lib} = await fixture(t);
  const id = randomUUID(), revision = hash(source);
  const leak = 'do-not-echo';
  for (const body of [null, [], 0, {source, title:'fake'}, {id, source}, {source, revision},
    {id, revision, source, importLegacy:true}, {source, importLegacy: false}, {source, importLegacy: 'true'},
    {id: '../scene', revision, source}, {id, revision: 'a'.repeat(63), source},
    {source: null}, {source: source + '\n' + leak}, {source: source + '#\ud800'},
    {source, [Symbol('unexpected')]: true}, Object.create({source}), {get source() { throw Error(leak); }},
  ]) await assert.rejects(lib.save(body), e => status(400)(e) && !e.message.includes(leak));
  await assert.rejects(lib.save({source: source + '#' + 'é'.repeat(32768)}), status(413));
  for (const value of ['../store', [], id + '\n', id.toUpperCase(), null]) await assert.rejects(lib.get(value), status(400));
  assert.deepEqual(await lib.list(), []);
});

test('concurrent writers sharing a directory keep every create, import once and choose one update', async t => {
  const {dir, lib} = await fixture(t);
  const another = createLibrary(dir);
  const stores = [lib, another];
  const creates = await Promise.all(Array.from({length: 12}, (_, i) => stores[i%2].save({source})));
  assert.equal((await lib.list()).length, creates.length);
  const imported = await Promise.all(stores.map(s => s.save({source, importLegacy: true})));
  assert.equal(imported[0].id, imported[1].id);
  const {id, revision} = creates[0];
  const results = await Promise.allSettled(stores.map((s,i) => s.save({id, revision, source: source + '#' + i})));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.ok(status(409)(results.find(r => r.status === 'rejected').reason));
  assert.deepEqual(await createLibrary(dir).get(id), results.find(r => r.status === 'fulfilled').value);
  assert.equal((await another.list()).length, creates.length + 1);
});

test('publication atomically replaces the scene file rather than overwriting the previous inode', async t => {
  const {dir, lib} = await fixture(t);
  const before = await lib.save({source});
  const [name] = await fs.readdir(dir);
  const file = path.join(dir, name), previous = path.join(dir, 'previous');
  await fs.link(file, previous);
  const originalBytes = await fs.readFile(previous);
  const updated = await lib.save({id: before.id, revision: before.revision, source: source + '# after'});
  assert.deepEqual(await fs.readFile(previous), originalBytes);
  assert.deepEqual(await createLibrary(dir).get(before.id), updated);
  assert.deepEqual((await fs.readdir(dir)).sort(), [name, 'previous'].sort());
});

test('malformed stored data disables reads and writes without repair, leakage or eviction', async t => {
  const {dir, lib} = await fixture(t);
  const row = await lib.save({source, importLegacy: true});
  const file = path.join(dir, 'studio-library.json');
  const valid = await fs.readFile(file, 'utf8');
  const original = JSON.parse(valid).records[0];
  const encode = (...records) => JSON.stringify({version: 1, records});
  const rejected = e => status(500)(e) && !e.message.includes(dir) && !e.message.includes('SENSITIVE');
  const badUtf8 = Buffer.from(valid.replaceAll('Night sky', 'Night sk?'));
  badUtf8[badUtf8.indexOf(63)] = 0xff;
  for (const bad of ['{ SENSITIVE', 'null', valid.replace('"version":1','"version":2'), encode(null),
    encode({...original, revision:'0'.repeat(64)}), encode({...original, title:'forged'}),
    encode({...original, source:'invalid'}), encode({...original, id:'not-id'}),
    encode({...original, extra:true}), encode(original, original), encode(original,{...original,id:randomUUID()}),
    encode({...original, legacySource:'invalid'}), badUtf8, Buffer.alloc(4 * 1024 * 1024 + 1, 32),
  ]) {
    await fs.writeFile(file, bad);
    await assert.rejects(lib.list(), rejected);
    await assert.rejects(lib.get(row.id), rejected);
    await assert.rejects(lib.save({source}), rejected);
    assert.equal(hash(await fs.readFile(file)), hash(bad));
  }
  await fs.writeFile(file, valid);
  assert.deepEqual(await lib.get(row.id), row);
  const wrong = createLibrary(file); // a file is not a directory
  await assert.rejects(wrong.save({source}), rejected);
});

test('count and serialized byte budgets reject overflow without losing old records', async t => {
  const {dir, lib} = await fixture(t);
  await lib.save({source});
  const file = path.join(dir, 'studio-library.json');
  const row = text => ({id: randomUUID(), source: text, title: 'Night sky ✨', revision: hash(text)});
  const large = source + '#' + 'a'.repeat(65000);
  for (const records of [Array.from({length: 256}, () => row(source)), Array.from({length: 64}, () => row(large))]) {
    const bytes = JSON.stringify({version: 1, records});
    await fs.writeFile(file, bytes);
    assert.equal((await lib.list()).length, records.length);
    await assert.rejects(lib.save({source: large}), status(507));
    assert.equal(await fs.readFile(file, 'utf8'), bytes);
    const {id, revision} = records[0];
    assert.equal((await lib.save({id, revision, source})).id, id);
  }
});
