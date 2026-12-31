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
    // A legacy customName was never read from this Tittle. Do not present it as one.
    name: device.customName ? `Tittle @ ${ipAddress}` : String(device.name || `Tittle @ ${ipAddress}`).slice(0, 80), ipAddress,
    macAddress: String(device.macAddress || '').slice(0, 80), firmwareVersion,
    firmwareVersionLabel: String(device.firmwareVersionLabel || firmwareVersion || 'unknown').slice(0, 80),
    savedAt: refresh ? new Date().toISOString() : String(device.savedAt || '').slice(0, 80),
    customName: false,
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
  async function read(guard) {
    try {
      const items = JSON.parse(await fs.readFile(file, 'utf8'));
      if (!Array.isArray(items)) throw Error('Invalid saved device store');
      // A guarded handoff must see conflicts before legacy normalization can
      // erase an invalid MAC, nonstandard port, duplicate or ambiguous flag.
      if (guard) {
        if (items.length > limit || items.some(item => !record(item,false))) throw Error('Invalid saved device store');
        guard(items,limit);
      }
      return items.map(item => record(item, false)).filter(Boolean).slice(0, limit);
    } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }
  async function write(items, guard) {
    await fs.mkdir(dataDir, {recursive:true, mode:0o700});
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify(items, null, 2) + '\n', {flag:'wx', mode:0o600});
      guard?.(items,limit);
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, {force:true}).catch(() => {}); }
    return items;
  }
  async function apply(method, body, guard) {
    const items = await read(guard);
    guard?.(items,limit);
    if (method === 'GET') return items;
    const migration = method === 'POST' && body.migration === true;
    const source = migration ? body.device : body;
    const entry = record(source, !migration);
    if (!entry) throw new SavedInputError('Specify one saved device IPv4 address.');
    const index = items.findIndex(item => item.ipAddress === entry.ipAddress);
    if (method === 'DELETE') {
      if (Object.keys(body).length !== 1) throw new SavedInputError('Specify one saved device IPv4 address.');
      return index < 0 ? items : write(items.filter((_, i) => i !== index));
    }

    if (method !== 'POST') throw new SavedInputError('Unknown saved device operation.', 405);
    if (migration) return index >= 0 || items.length >= limit ? items : write([...items, entry]);
    const mac = stableMac(entry), atIp = items[index];
    const sameMac = d => mac && stableMac(d) === mac;
    const previous = items.find(sameMac) || ((!mac || !stableMac(atIp)) && atIp);
    if (previous) {
      if ((!source.name || source.customName) && previous.name !== `Tittle @ ${previous.ipAddress}`) entry.name = previous.name;
      if (!entry.macAddress) entry.macAddress = previous.macAddress;
      if (entry.firmwareVersion === '') entry.firmwareVersion = previous.firmwareVersion;
      if (entry.firmwareVersionLabel === 'unknown') entry.firmwareVersionLabel = previous.firmwareVersionLabel;
    }
    const next = items.filter(d => d === previous || (d !== atIp && !sameMac(d)));
    if (previous) next[next.indexOf(previous)] = entry;
    else {
      if (next.length >= limit) next.pop(); // Keep the existing store's overflow victim (the last row).
      next.push(entry);
    }
    return write(next,guard);
  }
  return (method, body, guard) => {
    const run = pending.then(() => apply(method, body, guard));
    pending = run.catch(() => {});
    return run;
  };
}
