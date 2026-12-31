import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Android restores WebView touch focus only after dismissing the native cover',()=>{
  const source=readFileSync(new URL('../platforms/android-test/src/local/lumatess/preview/StudioActivity.java',import.meta.url),'utf8');
  const done=source.split('private void done(){')[1].split('private void open(')[0];
  assert.ok(source.includes('web.setFocusable(false)'));
  assert.match(done,/removeView\(cover\)[\s\S]*web\.setFocusableInTouchMode\(true\)/);
  assert.doesNotMatch(done,/showSoftInput|requestFocus\(/);
});