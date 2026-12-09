import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
const path = new URL('../app/public/studio-settings.js',import.meta.url);
test('Test uses the unsaved form, filters replies, and invalidates old results', async t => {
  const {readFileSync} = await import('node:fs');
  const html = readFileSync(new URL('./fixtures/retired-model-settings.html', import.meta.url), 'utf8').split('<section id="settings"')[1].split('</section>')[0];
  assert.match(html, /<button type="button" id="provider-test">Test connection<\/button>/);
  const nodes = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([,id]) => [id, {value:'', checked:false, textContent:''}]));
  const root = {querySelector: sel => nodes[sel.slice(1)]};
  const form = nodes['model-settings-form'], button = nodes['provider-test'], output = nodes['provider-test-status'];
  form.reportValidity = () => true;
  const probes = []; let finish;
  const config = {url:'http://localhost:1/v1', model:'saved', hasKey:true, editable:true};
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'api/studio/settings' && !options.method) return Response.json(config);
    assert.equal(url,'api/studio/model/test'); assert.equal(options.method,'POST');
    probes.push(JSON.parse(options.body)); return new Promise(resolve => {finish = resolve;});
  });
  const {mountSettings} = await import(path);
  const panel = mountSettings(root, () => assert.fail('test must not change saved config'));
  await panel.show();
  nodes['provider-id'].value = 'draft'; nodes['provider-key'].value = 'fixture-only';
  const first = button.onclick(); await button.onclick();
  assert.deepEqual(probes,[{url:config.url,model:'draft',key:'fixture-only'}]);
  assert.equal(button.disabled,true);
  finish(Response.json({ok:true,content:'private-content'})); await first;
  assert.match(output.textContent,/success|succeeded/i); assert.doesNotMatch(output.textContent,/private|fixture/);
  assert.equal(nodes['provider-key'].value,'fixture-only');
  nodes['clear-key'].checked = true; nodes['clear-key'].onchange();
  assert.equal(output.textContent,''); assert.equal(nodes['provider-key'].disabled,true);
  const second = button.onclick(); assert.equal(probes.at(-1).key,'');
  nodes['provider-url'].value += '/other'; form.oninput();
  finish(Response.json({ok:true})); await second; assert.equal(output.textContent,'');
  const third = button.onclick(); finish(Response.json({error:'private-content fixture-only'},{status:502})); await third;
  assert.match(output.textContent,/failed/i); assert.doesNotMatch(output.textContent,/private|fixture/);
  const last = button.onclick(); panel.hide(); await panel.show();
  finish(Response.json({ok:true})); await last; assert.equal(output.textContent,'');
});

test('settings edits distinguish keeping, replacing and explicitly clearing a key', async () => {
  assert.ok(existsSync(path),'settings client exists');
  const {settingsPayload} = await import(path);
  const url='https://example.invalid/v1',model='test-model';
  assert.deepEqual(settingsPayload(` ${url} `,` ${model} `,'',false),{url,model});
  assert.deepEqual(settingsPayload(url,model,'fixture-only',false),{url,model,key:'fixture-only'});
  assert.deepEqual(settingsPayload(url,model,'',true),{url,model,key:''});
});
