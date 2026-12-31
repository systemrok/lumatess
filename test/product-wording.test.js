import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// App-authored text only: inventory records can have arbitrary owner-assigned names.
const obsolete = /\bcubes?\b/i;
const read = name => readFile(new URL('../'+name, import.meta.url),'utf8');
test('setup copy, edition guides, and gallery metadata use the product name', async()=>{
  const native='platforms/android-test/src/local/lumatess/preview/';
  for(const path of ['app/public/setup-wizard.js', 'app/public/platform-guide-content.js',
    'docs/platform-help.md','platforms/android-test/studio/setup-help.html',
    ...['ApSetupActivity.java','ApProvision.java','ApNetworkCheck.java','SmartSetupActivity.java','SmartProvision.java'].map(n=>native+n),
    'app/resources/factory-pack/manifest.json','app/resources/originals/manifest.json']){
    assert.doesNotMatch(await read(path),obsolete,path);
  }
  const w=await read('app/public/setup-wizard.js');
  assert.ok(w.includes('Set up a new Tittle') && w.includes('We couldn’t verify your Tittle on your home network.'));
  assert.ok(w.includes('Setup complete') && w.includes('Your Tittle didn’t confirm the final step.'));
});