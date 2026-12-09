import { Readable } from 'node:stream';
import {compileDesign, DESIGN_PROMPT, PLAN_SCHEMA} from './shape-plan.js';
import {buildScene} from './studio-build.js';
import { SCENE_GUIDE, STARTER_SOURCE, parseScene } from '../public/scene-engine.js';

import { environmentConfig, validModel } from './studio-settings.js';

export function modelStatus(config = environmentConfig()) {
  return { configured: config !== null, model: config?.model ?? null };
}

const MAX_PROMPT = 8 * 1024;
const MAX_SOURCE = 64 * 1024;
const MAX_REQUEST = 128 * 1024;
const MAX_RESPONSE = 256 * 1024;
const GENERATION_TIMEOUT_MS = 180_000;
const PROGRAM_GUIDE=`Author an editable procedural light program for an 8x8x8 Tittle, not JSON or a list of poses. Return only complete source. Keep comments explaining visible motion and editable parameters on separate # lines. Format example for an unrelated sweeping diagonal:
title Sweep
loop 32
tick 95
# Each of the eight lights moves along X; divide time by 4 to slow the sweep.
plot #FF7733 x=t/4 y=i z=i

Use title, loop (1..1024 phases), tick (preview ms) exactly once. Each plot draws eight simultaneous lights, i=0..7. t is the integer phase. Each line is plot #RRGGBB x=EXPR y=EXPR z=EXPR. Y is vertical; set y=i to span the Tittle. Up to eight plot lines; choose distinct bright colors if multiple strands. Expressions use only decimal constants, i, t, parentheses, + - * / % (unsigned 16-bit, integer division), rimx(angle) and rimz(angle) for coordinates on an eight-position horizontal circle. No let/variables, extra functions, paths, tables, or code fences. Repeat a shared expression where needed. Each axis wraps modulo eight. A ring angle is in eighth-turns; include initial angular offsets to form a silhouette. Keep visible rotational speeds slow enough to distinguish direction (at most one eighth-turn per phase), and choose a loop length that returns every height to its starting position. For a revision, preserve unrelated manual edits.`;

function boundedText(value, limit) {
  return typeof value === 'string' && value.length <= limit && Buffer.byteLength(value) <= limit;
}

async function readProviderJson(response, limit, signal) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    throw new Error('Invalid response');
  }
  const chunks = [];
  let total = 0;
  // Bind the body reader itself: a fetch deadline must also interrupt stalled bodies.
  for await (const chunk of Readable.fromWeb(response.body, { signal })) {
    total += chunk.byteLength;
    if (total > limit) throw new Error('Oversized response');
    chunks.push(chunk);
  }
  const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total));
  return JSON.parse(json);
}

// Only locally constructed diagnostics cross the API boundary. Never expose provider
// error bodies, model-generated tokens, prompts, scene text or credential values.
export class RevisionError extends Error {
  constructor(message,status=422){super(message);this.status=status;}
}
function sceneError(err) {
  const m=/^Line (\d+): (.*)$/s.exec(err.message);
  if(m){
    const reason=m[2].startsWith('unknown command:')?'unknown command. Use title, loop, tick, point, fall or path.':
      /^(?:(?:point|fall|path|loop|tick) needs \d+ arguments|(?:coordinate|RGB channel|hold|offset|tick|loop) must be a decimal integer \d+\.\.\d+|each waypoint needs x,y,z|duplicate (?:title|tick|loop))$/.test(m[2])?m[2]+'.':'invalid scene syntax.';
    return new RevisionError(`Model returned invalid scene source on line ${m[1]}: ${reason}`);
  }
  const safe=/^(Missing (?:title|loop|tick) directive|Scene needs at least one drawing command)$/.test(err.message)?err.message:'Scene is not valid';
  return new RevisionError(`Model returned invalid scene source: ${safe}.`);
}
function providerError(status) {
  const hint=({400:'Check the model and its Chat Completions support.',401:'Check the saved API key.',403:'Check model access for this API key.',404:'Check the API base URL and model ID.',429:'Check rate limits and available quota.'})[status] || (status>=500?'Try again later.':'Check the provider settings.');
  return new RevisionError(`Model provider returned HTTP ${status}. ${hint}`,502);
}

async function readCompletion(response, limit = MAX_RESPONSE, signal) {
  const data = await readProviderJson(response,limit,signal);
  const choice = data.choices?.[0];
  const message = choice?.message;
  if (choice?.finish_reason==='length') throw new RevisionError('Model reached its output limit before finishing. Try a shorter or simpler animation.');
  if (choice?.finish_reason==='content_filter' || message?.refusal) throw new RevisionError('Model declined this revision. Try a different description.');
  if (!data.error && typeof message?.reasoning_content === 'string' && message.reasoning_content.trim() &&
      (message.content == null || (typeof message.content === 'string' && !message.content.trim())))
    throw new RevisionError('Model returned reasoning but no animation source. Lower the reasoning effort in your model server or choose a non-reasoning model.');
  if (data.error || !message || (choice.finish_reason != null && choice.finish_reason !== 'stop') ||
      (message.role != null && message.role !== 'assistant') || message.refusal ||
      (message.tool_calls != null && !(Array.isArray(message.tool_calls) && message.tool_calls.length === 0)) || message.function_call ||
      !boundedText(message.content, MAX_SOURCE) || !message.content.trim()) throw new Error('Invalid completion');
  return message.content;
}

function postCompletion(config, body, signal) {
  const headers = { 'content-type': 'application/json' };
  if (config.key) headers.authorization = `Bearer ${config.key}`;
  const url = new URL(config.url);
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
  return fetch(url, { method: 'POST', headers, body, redirect: 'error', signal });
}

export class ModelTestError extends Error {
  constructor(timedOut) {
    super(timedOut ? 'Model test timed out.' : 'Model test failed. Check the URL, model ID and API key.');
    this.status = timedOut ? 504 : 502;
  }
}

export async function listModels(config) {
  const signal=AbortSignal.timeout(10_000);
  const url=new URL(config.url);url.pathname=url.pathname.replace(/\/+$/,'')+'/models';
  let response;
  try {
    const headers={accept:'application/json'};
    if(config.key) headers.authorization=`Bearer ${config.key}`;
    response=await fetch(url,{method:'GET',headers,redirect:'error',signal});
    const body=await readProviderJson(response,1024*1024,signal);
    if(body?.error || !Array.isArray(body?.data) || body.data.length>8192) throw Error();
    const ids=body.data.map(row=>row?.id).filter(id=>validModel(id) && !(config.key && id.includes(config.key)));
    return {models:[...new Set(ids)].sort()};
  } catch {
    if(response?.body && !response.body.locked) response.body.cancel().catch(()=>{});
    const err=new Error(signal.aborted?'Model lookup timed out.':'Could not list models. Check the URL and key, or enter a model ID manually.');
    err.status=signal.aborted?504:502;throw err;
  }
}

export async function testModel(config) {
  const signal = AbortSignal.timeout(10_000);
  const body = JSON.stringify({ model: config.model, stream: false, max_tokens: 128,
    messages: [{ role: 'user', content: 'Reply OK.' }] });
  let response;
  try {
    response = await postCompletion(config, body, signal);
    await readCompletion(response, 16 * 1024, signal);
    return { ok: true };
  } catch {
    if (response?.body && !response.body.locked) response.body.cancel().catch(() => {});
    throw new ModelTestError(signal.aborted);
  }
}

export async function reviseScene(input, config = environmentConfig()) {
  if (!config) throw new Error('Model is not configured.');
  const { prompt, source } = input ?? {};
  if (!boundedText(prompt, MAX_PROMPT) || !prompt.trim() || !boundedText(source, MAX_SOURCE)) {
    throw new Error('Invalid model input: expected a short prompt and scene text.');
  }
  const creating=!source.trim();
  const program=creating ? process.env.LUMATESS_PROGRAM_CREATE==='1' : /^\s*plot\s/m.test(source);
  const authorInput=creating?prompt:`Requested change:\n${prompt}\n\nCurrent manual scene:\n${source}`;
  const body = JSON.stringify({
    model: config.model,
    stream: false,
    ...(creating && !program ? {response_format:{type:'json_schema',json_schema:{name:'cube_design',strict:true,schema:PLAN_SCHEMA}}} : {}),
    messages: program ? [{role:'system',content:PROGRAM_GUIDE},{role:'user',content:authorInput}] : creating ? [
      {role:'system',content:DESIGN_PROMPT},
      {role:'user',content:prompt},
    ] : [
      { role: 'system', content: `Revise the current scene using the guide. Preserve unrelated manual edits and their comments. Annotate each effect in its own # comment block: explain what the viewer sees, coordinate and timing units, draw order, and how edits affect the loop. Return only the complete scene source, without Markdown or explanations.\n\nScene guide:\n${SCENE_GUIDE}\n\nAnnotated starter example:\n${STARTER_SOURCE}` },
      { role: 'user', content: `Requested change:\n${prompt}\n\nCurrent manual scene:\n${source}` },
    ],
  });
  if (Buffer.byteLength(body) > MAX_REQUEST) throw new Error('Model input is too large.');

  const signal = AbortSignal.timeout(GENERATION_TIMEOUT_MS);
  let response;
  try {
    const native=(creating || program) && !config.key && config.url===process.env.LUMATESS_LMSTUDIO_PLAN_BASE &&
      config.model===process.env.LUMATESS_LMSTUDIO_PLAN_MODEL && new URL(config.url).pathname==='/v1';
    response = native ? await fetch(new URL('/api/v1/chat',config.url),{method:'POST',redirect:'error',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({model:config.model,input:authorInput,stream:false,store:false,integrations:[],reasoning:'off',
        system_prompt:program?PROGRAM_GUIDE:DESIGN_PROMPT+'\nReturn JSON only. Example: {"title":"Copper tide","tick":125,"layers":[{"shape":"ring","motion":"rise","height":8,"colors":["#e98725"]}]}.\nJSON Schema: '+JSON.stringify(PLAN_SCHEMA)})}) : await postCompletion(config, body, signal);
    if (!response.ok) throw providerError(response.status);
    let revised;
    if(native){
      const data=await readProviderJson(response,MAX_RESPONSE,signal);
      if(data.error||!Array.isArray(data.output)||data.output.length!==1||data.output[0]?.type!=='message'||!boundedText(data.output[0].content,MAX_SOURCE)) throw new RevisionError('LM Studio returned no usable shape design.');
      revised=data.output[0].content;
    }else revised=await readCompletion(response, MAX_RESPONSE, signal);
    if (config.key && revised.includes(config.key)) throw new Error('Invalid completion');
    if(creating && !program) {
      const jsonFence=/^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(revised.trim());
      let plan;try {plan=JSON.parse(jsonFence ? jsonFence[1] : revised);} catch {throw new RevisionError('Model did not return a JSON shape design. No scene was applied.');}
      try {return {source:compileDesign(plan)};} catch {throw new RevisionError('Model design does not fit the supported shapes, motions, colors or native size. No scene was applied.');}
    }
    // Strip only one complete outer Markdown fence, never prose, multiple blocks or invalid instructions.
    const fence=/^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(revised.trim());
    const result=fence && !/^\s*```/m.test(fence[1]) ? fence[1] : revised;
    try { parseScene(result); } catch(err) { throw sceneError(err); }
    if(program){
      if(!/^\s*plot\s/m.test(result))throw new RevisionError('Model returned poses instead of a motion program.');
      buildScene(result);
    }
    return { source: result };
  } catch (err) {
    // Discard unread bodies, including provider diagnostics; never expose their text or URL.
    if (response?.body && !response.body.locked) response.body.cancel().catch(() => {});
    if(signal.aborted) throw new RevisionError(`Model request timed out after ${GENERATION_TIMEOUT_MS / 1000} seconds without a completed animation. Try a lower reasoning effort or a faster model. No retry was sent.`,504);
    if(err instanceof RevisionError) throw err;
    if(!response) throw new RevisionError('Could not reach the model provider. Check connectivity and the API base URL.',502);
    throw new RevisionError('Model did not return a usable text completion. Check that the selected model supports Chat Completions.',502);
  }
}
