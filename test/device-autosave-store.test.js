import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createSavedStore} from '../app/src/rc-saved.js';

const a = '192.0.2.11', b = '192.0.2.12', mac = '02:00:00:00:00:aa';
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'device-store-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  return createSavedStore(dir);
}
test('autosave follows unicast MAC, keeping the server alias even with a stale client', async t => {
  const store = await fixture(t);
  await store('POST', {ipAddress:a, macAddress:mac, firmwareVersionLabel:'2.5'});
  await store('PATCH', {ipAddress:a, name:'Shelf'});
  await store('POST', {ipAddress:b, macAddress:mac.toUpperCase(), name:'Old name', customName:true});
  const rows = await store('GET');
  assert.deepEqual(rows.map(d=>[d.ipAddress,d.name,d.firmwareVersionLabel]), [[b,'Shelf','2.5']]);
  await store('POST', {ipAddress:b, macAddress:'02:00:00:00:00:bb', name:'New cube'});
  assert.deepEqual((await store('GET')).map(d=>[d.name,d.customName,d.firmwareVersionLabel]), [['New cube',false,'unknown']]);
});
test('missing, zero and multicast MACs do not collapse distinct IPs', async t => {
  const store = await fixture(t);
  for (const macAddress of ['', '00:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff']) {
    for (const ipAddress of [a,b]) await store('POST', {ipAddress,macAddress});
    assert.equal((await store('GET')).length,2);
  }
});
