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
test('the reported name replaces legacy nicknames and PATCH cannot create local overrides', async t => {
  const store = await fixture(t);
  await store('POST', {ipAddress:a, macAddress:mac, firmwareVersionLabel:'2.5'});
  await assert.rejects(store('PATCH', {ipAddress:a, name:'Shelf'}),{status:405});
  await store('POST', {ipAddress:b, macAddress:mac.toUpperCase(), name:'Reported'});
  await store('POST', {ipAddress:b, macAddress:mac, name:'Old name', customName:true});
  const rows = await store('GET');
  assert.deepEqual(rows.map(d=>[d.ipAddress,d.name,d.firmwareVersionLabel]), [[b,'Reported','2.5']]);
  await store('POST', {ipAddress:b, macAddress:'02:00:00:00:00:bb', name:'New cube'});
  assert.deepEqual((await store('GET')).map(d=>[d.name,d.customName,d.firmwareVersionLabel]), [['New cube',false,'unknown']]);
});
test('new devices append; a moving MAC keeps its slot, even at another saved IP', async t => {
  const store = await fixture(t), c = '192.0.2.13', d = '192.0.2.14';
  for (const [ipAddress, macAddress] of [[a,mac],[b,'02:00:00:00:00:bb'],[c,'02:00:00:00:00:cc'],[d,'']]) {
    await store('POST', {ipAddress, macAddress});
  }
  const ips = async () => (await store('GET')).map(row => row.ipAddress);
  assert.deepEqual(await ips(), [a,b,c,d]);
  await store('POST', {ipAddress:b, macAddress:'02:00:00:00:00:bb', name:'Shelf'});
  await store('POST', {ipAddress:d, macAddress:'02:00:00:00:00:bb'});
  assert.deepEqual(await ips(), [a,d,c]);
  assert.equal((await store('GET'))[1].name, 'Shelf');
  await store('POST', {ipAddress:d, macAddress:'02:00:00:00:00:dd'});
  assert.deepEqual(await ips(), [a,c,d]); // Different known MAC: new device, not the old occupant.
});
test('missing, zero and multicast MACs do not collapse distinct IPs', async t => {
  const store = await fixture(t);
  for (const macAddress of ['', '00:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff']) {
    for (const ipAddress of [a,b]) await store('POST', {ipAddress,macAddress});
    assert.equal((await store('GET')).length,2);
  }
});
