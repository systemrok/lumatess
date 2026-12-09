import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { STARTER_SOURCE } from '../app/public/scene-engine.js';
import { localSettingsRequest } from '../app/src/studio-settings.js';

test('LAN HTTP requires one exact operator-approved private IPv4 API base', async t => {
  const app = await sandbox(t), url='http://192.168.4.10:1234/v1', model='qwen/test';
  const save = url => app.request('settings', {url, model});
  assert.equal((await save(url)).status,400);
  await app.start({LUMATESS_MODEL_HTTP_BASE:url});
  assert.equal((await save(url)).status,200);
  await app.start({LUMATESS_MODEL_HTTP_BASE:url});
  assert.deepEqual((await app.request()).json,view(url,model,'none'));
  for(const other of ['http://192.168.4.11:1234/v1','http://192.168.4.10:1235/v1',url+'/other']) assert.equal((await save(other)).status,400);
  for(const other of ['http://169.254.169.254/v1','http://example.com/v1','http://8.8.8.8/v1']) {
    await app.start({LUMATESS_MODEL_HTTP_BASE:other});assert.equal((await save(other)).status,400);
  }
});

test('trusted LAN discovery admits literal private IPv4 bases without per-provider approval, keyless only', async t => {
  const {createStudioSettings,environmentConfig}=await import('../app/src/studio-settings.js');
  const dir=await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(),'keyless-lan-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const url='http://10.88.0.51:1234/v1', model='fixture', env={LUMATESS_TRUST_KEYLESS_LAN:'1'};
  const s=createStudioSettings(dir,env);
  for(const base of [url,'http://192.168.2.3/v1','http://172.16.0.1/v1','http://172.31.255.254/v1']) {
    assert.equal((await s.preview({url:base},true)).key,'');
    assert.equal((await s.preview({url:base,model})).url,base);
  }
  for(const host of ['172.32.0.1','172.15.1.1','169.254.169.254','8.8.8.8','0.0.0.0','[::]','provider.local','010.1.2.3','0x0a000001','10.88.0.51@other.invalid'])
    await assert.rejects(s.preview({url:`http://${host}/v1`},true));
  await assert.rejects(s.update({url,model,key:'fixture-secret'}),/keyless|HTTPS/);
  const withEnv={...env,LUMATESS_MODEL_URL:url,LUMATESS_MODEL:model,LUMATESS_MODEL_KEY:'fixture-secret',LUMATESS_MODEL_HTTP_BASE:url};
  assert.equal(environmentConfig(withEnv),null);
  await assert.rejects(createStudioSettings(dir,withEnv).preview({url},true),/keyless|HTTPS/);
  await fs.writeFile(path.join(dir,'studio-settings.json'),JSON.stringify({url,model,keyUrl:url,key:'fixture-secret',useEnvKey:false}));
  assert.equal(await createStudioSettings(dir,withEnv).config(),null);
  await s.update({url,model,key:''}); assert.equal((await createStudioSettings(dir,env).config()).url,url);
  await assert.rejects(createStudioSettings(dir,{}).preview({url},true));
});

const envUrl = 'http://127.0.0.1:1/env-v1';
const envKey = 'synthetic-settings-env-key';
const sessionKey = 'synthetic-settings-session-key';
const view = (url, model, keySource) => ({ url, model, hasKey: keySource !== 'none', keySource, editable: true });

async function sandbox(t) {
  const dir = await fs.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'studio-settings-'));
  let child, ended, origin, logs = '';
  async function stop() {
    if (child && child.exitCode === null) child.kill();
    if (ended) await ended;
    child = null;
  }
  t.after(async () => {
    await stop();
    await fs.rm(dir, { recursive: true, force: true });
    assert.ok(!logs.includes(envKey) && !logs.includes(sessionKey), 'settings credentials must not be logged');
  });
  async function start(overrides = {}) {
    await stop();
    child = spawn(process.execPath, ['app/src/server.js'], { cwd: new URL('..', import.meta.url),
      env: { ...process.env, TITTLE_DATA_DIR: dir, LUMATESS_MODEL_URL: envUrl, LUMATESS_MODEL: 'env-model',
        LUMATESS_MODEL_KEY: envKey, LUMATESS_PUBLIC_ORIGIN: 'https://studio.invalid', PORT: '0', LUMATESS_HOST: '127.0.0.1', ...overrides },
      stdio: ['ignore', 'pipe', 'pipe'] });
    ended = once(child, 'exit');
    child.stderr.on('data', chunk => { logs += chunk; });
    origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Fixture server startup timed out')), 8000);
      let stdout = '';
      child.stdout.on('data', chunk => {
        stdout += chunk; logs += chunk;
        const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
      ended.then(() => { clearTimeout(timer); reject(Error('Fixture server exited')); }, reject);
    });
  }
  await start();
  async function request(route = 'settings', body, headers = {}, raw) {
    const data = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const req = http.request(`${origin}/api/studio/${route}`, { method: data === undefined ? 'GET' : 'POST',
      headers: { ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...headers } });
    const response = once(req, 'response');
    req.end(data);
    const [res] = await response;
    let text = ''; for await (const chunk of res) text += chunk;
    assert.ok(!text.includes(envKey) && !text.includes(sessionKey), 'credential in response');
    return { status: res.statusCode, json: JSON.parse(text), headers: res.headers };
  }
  return { dir, request, start, get origin() { return origin; } };
}

test('trusted LAN settings opt-in enables read, list, test and save only on the configured origin', async t => {
  const calls=[];
  const provider=http.createServer((req,res)=>{
    calls.push(req.url);
    res.end(JSON.stringify(req.method==='GET' ? {data:[{id:'fixture'}]} : {choices:[{finish_reason:'stop',message:{content:'OK'}}]}));
  });
  provider.listen(0,'127.0.0.1'); await once(provider,'listening');
  t.after(()=>new Promise(r=>{provider.close(r);provider.closeAllConnections();}));
  const app=await sandbox(t), host='fixture.home.arpa', origin='http://'+host;
  const headers={host,origin}, url=`http://127.0.0.1:${provider.address().port}/v1`, model='fixture';
  const flags={LUMATESS_PUBLIC_ORIGIN:origin,LUMATESS_ENABLE_ORIGIN_SETTINGS:'1'};
  await app.start({...flags,LUMATESS_ENABLE_ORIGIN_SETTINGS:'0',LUMATESS_ENABLE_ORIGIN_PLAYBACK:'1'});
  assert.equal((await app.request('settings',undefined,headers)).status,403);
  await app.start(flags);
  assert.equal((await app.request('settings',undefined,{host})).json.editable,true);
  for(const h of [{host},{host,origin:'https://'+host},{host:'other.invalid',origin},{...headers,'sec-fetch-site':'cross-site'}]) {
    for(const route of ['settings','model/list','model/test']) assert.equal((await app.request(route,{url,model},h)).status,403);
  }
  assert.deepEqual((await app.request('model/list',{url},headers)).json,{models:[model]});
  assert.deepEqual((await app.request('model/test',{url,model},headers)).json,{ok:true});
  assert.deepEqual(await fs.readdir(app.dir),[]);
  assert.deepEqual((await app.request('settings',{url,model,key:sessionKey},headers)).json,view(url,model,'saved'));
  await app.start(flags);
  assert.deepEqual((await app.request('settings',undefined,{host})).json,view(url,model,'saved'));
  assert.deepEqual(calls,['/v1/models','/v1/chat/completions']);
});

test('explicit discovery lists IDs from the exact API base without a model, chat request or settings write',async t=>{
  const calls=[]; let reply={data:[{id:'org/model-b'},{id:'org/model-a'},{id:'org/model-b'},{id:sessionKey}]};
  const provider=http.createServer((req,res)=>{calls.push([req.method,req.url,req.headers.authorization]);
    if(req.url==='/redirect/models') {res.writeHead(307,{location:'/forbidden'});res.end();return;}
    res.end(JSON.stringify(reply));});
  await new Promise(r=>provider.listen(0,'127.0.0.1',r));t.after(()=>provider.close());
  const base=`http://127.0.0.1:${provider.address().port}`, url=base+'/tenant/v1';
  const app=await sandbox(t);const list=(b,h)=>app.request('model/list',b,h);
  assert.equal((await list({url},{origin:'https://external.invalid'})).status,403);assert.equal(calls.length,0);
  let r=await list({url,key:sessionKey});assert.equal(r.status,200);assert.equal(r.headers['cache-control'],'no-store');
  assert.deepEqual(r.json,{models:['org/model-a','org/model-b']});
  assert.deepEqual(calls, [['GET','/tenant/v1/models','Bearer '+sessionKey]]);assert.deepEqual(await fs.readdir(app.dir),[]);
  await app.request('settings',{url,model:'chosen',key:sessionKey});reply={data:[{id:'only'}]};
  assert.deepEqual((await list({url})).json,{models:['only']});assert.equal(calls.at(-1)[2],'Bearer '+sessionKey);
  await list({url,key:''});assert.equal(calls.at(-1)[2],undefined);await list({url:base+'/other'});assert.equal(calls.at(-1)[2],undefined);
  reply={data:[]};assert.deepEqual((await list({url})).json,{models:[]});
  reply={message:sessionKey};assert.equal((await list({url})).status,502);
  assert.equal((await list({url:base+'/redirect'})).status,502);assert.equal(calls.at(-1)[1],'/redirect/models');
  assert.equal((await app.request()).json.model,'chosen');
});

test('revision HTTP preserves actionable diagnostics and accepts a single fenced scene without a retry',async t=>{
  let status=200, calls=0; const scene='title Dot\nloop 1\ntick 120\npoint 0 0 0 1 2 3';
  let output, finish='stop';
  const provider=http.createServer((_req,res)=>{calls++;res.writeHead(status);res.end(JSON.stringify({choices:[{finish_reason:finish,message:{content:output}}]}));});
  await new Promise(r=>provider.listen(0,'127.0.0.1',r));t.after(()=>provider.close());
  const app=await sandbox(t);await app.request('settings',{url:`http://127.0.0.1:${provider.address().port}/v1`,model:'fixture',key:sessionKey});
  const run=()=>app.request('revise',{prompt:'Change it',source:scene});
  status=429;output=sessionKey;assert.match((await run()).json.error,/provider.*429/i);
  status=200;finish='length';assert.match((await run()).json.error,/output limit/i);
  finish='stop';output=scene+'\nprivate-fixture-command';const bad=await run();assert.match(bad.json.error,/line 5.*unknown command/i);assert.doesNotMatch(bad.json.error,/private-fixture/);
  output='```text\n'+scene+'\n```';assert.deepEqual((await run()).json,{source:scene});
  output='Here is your scene:\n'+output;assert.equal((await run()).status,422);assert.equal(calls,5);
});

test('local settings expose only public metadata; model status retains its contract', async t => {
  const app = await sandbox(t);
  const settings = await app.request();
  assert.equal(settings.status, 200);
  assert.equal(settings.headers['cache-control'], 'no-store');
  assert.deepEqual(settings.json, view(envUrl, 'env-model', 'environment'));
  assert.deepEqual((await app.request('model')).json, { configured: true, model: 'env-model' });
});

test('settings deny foreign Host/Origin, public deployments and proxy requests before reading or writing', async t => {
  const app = await sandbox(t);
  for (const headers of [{ host: 'studio.invalid', origin: 'https://studio.invalid' }, { host: 'untrusted.invalid' },
    { origin: 'https://untrusted.invalid' }, { host: 'localhost:1', origin: 'http://localhost:1' },
    { origin: 'null' }, { 'x-forwarded-for': '127.0.0.1' }, { forwarded: 'for="[::1]"' },
    { 'x-forwarded-proto': 'https' }, { via: '1.1 relay' }, { 'x-real-ip': '127.0.0.1' }, { 'sec-fetch-site': 'cross-site' }]) {
    for (const body of [undefined, { reset: true }]) {
      const denied = await app.request('settings', body, headers);
      assert.equal(denied.status, 403);
      assert.match(denied.json.error, /local/i);
      assert.deepEqual(Object.keys(denied.json), ['error']);
    }
  }
  assert.equal((await app.request('settings', undefined, {origin: app.origin})).status, 200);
});

test('saved config drives real revisions; restarting retains the saved key only for its exact destination', async t => {
  const calls = [];
  const provider = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    calls.push({ path: req.url, model: JSON.parse(body).model, auth: req.headers.authorization });
    res.end(JSON.stringify({ choices: [{ message: { content: STARTER_SOURCE } }] }));
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(() => new Promise(resolve => { provider.close(resolve); provider.closeAllConnections(); }));
  const base = `http://127.0.0.1:${provider.address().port}`;
  const app = await sandbox(t);
  const config = { url: base + '/tenant', model: 'saved-model' };
  const revise = async (path, auth, model = config.model) => {
    const result = await app.request('revise', { source: STARTER_SOURCE, prompt: 'Use saved configuration' });
    assert.deepEqual(result.json, { source: STARTER_SOURCE });
    assert.deepEqual(calls.at(-1), { path: path + '/chat/completions', model, auth });
  };
  const saved = await app.request('settings', { ...config, key: sessionKey });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json, view(config.url, config.model, 'saved'));
  assert.deepEqual((await app.request('model')).json, { configured: true, model: config.model });
  await revise('/tenant', `Bearer ${sessionKey}`);
  for (const filename of await fs.readdir(app.dir)) {
    const disk = await fs.readFile(path.join(app.dir, filename), 'utf8');
    assert.ok(!disk.includes(envKey));
    assert.equal(filename,'studio-settings.json');
    assert.ok(JSON.parse(disk).key === sessionKey);
  }
  assert.deepEqual((await app.request('settings', config)).json, saved.json);
  await revise('/tenant', `Bearer ${sessionKey}`);
  await app.start();
  assert.deepEqual((await app.request()).json, saved.json);
  await revise('/tenant', `Bearer ${sessionKey}`);
  const file = path.join(app.dir,'studio-settings.json');
  if(process.platform!=='win32') assert.equal((await fs.stat(file)).mode & 0o777,0o600);
  await app.request('settings',{...config,key:''});
  assert.ok(!(await fs.readFile(file,'utf8')).includes(sessionKey));
  await app.start();await revise('/tenant',undefined);
  // Two tenants on the very same origin are different credential destinations.
  await app.start({ LUMATESS_MODEL_URL: base + '/env' });
  await app.request('settings', { ...config, key: sessionKey });
  await app.start({LUMATESS_MODEL_URL:base + '/env'});
  await app.request('settings', { ...config, url: base + '/other' });
  assert.ok(!(await fs.readFile(file,'utf8')).includes(sessionKey));
  await revise('/other', undefined);
  await app.request('settings', config);
  await revise('/tenant', undefined);
  const reset = await app.request('settings', { reset: true });
  assert.deepEqual(reset.json, view(base + '/env', 'env-model', 'environment'));
  await revise('/env', `Bearer ${envKey}`, 'env-model');
  // An explicit empty key also disables environment fallback after restart.
  assert.deepEqual((await app.request('settings', { ...config, url: base + '/env', key: '' })).json,
    view(base + '/env', config.model, 'none'));
  await app.start({ LUMATESS_MODEL_URL: base + '/env' });
  await revise('/env', undefined);
});

test('model test uses the draft exactly once, does not save, and isolates credentials by destination', async t => {
  const calls = [];
  const provider = http.createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    calls.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(text) });
    // A reasoning model can exhaust a tiny budget before emitting visible text.
    const short = calls.at(-1).body.max_tokens < 128;
    res.end(JSON.stringify({choices:[{finish_reason:short?'length':'stop',message:{role:'assistant',
      content:short?'':'OK',reasoning_content:'internal fixture',tool_calls:[]}}]}));
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(() => new Promise(resolve => { provider.close(resolve); provider.closeAllConnections(); }));
  const url = `http://127.0.0.1:${provider.address().port}/env`, model = 'draft-model';
  const app = await sandbox(t);
  await app.start({ LUMATESS_MODEL_URL: url });
  const probe = async (fields, key) => {
    const n = calls.length;
    const result = await app.request('model/test', { url, model, ...fields });
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { ok: true });
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal(calls.length, n + 1);
    const { path, auth, body } = calls[n];
    assert.equal(path, new URL(fields.url ?? url).pathname + '/chat/completions');
    assert.equal(auth, key ? `Bearer ${key}` : undefined);
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'stream']);
    assert.equal(body.model, model);
    assert.equal(body.stream, false);
    assert.ok(body.max_tokens === 128);
    assert.deepEqual(body.messages, [{role:'user', content:'Reply OK.'}]);
  };
  await probe({}, envKey); await probe({key:''}); await probe({url:url + '/tenant'});
  assert.deepEqual(await fs.readdir(app.dir), []);
  const saved = await app.request('settings', {url, model:'saved', key:sessionKey});
  const file = path.join(app.dir, 'studio-settings.json');
  const disk = await fs.readFile(file);
  await probe({}, sessionKey); await probe({key:'fixture-draft'}, 'fixture-draft');
  await probe({key:''}); await probe({url:url + '/tenant'});
  assert.deepEqual((await app.request()).json, saved.json);
  assert.deepEqual(await fs.readFile(file), disk);
  await probe({}, sessionKey);
});

test('model test fails closed before contacting a provider and bounds a stalled completion', { timeout: 25000 }, async t => {
  const calls = []; let onStall;
  const stalled = new Promise(resolve => { onStall = resolve; });
  const provider = http.createServer((req, res) => {
    calls.push(req.url);
    if (req.url.startsWith('/stall/')) { res.write('{'); onStall(); return; }
    if (req.url.startsWith('/redirect/')) res.writeHead(307, {location:'/forbidden'});
    if (req.url.startsWith('/denied/')) res.writeHead(401);
    if (req.url.startsWith('/big/')) { res.write(' '.repeat(20 * 1024)); }
    res.end(req.url.startsWith('/big/') ? JSON.stringify({choices:[{message:{content:'OK'}}]}) : 'private fixture diagnostic ' + sessionKey);
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  t.after(() => new Promise(resolve => { provider.close(resolve); provider.closeAllConnections(); }));
  const base = `http://127.0.0.1:${provider.address().port}`, app = await sandbox(t);
  const body = {url:base, model:'draft'};
  const request = (fields = {}, headers = {}) => app.request('model/test', {...body, ...fields}, headers);
  for (const headers of [{host:'studio.invalid', origin:'https://studio.invalid'}, {origin:'null'}, {origin:'http://localhost:1'},
    {'x-forwarded-for':'127.0.0.1'}, {via:'relay'}, {'sec-fetch-site':'cross-site'}]) assert.equal((await request({}, headers)).status, 403);
  assert.equal((await app.request('model/test?extra', body)).status, 403);
  assert.equal((await app.request('model/test')).status, 405);
  assert.equal((await request({}, {'content-type':'text/plain'})).status, 415);
  assert.equal((await app.request('model/test', undefined, {}, '{bad')).status, 400);
  assert.equal((await app.request('model/test', undefined, {}, ' '.repeat(32 * 1024))).status, 413);
  for (const fields of [{reset:true}, {source:'never send this'}, {key:null}, {model:''}, {url:'not a URL'}, {key:envKey}]) {
    assert.equal((await request(fields)).status, 400);
  }
  await app.request('settings', {...body, key:sessionKey});
  assert.equal((await request({url:base + '/other', key:sessionKey})).status, 400);
  assert.deepEqual(calls, []);
  for (const target of ['redirect','denied','malformed','big']) {
    const n = calls.length;
    const res = await request({url:`${base}/${target}`});
    assert.equal(res.status, 502);
    assert.deepEqual(Object.keys(res.json), ['error']);
    assert.doesNotMatch(res.json.error, /private|fixture|127\.0\.0\.1/i);
    assert.deepEqual(calls.slice(n), [`/${target}/chat/completions`]);
  }
  const pending = request({url:base + '/stall'});
  await Promise.race([stalled, pending.then(r => assert.fail(`Stall ended early (HTTP ${r.status})`))]);
  assert.equal((await request()).status, 409);
  const timedOut = await pending;
  assert.equal(timedOut.status, 504);
  assert.match(timedOut.json.error, /timed out/i);
  assert.equal((await request()).status, 502); // Slot released; fresh error, not a conflict.
});

test('invalid and oversized input cannot alter saved preferences or disclose a key', async t => {
  const app = await sandbox(t);
  const config = { url: 'https://provider.invalid/v1', model: 'fixture/model' };
  const saved = await app.request('settings', { ...config, key: sessionKey });
  assert.equal(saved.status, 200);
  for (const body of [null, [], {}, { ...config, path: '/tmp/custom' }, { ...config, headers: {} },
    { ...config, env: 'MODEL_KEY' }, { ...config, reset: true }, { reset: false },
    { ...config, key: null }, { ...config, key: 'x\ny' }, { ...config, key: 'a'.repeat(4097) },
    { ...config, model: '' }, { ...config, model: 'x'.repeat(257) }, { ...config, model: sessionKey },
    ...['file:///tmp/model', 'http://provider.invalid', 'https://u:p@host.invalid/v1', 'https://host.invalid/v1?',
      'https://host.invalid/#', `https://host.invalid/${envKey}`, 'https://host.invalid/' + 'x'.repeat(2049)].map(url => ({ ...config, url }))]) {
    const rejected = await app.request('settings', body);
    assert.equal(rejected.status, 400);
    assert.deepEqual(Object.keys(rejected.json), ['error']);
  }
  assert.equal((await app.request('settings', config, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await app.request('settings', undefined, {}, '{broken')).status, 400);
  assert.equal((await app.request('settings', undefined, {}, ' '.repeat(65536))).status, 413);
  assert.equal((await app.request('settings', undefined, { 'transfer-encoding': 'chunked' }, ' '.repeat(65536))).status, 413);
  assert.deepEqual((await app.request()).json, saved.json);
  await app.start();
  assert.deepEqual((await app.request()).json, saved.json);
  const file=path.join(app.dir,'studio-settings.json');
  const record=JSON.parse(await fs.readFile(file,'utf8'));
  await fs.writeFile(file,JSON.stringify({...record,url:'https://other.invalid/v1'}));
  await app.start(); assert.deepEqual((await app.request()).json,view('','','none'));
});

test('local authority requires a real loopback socket, origin-form target and unambiguous Host', () => {
  const request = { url: '/api/studio/settings', socket: { localPort: 5177 }, headers: {host: 'localhost:5177'}, rawHeaders: ['Host', 'localhost:5177'] };
  for (const remoteAddress of [undefined, '192.0.2.10', '::ffff:192.0.2.10', '2001:db8::1']) {
    assert.equal(localSettingsRequest({ ...request, socket: { ...request.socket, remoteAddress } }), false);
  }
  request.socket.remoteAddress = '::ffff:127.0.0.1';
  assert.equal(localSettingsRequest(request), true);
  assert.equal(localSettingsRequest({ ...request, url: 'http://localhost:5177/api/studio/settings' }), false);
  assert.equal(localSettingsRequest({ ...request, rawHeaders: [...request.rawHeaders, 'Host', 'second.invalid'] }), false);
  assert.equal(localSettingsRequest({ ...request, headers: {host: '[::1]:5177', origin: 'http://[::1]:5177'},
    rawHeaders: ['Host', '[::1]:5177', 'Origin', 'http://[::1]:5177'], socket: { remoteAddress: '::1', localPort: 5177 } }), true);
});

test('only the exact original base can use the environment key, even when the environment supplies no model', async t => {
  const app = await sandbox(t);
  await app.start({ LUMATESS_MODEL: '' });
  const fields = { model: 'fixture-model', url: envUrl };
  assert.deepEqual((await app.request('settings', fields)).json, view(envUrl, fields.model, 'environment'));
  assert.ok(!(await fs.readFile(path.join(app.dir,'studio-settings.json'),'utf8')).includes(envKey));
  await app.start({ LUMATESS_MODEL: '' });
  assert.deepEqual((await app.request()).json, view(envUrl, fields.model, 'environment'));
  for (const url of [envUrl + '/', envUrl + '/v2', envUrl.replace(':1/', ':2/')]) {
    const result = await app.request('settings', { ...fields, url });
    assert.deepEqual(result.json, view(url, fields.model, 'none'));
    await app.start();
    assert.deepEqual((await app.request()).json, result.json);
  }
  const file = path.join(app.dir, 'studio-settings.json');
  await fs.writeFile(file, '{incomplete');
  await app.start();
  assert.deepEqual((await app.request('model')).json, { configured: false, model: null });
  assert.deepEqual((await app.request()).json, view('', '', 'none'));
  assert.deepEqual((await app.request('settings', {reset: true})).json, view(envUrl, 'env-model', 'environment'));
});
