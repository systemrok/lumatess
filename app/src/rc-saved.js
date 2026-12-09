import { isIPv4 } from 'node:net';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Placeholder and multicast MACs are not stable identifiers; fall back to IP.
function stableMac(d) {
  const mac = d?.macAddress?.toLowerCase();
  return mac && /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) && mac !== '00:00:00:00:00:00' && !(parseInt(mac,16) & 1) ? mac : '';
}

function record(device, refresh) {
  if (!device || typeof device.ipAddress !== 'string' || !isIPv4(device.ipAddress)) return null;
  const ipAddress = device.ipAddress;
  const firmware = device.firmwareVersion;
  const firmwareVersion = typeof firmware === 'number' && Number.isFinite(firmware) ? firmware : String(firmware ?? '').slice(0, 80);
  return {
    name: String(device.name || `Tittle @ ${ipAddress}`).slice(0, 80), ipAddress,
    macAddress: String(device.macAddress || '').slice(0, 80), firmwareVersion,
    firmwareVersionLabel: String(device.firmwareVersionLabel || firmwareVersion || 'unknown').slice(0, 80),
    savedAt: refresh ? new Date().toISOString() : String(device.savedAt || '').slice(0, 80),
    customName: device.customName === true,
  };
}

export class SavedInputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Serialize reads as well as read-modify-write operations. Migration may append a
// browser-only record but may never replace an authoritative name or evict a cube.
export function createSavedStore(dataDir) {
  const limit = Math.max(12, Math.min(2048, Number(process.env.TITTLE_MAX_SAVED_DEVICES) || 512));
  const file = path.join(dataDir, 'saved-tittles.json');
  let pending = Promise.resolve();
  async function read() {
    try {
      const items = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!Array.isArray(items)) throw Error('Invalid saved device store');
      return items.map(item => record(item, false)).filter(Boolean).slice(0, limit);
    } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }
  async function write(items) {
    await fs.mkdir(dataDir, {recursive:true, mode:0o700});
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify(items, null, 2) + '\n', {flag:'wx', mode:0o600});
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, {force:true}).catch(() => {}); }
    return items;
  }
  async function apply(method, body) {
    const items = await read();
    if (method === 'GET') return items;
    const migration = method === 'POST' && body.migration === true;
    const entry = record(migration ? body.device : body, !migration);
    if (!entry) throw new SavedInputError('Specify one saved device IPv4 address.');
    const index = items.findIndex(item => item.ipAddress === entry.ipAddress);
    if (method === 'DELETE') {
      if (Object.keys(body).length !== 1) throw new SavedInputError('Specify one saved device IPv4 address.');
      return index < 0 ? items : write(items.filter((_, i) => i !== index));
    }
    if (method === 'PATCH') {
      if (typeof body.name !== 'string' || !body.name.trim() || Object.keys(body).length !== 2) throw new SavedInputError('Specify an address and a name.');
      if (index < 0) throw new SavedInputError('Saved device not found.', 404);
      items[index] = {...items[index], name:body.name.trim().slice(0, 80), customName:true};
      return write(items);
    }
    if (method !== 'POST') throw new SavedInputError('Unknown saved device operation.', 405);
    if (migration) return index >= 0 || items.length >= limit ? items : write([...items, entry]);
    const mac = stableMac(entry), atIp = items[index];
    const sameMac = d => mac && stableMac(d) === mac;
    const previous = items.find(sameMac) || ((!mac || !stableMac(atIp)) && atIp);
    if (previous) {
      if (previous.customName) Object.assign(entry, {name:previous.name, customName:true});
      if (!entry.macAddress) entry.macAddress = previous.macAddress;
      if (entry.firmwareVersion === '') entry.firmwareVersion = previous.firmwareVersion;
      if (entry.firmwareVersionLabel === 'unknown') entry.firmwareVersionLabel = previous.firmwareVersionLabel;
    }
    return write([entry, ...items.filter(d => d !== atIp && !sameMac(d))].slice(0, limit));
  }
  return (method, body) => {
    const run = pending.then(() => apply(method, body));
    pending = run.catch(() => {});
    return run;
  };
}
