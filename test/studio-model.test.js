import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { modelStatus, reviseScene } from '../app/src/studio-model.js';

async function loopbackFixture(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function completion(content) {
  return JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] });
}

test('loopback HTTP fixture: fixed chat route receives guide, starter and manual edits; returns source only', async t => {
  const { SCENE_GUIDE, STARTER_SOURCE } = await import('../app/public/scene-engine.js');
  const requests = [];
  const revised = `${STARTER_SOURCE}\n# Fixture provider revision\npoint 1 1 1 2 3 4`;
  const origin = await loopbackFixture(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, method: req.method, auth: req.headers.authorization, body: JSON.parse(body) });
    res.setHeader('Content-Type', 'application/json');
    res.end(completion(revised));
  });
  const prompt = 'Brighten the last frame';
  const source = `${STARTER_SOURCE}\n# Unsaved fixture edit\npoint 1 1 1 2 2 2`;
  for (const key of ['fixture-only', undefined]) {
    fixtureConfig(origin + '/v1/', key);
    const result = await reviseScene({ prompt, source, url: origin + '/unexpected', model: 'client-override', key: 'client-override' });
    assert.deepEqual(result, { source: revised });
    const { path, method, auth, body } = requests.at(-1);
    assert.equal(path, '/v1/chat/completions');
    assert.equal(method, 'POST');
    assert.equal(auth, key ? `Bearer ${key}` : undefined);
    assert.equal(body.model, 'fixture-model');
    assert.equal(body.tools, undefined);
    assert.equal(body.functions, undefined);
    assert.ok(!JSON.stringify(body).includes('fixture-only'));
    const system = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    assert.ok(system.includes(SCENE_GUIDE) && system.includes(STARTER_SOURCE));
    const user = body.messages.filter(m => m.role === 'user').map(m => m.content).join('\n');
    assert.ok(user.includes(source) && user.includes(prompt));
  }
});

test('Create requests a constrained plan and returns a buildable, rotating full-height double helix',async t=>{
  const layer={shape:'helix',motion:'clockwise',height:8,turns:1,colors:['#ff0000','#0000ff']};
  const plan={title:'Double helix',tick:125,layers:[layer]};let sent,reply=plan,calls=0;
  const origin=await loopbackFixture(t,async(req,res)=>{let body='';for await(const part of req)body+=part;sent=JSON.parse(body);calls++;res.end(completion(JSON.stringify(reply)));});
  fixtureConfig(origin);
  const create=()=>reviseScene({prompt:'blue and red spiral',source:''});
  const {source}=await create();assert.equal(sent.response_format.type,'json_schema');
  assert.equal(sent.messages[1].content,'blue and red spiral');
  const {parseScene,renderPage}=await import('../app/public/scene-engine.js');
  const {buildScene}=await import('../app/src/studio-build.js');const scene=parseScene(source);
  assert.ok(buildScene(source).length<=4096);assert.equal(scene.tick,125);
  const frames=Array.from({length:scene.loop},(_,i)=>renderPage(scene,i));
  assert.equal(new Set(frames.map(f=>Buffer.from(f).toString('hex'))).size,8);
  for(const f of frames) for(let y=0;y<8;y++) {
    const colors=[];for(let x=0;x<8;x++)for(let z=0;z<8;z++) {const i=3*(x+8*(7-y)+64*z);if(f[i]||f[i+1]||f[i+2])colors.push(Array.from(f.slice(i,i+3)).join(','));}
    assert.deepEqual(colors.sort(),['0,0,255','255,0,0']);
  }
  for(const bad of [{...plan,title:'a\npoint 0 0 0 1 1 1'},{...plan,layers:[]},{...plan,layers:[{...layer,turns:99}]},{...plan,layers:[{...layer,motion:'rise'}]},{...plan,layers:[{...layer,coords:[0,0,0]}]},{...plan,layers:[{...layer,colors:['ff0000']}]}]) {
    const n=calls;reply=bad;await assert.rejects(create(),err=>err.status===422);assert.equal(calls,n+1);
  }
});

test('opted-in LM Studio Create sends a keyless non-stored native plan request with thinking off',async t=>{
  const calls=[];const plan={title:'Tide',tick:100,layers:[{shape:'wave',height:6,motion:'forward',colors:['#125fff']},{shape:'ring',height:4,motion:'fall',colors:['#ff6600']}]};
  const origin=await loopbackFixture(t,async(req,res)=>{let text='';for await(const c of req)text+=c;calls.push({url:req.url,body:JSON.parse(text),auth:req.headers.authorization});res.end(req.url==='/api/v1/chat'?JSON.stringify({output:[{type:'message',content:'```json\n'+JSON.stringify(plan)+'\n```'}]}):completion(JSON.stringify(plan)));});
  const url=origin+'/v1';fixtureConfig(url);process.env.LUMATESS_LMSTUDIO_PLAN_BASE=url;process.env.LUMATESS_LMSTUDIO_PLAN_MODEL='fixture-model';
  t.after(()=>{delete process.env.LUMATESS_LMSTUDIO_PLAN_BASE;delete process.env.LUMATESS_LMSTUDIO_PLAN_MODEL;});
  const create=config=>reviseScene({prompt:'waves with a falling ring',source:''},config);
  const {source}=await create({url,model:'fixture-model',key:''});assert.match(source,/# wave/);assert.match(source,/# ring/);
  const first=calls[0];assert.equal(first.url,'/api/v1/chat');assert.equal(first.auth,undefined);assert.equal(first.body.reasoning,'off');assert.equal(first.body.store,false);assert.deepEqual(first.body.integrations,[]);assert.match(first.body.system_prompt,/clockwise/);
  for(const config of [{url,model:'other',key:''},{url,model:'fixture-model',key:'fixture-key'},{url:url+'/tenant',model:'fixture-model',key:''}])await create(config);
  assert.deepEqual(calls.slice(1).map(c=>c.url),['/v1/chat/completions','/v1/chat/completions','/v1/tenant/chat/completions']);
});

test('opt-in Create returns model-authored program source and rejects waypoint substitutes',async t=>{
  const program='title Column march\nloop 32\ntick 120\nplot #1070ff x=t/4 y=i z=i';let content=program;const calls=[];
  const origin=await loopbackFixture(t,async(req,res)=>{let data='';for await(const part of req)data+=part;calls.push(JSON.parse(data));res.end(completion(content));});fixtureConfig(origin);
  const prior=process.env.LUMATESS_PROGRAM_CREATE;process.env.LUMATESS_PROGRAM_CREATE='1';t.after(()=>{if(prior===undefined)delete process.env.LUMATESS_PROGRAM_CREATE;else process.env.LUMATESS_PROGRAM_CREATE=prior;});
  assert.equal((await reviseScene({prompt:'march',source:''})).source,program);assert.equal(calls[0].response_format,undefined);
  assert.equal((await reviseScene({prompt:'keep the color',source:program})).source,program);assert.match(calls[1].messages[0].content,/rimx/);
  content='title Baked\nloop 2\ntick 100\npath 1 0 34 50 66 0,0,0;1,0,0';await assert.rejects(reviseScene({prompt:'march',source:''}),e=>e.status===422);
});

const validRequest = { prompt: 'Change the colors', source: 'title fixture' };

test('loopback HTTP fixture: malformed or oversized author input never reaches provider', async t => {
  let calls = 0;
  const origin = await loopbackFixture(t, (_req, res) => { calls++; res.end('{}'); });
  fixtureConfig(origin + '/v1');
  for (const input of [null, {}, { ...validRequest, prompt: '   ' }, { ...validRequest, source: 42 },
    { ...validRequest, prompt: '界'.repeat(8192) }, { ...validRequest, source: 'x'.repeat(256 * 1024) },
    { ...validRequest, source: '\u0001'.repeat(32 * 1024) }]) { // JSON escaping expands the wire body.
    await assert.rejects(reviseScene(input), /input/i);
  }
  assert.equal(calls, 0);
});

test('loopback HTTP fixture: rejects provider failures, invalid scenes and non-text completions without exposing details', async t => {
  const { STARTER_SOURCE } = await import('../app/public/scene-engine.js');
  let status, body;
  const origin = await loopbackFixture(t, (_req, res) => { res.writeHead(status); res.end(body); });
  fixtureConfig(origin + '/v1', 'fixture-only');
  for ([status, body] of [
    [401, 'private-fixture-diagnostic'], [503, completion(STARTER_SOURCE)], [200, '{private-fixture-diagnostic'],
    [200, completion('unknown-private-fixture-command')], [200, completion(null)],
    [200, completion(`${STARTER_SOURCE}\n# fixture-only`)],
    [200, JSON.stringify({ choices: [{ message: { content: STARTER_SOURCE, tool_calls: [{}] } }] })],
    [200, JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: STARTER_SOURCE } }] })],
  ]) {
    await assert.rejects(reviseScene(validRequest), err => {
      assert.match(err.message, /model/i);
      assert.doesNotMatch(err.message, /fixture|127\.0\.0\.1|authorization/i);
      assert.equal(err.cause, undefined);
      return true;
    });
  }
});

test('loopback HTTP fixture: redirects never forward authorization or scene data', async t => {
  let forwarded = 0;
  const other = await loopbackFixture(t, (_req, res) => { forwarded++; res.end('{}'); });
  const origin = await loopbackFixture(t, (_req, res) => { res.writeHead(307, { location: other }); res.end(); });
  fixtureConfig(origin, 'fixture-only');
  await assert.rejects(reviseScene(validRequest), /model/i);
  assert.equal(forwarded, 0);
});

test('loopback HTTP fixture: enforces response byte cap before chunked JSON ends', async t => {
  const { STARTER_SOURCE } = await import('../app/public/scene-engine.js');
  const origin = await loopbackFixture(t, (_req, res) => {
    res.write(completion(STARTER_SOURCE));
    res.write(' '.repeat(512 * 1024)); // Valid trailing JSON whitespace, no Content-Length.
    const fallback = setTimeout(() => res.end(), 1500);
    res.once('close', () => clearTimeout(fallback));
  });
  fixtureConfig(origin);
  await assert.rejects(reviseScene(validRequest), /model/i);
});

test('loopback HTTP fixture: deadline covers stalled response body, not just headers', async t => {
  // Accelerate only the deadline clock; the transfer and abort are real HTTP.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines = [];
  t.mock.method(AbortSignal, 'timeout', ms => { deadlines.push(ms); return timeout(250); });
  let sent = false;
  const origin = await loopbackFixture(t, (_req, res) => {
    sent = true;
    res.write('{');
    const fallback = setTimeout(() => res.end('}'), 1500);
    res.once('close', () => clearTimeout(fallback));
  });
  fixtureConfig(origin);
  await assert.rejects(reviseScene(validRequest), /timed out/i);
  assert.equal(sent, true);
  assert.ok(deadlines.includes(180_000), 'generation gets three minutes, including the response body');
});

test('reasoning alone is not scene source and never triggers an automatic retry', async t => {
  let calls=0;
  const origin=await loopbackFixture(t,(_req,res)=>{calls++;res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'',reasoning_content:'private fixture reasoning'}}]}));});
  fixtureConfig(origin);
  await assert.rejects(reviseScene({prompt:'blue and red spiral',source:''}), err=>{
    assert.match(err.message,/reasoning.*no animation source/i);assert.doesNotMatch(err.message,/private fixture/);return true;
  });
  assert.equal(calls,1);
});

// Never inherit an operator's model endpoint or key in a fixture process.
function fixtureConfig(url, key) {
  for (const name of ['LUMATESS_MODEL_URL', 'LUMATESS_MODEL', 'LUMATESS_MODEL_KEY']) delete process.env[name];
  if (url !== undefined) process.env.LUMATESS_MODEL_URL = url;
  process.env.LUMATESS_MODEL = 'fixture-model';
  if (key !== undefined) process.env.LUMATESS_MODEL_KEY = key;
}

test('config fixture: status reports only a usable model name', () => {
  fixtureConfig();
  assert.deepEqual(modelStatus(), { configured: false, model: null });
  fixtureConfig('http://127.0.0.1:1234/v1', 'fixture-only');
  assert.deepEqual(modelStatus(), { configured: true, model: 'fixture-model' });
  for (const url of ['example.invalid', 'ftp://localhost/v1', 'http://name:password@localhost/v1',
    'https://example.invalid/v1?token=x', 'http://localhost/v1#foo', 'http://example.invalid/v1']) {
    fixtureConfig(url);
    assert.deepEqual(modelStatus(), { configured: false, model: null });
  }
  fixtureConfig('https://example.invalid/v1');
  assert.equal(modelStatus().configured, true);
  delete process.env.LUMATESS_MODEL;
  assert.deepEqual(modelStatus(), { configured: false, model: null });
});
