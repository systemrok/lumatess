import { isIPv4 } from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_BYTES = 16 * 1024;
export class SettingsInputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function readSettingsBody(req) {
  const tooLarge = () => new SettingsInputError('Model settings are too large.', 413);
  if (Number(req.headers['content-length']) > MAX_BYTES) throw tooLarge();
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > MAX_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new SettingsInputError('Send valid JSON model settings.'); }
}

function loopbackIP(ip) {
  return ip === '::1' || (isIPv4(ip) && ip.startsWith('127.'));
}

// Public origin configuration grants access to the studio, never to its settings.
export function localSettingsRequest(req) {
  return req.url === '/api/studio/settings' && directLocalRequest(req);
}

export function directLocalRequest(req) {
  const peer = req.socket.remoteAddress?.replace(/^::ffff:/, '');
  if (!peer || !loopbackIP(peer)) return false;
  // Node's normalized headers can discard a second Host; ambiguity is not local authority.
  const hostCount = req.rawHeaders.filter((value, i) => i % 2 === 0 && value.toLowerCase() === 'host').length;
  if (hostCount !== 1) return false;
  const headers = req.headers;
  if (Object.keys(headers).some(name => /^(?:forwarded$|via$|x-forwarded(?:-|$)|x-real-ip$|cf-connecting-ip$|true-client-ip$)/.test(name))) return false;
  if (headers['sec-fetch-site'] && !['same-origin', 'none'].includes(headers['sec-fetch-site'])) return false;
  const host = headers.host?.toLowerCase();
  const match = /^(localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/.exec(host || '');
  const protocol = req.socket.encrypted ? 'https:' : 'http:';
  if (!match || Number(match[2] || (req.socket.encrypted ? 443 : 80)) !== req.socket.localPort) return false;
  return headers.origin === undefined || headers.origin === new URL(`${protocol}//${host}`).origin;
}

function validBase(base, env, key) {
  if (typeof base !== 'string' || base.length > 2048 || !/^https?:\/\/[^/]/i.test(base) || /[\s\\?#@\x00-\x1f\x7f]/.test(base)) return false;
  try {
    const url = new URL(base);
    const rawHost = /^http:\/\/([^/:]+)(?::\d+)?(?:\/|$)/i.exec(base)?.[1];
    const privateIPv4 = rawHost === url.hostname && isIPv4(url.hostname) &&
      /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(url.hostname);
    const lanHttp = privateIPv4 && (env.LUMATESS_TRUST_KEYLESS_LAN === '1'
      ? key === '' : base === env.LUMATESS_MODEL_HTTP_BASE && base === url.href);
    return url.protocol === 'https:' || (url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '[::1]' || loopbackIP(url.hostname) || lanHttp));
  } catch { return false; }
}

export function validModel(model) {
  return typeof model === 'string' && model.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9_./:@+-]*$/.test(model);
}

function validKey(key) {
  return typeof key === 'string' && key.length <= 4096 && !/[^!-~]/.test(key);
}

function safeFields(url, model, ...keys) {
  return keys.every(key => !key || (!url.includes(key) && !model.includes(key)));
}

export function environmentConfig(env = process.env) {
  const { LUMATESS_MODEL_URL: url, LUMATESS_MODEL: model, LUMATESS_MODEL_KEY: key = '' } = env;
  if (!validBase(url, env, key) || !validModel(model) || !validKey(key) || !safeFields(url, model, key)) return null;
  return { url, model, key, keySource: key ? 'environment' : 'none', useEnvKey: true };
}

export function publicSettings(config) {
  return { url: config?.url ?? '', model: config?.model ?? '', hasKey: !!config?.key,
    keySource: config?.keySource ?? 'none', editable: true };
}

function onlyFields(obj, allowed) {
  return obj !== null && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).every(k => allowed.includes(k));
}

export function createStudioSettings(dataDir, env = process.env) {
  const file = path.join(dataDir, 'studio-settings.json');
  const defaults = environmentConfig(env);
  const envUrl = env.LUMATESS_MODEL_URL;
  const envKey = env.LUMATESS_MODEL_KEY || '';
  let current, ready, writes = Promise.resolve();

  function resolveConfig(url, model, useEnvKey, formKey = '', discovery = false) {

    if (!discovery && !validModel(model)) throw new SettingsInputError('Enter a model ID (up to 256 characters).');
    const bound = useEnvKey && url === envUrl;
    const key = formKey || (bound ? envKey : '');
    if (!validBase(url, env, key)) throw new SettingsInputError(env.LUMATESS_TRUST_KEYLESS_LAN === '1'
      ? 'Use HTTPS for a keyed remote provider. Keyless LAN HTTP requires a private IPv4 address and a blank API key.'
      : 'Use HTTPS or loopback HTTP. For private IPv4 HTTP, the server operator must enable trusted keyless LAN providers or approve the exact API base.');
    const movedFormKey = current?.keySource === 'saved' && key === current.key && url !== current.url;
    if (!validKey(key) || movedFormKey || (envKey && key === envKey && url !== envUrl) || !safeFields(url, model, key, envKey, current?.key)) {
      throw new SettingsInputError('Invalid model settings. Keep credentials in the key field only.');
    }
    return { url, model, key, useEnvKey: bound, keySource: formKey ? 'saved' : key ? 'environment' : 'none' };
  }

  async function load() {
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES) return null;
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stat.size) return null;
      const saved = JSON.parse(buffer.toString('utf8', 0, bytesRead));
      if (!onlyFields(saved, ['url', 'model', 'useEnvKey', 'key', 'keyUrl']) || typeof saved.useEnvKey !== 'boolean') return null;
      const hasKey=Object.hasOwn(saved,'key');
      if (hasKey !== Object.hasOwn(saved,'keyUrl') || (hasKey &&
          (!validKey(saved.key) || !saved.key || saved.keyUrl !== saved.url || saved.useEnvKey))) return null;
      return resolveConfig(saved.url, saved.model, saved.useEnvKey, saved.key);
    } catch (err) {
      // A broken override must never silently resume sending to the default provider.
      return err.code === 'ENOENT' ? defaults : null;
    } finally { await handle?.close(); }
  }

  async function config() {
    ready ??= load().then(value => { current = value; });
    await ready;
    return current;
  }

  function draft(input, discovery = false) {
    if (!onlyFields(input, discovery ? ['url','key'] : ['url', 'model', 'key']) || (Object.hasOwn(input, 'key') && !validKey(input.key))) {
      throw new SettingsInputError('Expected URL, model ID and optional key.');
    }
    const explicit = Object.hasOwn(input, 'key');
    const sameBase = current !== null && current.url === input.url;
    const formKey = explicit ? input.key : sameBase && current?.keySource === 'saved' ? current.key : '';
    return resolveConfig(input.url, discovery ? '' : input.model, !explicit && (!sameBase || current.useEnvKey), formKey, discovery);
  }

  async function save(input) {
    await config();
    if (onlyFields(input, ['reset']) && input.reset === true) {
      await fs.rm(file, { force: true });
      current = defaults;
    } else {
      const next = draft(input);
      const { url, model, useEnvKey } = next;
      // Environment defaults are references: never copy an inherited key to disk.
      const record = { url, model, useEnvKey };
      if (next.keySource === 'saved') Object.assign(record,{key:next.key,keyUrl:url});
      const temp = `${file}.${randomUUID()}.tmp`;
      await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
        await fs.rename(temp, file);
      } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
      current = next;
    }
    return publicSettings(current);
  }

  return { config, async preview(input, discovery = false) {
    await writes; await config();
    return draft(input, discovery);
  }, update(input) {
    const operation = writes.then(() => save(input));
    writes = operation.catch(() => {});
    return operation;
  } };
}
