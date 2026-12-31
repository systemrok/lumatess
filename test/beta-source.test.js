import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const text=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const pack='app/resources/mode-pack';
const repo='https://github.com/systemrok/lumatess';
const pkg=JSON.parse(text('package.json'));

test('Docker context includes the Logs modules by exact path, not a general public mount',()=>{
  const rules=text('.dockerignore').split(/\r?\n/);
  assert.ok(rules.includes('**'));
  for (const file of ['public/local-logs.js','public/mode-log-fields.js','public/hosted-logs.js','src/hosted-log.js','src/network-log.js']) {
    assert.ok(rules.includes('!app/'+file), file);
  }
});

test('Docker copies the pinned mode manifest and exactly its approved records',()=>{
  const {presets}=JSON.parse(text(pack+'/manifest.json'));
  assert.equal(presets.filter(p=>p.mode==='clock').length,7);
  assert.equal(presets.filter(p=>p.mode==='music' && (p.collection??'factory')==='factory').length,12);
  assert.deepEqual(presets.filter(p=>p.mode==='music' && p.collection==='new').map(p=>p.slug),['sound-terrain','shockwave']);
  const rules=text('.dockerignore').trim().split(/\r?\n/);
  const cutoff=rules.indexOf(pack+'/**');assert.notEqual(cutoff,-1);
  assert.deepEqual(rules.slice(cutoff+1).filter(r=>r.startsWith('!'+pack+'/')).sort(),
    ['!'+pack+'/manifest.json',...presets.map(p=>`!${pack}/records/${p.id}/binaryByte.stored`)].sort());
  assert.ok(text('deploy/Dockerfile').split(/\r?\n/).includes(`COPY ${pack}/ ./${pack}/`));
});

test('download guidance uses the stable release page and the shell matches the lockfile',()=>{
  const v=pkg.version, tag='v'+v, readme=text('README.md'), shell=text('app/public/studio.html');
  const lock=JSON.parse(text('package-lock.json'));
  assert.equal(lock.version,v);assert.equal(lock.packages[''].version,v);
  assert.ok(shell.includes(`>${tag}</span>`));assert.ok(shell.includes(`href="${repo}"`));
  assert.ok(text('platforms/desktop/main.cjs').includes(`'${repo}'`));
  for(const doc of [readme,text('.github/docs/node-setup.md')]) {
    assert.ok(doc.includes(`[Lumatess Releases](${repo}/releases)`));
    assert.ok(!doc.includes(`${repo}/releases/download/`) && !doc.includes(`${repo}/archive/refs/tags/`));
  }
  assert.ok(readme.includes('## Builds and downloads') && readme.includes('href="#builds-and-downloads"'));
  for(const note of ['firewall permission','Open Anyway','Location Services for wi-fi access','network and location permissions needed for wi-fi']) assert.ok(readme.includes(note),note);
  assert.ok(text('SETUP.md').includes('Standalone Android offers AP setup and experimental Smart setup.'));
  assert.ok(readme.includes('src=".github/docs/lumatess-header.png"'));
  assert.ok(readFileSync(new URL('../.github/docs/lumatess-header.png',import.meta.url)).length > 0);
  assert.doesNotMatch(readme,/has no Weather mode/i);
});
