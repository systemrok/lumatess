import fs from 'node:fs/promises';
import {isIPv4} from 'node:net';
import { directLocalRequest } from './studio-settings.js';

const publicDir = new URL('../public/', import.meta.url);
const packDir = new URL('../resources/factory-pack/', import.meta.url);
const originalsDir = new URL('../resources/originals/', import.meta.url);
const originalPreview = /^(?:magnetic-sand|spiral-comet|prism-tide|neon-relay|snow-globe-at-midnight|pocket-loom|lighthouse-keeper|droplight)\/(?:poster|motion)\.webp$/;
// Do not turn this into a general static directory mount. Nothing outside this
// list, not even another file copied into public/, is a release web resource.
const pages = new Set([
  'studio.html', 'studio.css', 'studio-factory.css', 'studio.js', 'local-logs.js', 'hosted-logs.js', 'scene-engine.js',
  'bloom-cube.js', 'studio-preview.js', 'studio-control.js', 'studio-device.js', 'studio-settings.js', 'studio-factory.js','voxel-expression.js',
  'platform-help.js', 'platform-guide-content.js', 'studio-weather.js',
  'studio-play.js', 'studio-originals.js', 'setup-wizard.js', 'setup-waterfall.js', 'studio-completion.js', 'mode-log-fields.js', 'lumatess-mark.svg', 'factory-cube-outline.svg',
]);
for (const color of ['white','yellow','blue','orange','purple']) pages.add(`setup/${color}.webp`);
// Hosted-only: these files are media, never general public pages.
const presetMedia = new Set();
for (const slug of 'lifting motion sand-min sand analog digital rotation glow illusion block ripple soundtrack sound-terrain shockwave sparks color-spectrum spectrum column heartbeat seesaw box'.split(' ')) {
  for (const ext of ['png','webp']) presetMedia.add(`/preset-previews/${slug}.${ext}`);
}
const mime = {html:'text/html; charset=utf-8', css:'text/css; charset=utf-8', js:'text/javascript; charset=utf-8',
  png:'image/png', svg:'image/svg+xml', webp:'image/webp', json:'application/json; charset=utf-8', txt:'text/plain; charset=utf-8', bin:'application/octet-stream'};
let assets;
async function catalogAssets() {
  const {animations} = JSON.parse(await fs.readFile(new URL('manifest.json', packDir), 'utf8'));
  const allowed = new Set();
  for (const {id, original, poster, motion} of animations) {
    if (!Number.isSafeInteger(id) || id < 1) continue;
    if (original === `originals/${id}.bin` || original === `originals/${id}.frames.json`) allowed.add(original);
    if (poster === `previews/${id}.webp`) allowed.add(poster);
    if (motion === `previews/${id}-excerpt.webp`) allowed.add(motion);
  }
  return allowed;
}
function text(res, status, message) {
  res.writeHead(status, {'Content-Type':'text/plain; charset=utf-8'}); res.end(message);
}
// Direct private IPv4 listener only; never use proxy metadata as LAN evidence.
function lanGallery(req, path) {
  if (process.env.LUMATESS_ENABLE_LAN_GALLERY !== '1' || !(presetMedia.has(path) || path === '/factory-pack/manifest.json' || path === '/factory-pack/NOTICE.txt' || path.startsWith('/factory-pack/previews/'))) return false;
  const addresses=[req.socket.localAddress,req.socket.remoteAddress].map(ip=>ip?.replace(/^::ffff:/,''));
  if (!addresses.every(ip=>ip && isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip))) return false;
  const authority=`${addresses[0]}:${req.socket.localPort}`;
  const origin=`${req.socket.encrypted?'https':'http'}://${authority}`;
  const h=req.headers;
  return process.env.LUMATESS_PUBLIC_ORIGIN===origin && h.host===authority &&
    req.rawHeaders.filter((v,i)=>i%2===0 && v.toLowerCase()==='host').length===1 &&
    (h.origin===undefined || h.origin===origin) && (!h['sec-fetch-site'] || ['none','same-origin'].includes(h['sec-fetch-site'])) &&
    !Object.keys(h).some(k=>/^(?:forwarded$|via$|x-forwarded(?:-|$)|x-real-ip$|cf-connecting-ip$|true-client-ip$)/.test(k));
}
export async function serveStatic(req, res, pathname, desktopPlatform) {
  const factory = pathname.startsWith('/factory-pack/');
  const originals = pathname.startsWith('/originals/');
  const preset = presetMedia.has(pathname);
  res.setHeader('Cache-Control', factory || preset ? 'private, no-cache' : 'no-cache');
  if ((factory || preset) && !directLocalRequest(req) && !lanGallery(req,pathname)) return text(res, 403, 'Local use only');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD'); return text(res, 405, 'Read only');
  }
  if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  const key = originals ? pathname.slice('/originals/'.length) : factory ? pathname.slice('/factory-pack/'.length) :
    ['/', '/index.html'].includes(pathname) ? 'studio.html' : pathname.slice(1);
  try {
    if (originals) {
      if (key !== 'manifest.json' && !originalPreview.test(key)) return text(res, 404, 'Not found');
    } else if (factory && key !== 'manifest.json' && key !== 'NOTICE.txt') {
      assets ??= catalogAssets().catch(e => { assets = undefined; throw e; });
      if (!(await assets).has(key)) return text(res, 404, 'Not found');
    } else if (!factory && !preset && !pages.has(key)) return text(res, 404, 'Not found');
    let data = await fs.readFile(new URL(key, originals ? originalsDir : factory ? packDir : publicDir));
    if (key === 'studio.html' && (desktopPlatform === 'win32' || desktopPlatform === 'darwin')) {
      const edition = desktopPlatform === 'win32' ? 'windows' : 'macos';
      data = Buffer.from(data.toString('utf8').replace('data-help-edition="web"', `data-help-edition="${edition}"`));
    }
    if (factory && key.startsWith('originals/')) res.setHeader('Content-Disposition', `attachment; filename="${key.slice('originals/'.length)}"`);
    res.writeHead(200, {'Content-Type':mime[key.split('.').at(-1)], 'Content-Length':data.length});
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (e) {
    if (e.code === 'ENOENT' && factory && key === 'manifest.json') {
      res.writeHead(200, {'Content-Type':mime.json}); return res.end('{"available":false,"animations":[]}');
    }
    return e.code === 'ENOENT' ? text(res, 404, 'Not found') : text(res, 500, 'Unable to read release resource');
  }
}
