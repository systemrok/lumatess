import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { types } from 'node:util';
import { parseScene } from '../public/scene-engine.js';

export class LibraryError extends Error {
  constructor(message, status) { super(message); this.name = 'LibraryError'; this.status = status; }
}

const MAX_RECORDS = 256;
const MAX_STORE = 4 * 1024 * 1024;
const MAX_SOURCE = 65536; // UTF-8 bytes, not UTF-16 code units
const unavailable = () => new LibraryError('Scene library is unreadable or unavailable.', 500);
const digest = source => createHash('sha256').update(source).digest('hex');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const revisionValue = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function shape(obj, fields) {
  if (obj === null || typeof obj !== 'object' || types.isProxy(obj)) return false;
  const proto = Object.getPrototypeOf(obj);
  if (proto !== null && proto !== Object.prototype) return false;
  return Reflect.ownKeys(obj).length === fields.length && fields.every(key => {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    return d?.enumerable && Object.hasOwn(d, 'value');
  });
}

function titleFor(source) {
  if (typeof source !== 'string') throw new LibraryError('Expected scene text.', 400);
  if (source.length > MAX_SOURCE || Buffer.byteLength(source) > MAX_SOURCE) throw new LibraryError('Scene is too large.', 413);
  if (!source.isWellFormed()) throw new LibraryError('Invalid scene text.', 400);
  try { return parseScene(source).title; }
  catch { throw new LibraryError('Invalid scene text.', 400); }
}

function request(body) {
  if (!(shape(body, ['source']) ||
    (shape(body, ['source','importLegacy']) && body.importLegacy === true) ||
    (shape(body, ['source','id','revision']) && uuid(body.id) && revisionValue(body.revision)))) {
    throw new LibraryError('Invalid library request.', 400);
  }
  return {...body, title: titleFor(body.source)};
}

function record({id, title, source, revision}) { return {id, title, source, revision}; }

function validateState(state) {
  if (!shape(state, ['version','records']) || state.version !== 1 || !Array.isArray(state.records) || state.records.length > MAX_RECORDS) throw unavailable();
  const ids = new Set(), imports = new Set();
  for (const row of state.records) {
    const fields = ['id','source','title','revision'];
    const imported = shape(row, [...fields, 'legacySource']);
    if (!(imported || shape(row, fields)) || !uuid(row.id) || ids.has(row.id) ||
      titleFor(row.source) !== row.title || digest(row.source) !== row.revision) throw unavailable();
    ids.add(row.id);
    if (imported) {
      titleFor(row.legacySource);
      if (imports.has(row.legacySource)) throw unavailable();
      imports.add(row.legacySource);
    }
  }
  return state;
}

function lookup(records, id) {
  const row = records.find(entry => entry.id === id);
  if (!row) throw new LibraryError('Scene not found.', 404);
  return row;
}

// One Studio server process owns its data directory. Multiple handles within
// that process share a queue for the whole read/compare/write transaction.
const queues = new Map();
async function serialized(file, operation) {
  const previous = queues.get(file) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  queues.set(file, current);
  try { return await current; }
  catch (e) { if (e instanceof LibraryError) throw e; throw unavailable(); }
  finally { if (queues.get(file) === current) queues.delete(file); }
}

export function createLibrary(dataDir) {
  const file = path.resolve(dataDir, 'studio-library.json');
  async function read() {
    let stat;
    try { stat = await fs.lstat(file); }
    catch (e) { if (e.code === 'ENOENT') return {version: 1, records: []}; throw unavailable(); }
    if (!stat.isFile() || stat.size > MAX_STORE) throw unavailable();
    const handle = await fs.open(file, 'r');
    try {
      // Never readFile an untrusted length: the file may grow after stat.
      const bytes = Buffer.alloc(stat.size + 1);
      let used = 0;
      while (used < bytes.length) {
        const {bytesRead} = await handle.read(bytes, used, bytes.length - used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      if (used !== stat.size) throw unavailable();
      const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, used));
      return validateState(JSON.parse(text));
    } catch { throw unavailable(); }
    finally { await handle.close(); }
  }
  async function write(state) {
    const text = JSON.stringify(state);
    if (state.records.length > MAX_RECORDS || Buffer.byteLength(text) > MAX_STORE) {
      throw new LibraryError('Scene library is full.', 507);
    }
    await fs.mkdir(dataDir, {recursive: true, mode: 0o700});
    const temp = `${file}.${randomUUID()}.tmp`;
    const handle = await fs.open(temp, 'wx', 0o600);
    try {
      try { await handle.writeFile(text); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, {force: true}); }
  }
  return {
    async list() { return serialized(file, async () => (await read()).records.map(record)); },
    async get(id) {
      if (!uuid(id)) throw new LibraryError('Invalid scene ID.', 400);
      return serialized(file, async () => record(lookup((await read()).records, id)));
    },
    async save(body) {
      const {source, id, revision, importLegacy, title} = request(body);
      return serialized(file, async () => {
        const state = await read();
        if (importLegacy) {
          const previous = state.records.find(entry => entry.legacySource === source);
          if (previous) return record(previous);
        }
        const row = id === undefined ? {id: randomUUID()} : lookup(state.records, id);
        if (id !== undefined && row.revision !== revision) throw new LibraryError('Scene revision is stale.', 409);
        Object.assign(row, {title, source, revision: digest(source)});
        if (importLegacy) row.legacySource = source;
        if (id === undefined) state.records.push(row);
        await write(state);
        return record(row);
      });
    },
  };
}
