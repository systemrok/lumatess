import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

// Inspect the shared call sites. Never load the wizard, enter credentials or start setup.
const source=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const desktop=source('app/public/setup-wizard.js');

test('Smart and AP share a separate, labelled Show password control on desktop',()=>{
  const form=desktop.slice(desktop.indexOf('function details(sender)'),desktop.indexOf('async function lifetime('));
  assert.ok(desktop.includes('details();') && desktop.includes('details(sender);'));
  assert.ok(form.includes("field('Wi-Fi password','password')"));
  assert.ok(form.includes("'Show password'"),'missing password visibility label');
  assert.ok(form.includes("toggle.type='checkbox'"));
  assert.ok(form.includes('passwordVisibility(password,toggle,controller.signal)'));
  assert.ok(form.includes("connectButton(token,label='Connect')") && form.includes("button(actions,label,event=>"));
  assert.ok(desktop.includes("for(const input of main.querySelectorAll('input'))input.value=''"));
});

test('visibility alone changes, with remasking on loss of focus, hiding and disposal',()=>{
  // No DOM, input value, storage, networking, wizard or application bootstrap.
  const fn=desktop.match(/^function passwordVisibility\([^]*?^\}/m)?.[0];
  assert.ok(fn,'missing isolated visibility control');
  const bind=runInNewContext(`(${fn})`);
  let focused=true;
  const doc=Object.assign(new EventTarget(),{defaultView:new EventTarget(),hidden:false,hasFocus:()=>focused});
  const field=Object.seal({ownerDocument:doc,type:'password',selectionStart:1,selectionEnd:3,
    selectionDirection:'backward',setSelectionRange(a,b,d){assert.deepEqual([a,b,d],[1,3,'backward']);}});
  const check=Object.assign(new EventTarget(),{checked:false});
  const controller=new AbortController();
  bind(field,check,controller.signal);
  function masked(){assert.equal(field.type,'password');assert.equal(check.checked,false);}
  function change(value){check.checked=value;check.dispatchEvent(new Event('change'));}
  function reveal(){change(true);assert.equal(field.type,'text');}
  masked();reveal();
  // A visible, focused notification is not a request to mask or reveal.
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.ok(check.checked);assert.equal(field.type,'text');
  change(false);masked();
  reveal();focused=false;doc.dispatchEvent(new Event('visibilitychange'));masked();
  change(true);masked();focused=true;doc.dispatchEvent(new Event('visibilitychange'));masked();
  reveal();doc.defaultView.dispatchEvent(new Event('blur'));masked();
  reveal();doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));masked();
  change(true);masked();doc.hidden=false;
  reveal();controller.abort();masked();change(true);assert.equal(field.type,'password');
});
test('both native Android methods use the same non-persistent, display-only toggle',()=>{
  const dir='platforms/android-test/src/local/lumatess/preview/';
  for(const method of ['Ap','Smart']){
    const ui=source(`${dir}${method}SetupActivity.java`);
    assert.ok(ui.includes('input("Wi-Fi password",true)'));
    assert.ok(ui.includes('button("Connect"'));
  }
  const ui=source(dir+'SetupScreen.java');
  assert.ok(ui.includes('if(password)addPasswordToggle(e);'),'missing native visibility control');
  const control=ui.slice(ui.indexOf('private void addPasswordToggle('),ui.indexOf('private void clearPassword('));
  assert.ok(control.includes('setText("Show password")'));
  assert.ok(control.includes('setSaveEnabled(false)') && control.includes('setSaveFromParentEnabled(false)'));
  assert.ok(control.includes('setFilterTouchesWhenObscured(true)'));
  assert.ok(control.includes('setTransformationMethod(show?null:PasswordTransformationMethod.getInstance())'));
  assert.ok(control.includes('getSelectionStart()') && control.includes('getSelectionEnd()') && control.includes('setSelection('));
  assert.doesNotMatch(control,/getText\(|setInputType\(|SetupLog|SharedPreferences|\.send\(|JavascriptInterface/);
  assert.match(ui,/onWindowFocusChanged\(boolean .*?\)\{[^}]*hidePassword\(\)/s);
  assert.match(ui,/void clearPassword\(\)\{\s*hidePassword\(\);/);
  assert.ok(ui.includes('passwordField.setText("")'));
  assert.match(ui,/void onPause\(\)\{\s*hidePassword\(\);\s*if\(drafting\(\) && !expectedPause\(\) && !isFinishing\(\)\)finish\(\);/);
  assert.ok(ui.includes('void finish(){clearDraft();super.finish();}'));
  assert.ok(ui.includes('forgetValues();clearPassword();'));
  assert.ok(source(dir+'ApSetupActivity.java').includes('boolean expectedPause(){return pendingCheck || checkRequested!=0;}'));
  for(const flag of ['TYPE_TEXT_VARIATION_PASSWORD','FLAG_SECURE','IME_FLAG_NO_PERSONALIZED_LEARNING',
    'IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS','IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS'])assert.ok(ui.includes(flag));
});
