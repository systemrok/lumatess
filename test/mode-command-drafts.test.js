import test from 'node:test';
import assert from 'node:assert/strict';
import * as wire from '../app/src/tittle-protocol.js';
// Synthetic records; an encoder fixture is not a selectable device asset.
const record={id:0x01020304,version:7};
const local={year:2028,month:2,day:29,hour:23,minute:58,second:59};
test('offline clock draft preserves client-local calendar, record and brightness',()=>{
  assert.equal(wire.createClockModePacket(record,44,local).toString('hex'),'34173a3b010203042c071c021d00000000000d0a');
  for (const invalid of [{...local,day:30},{...local,month:0},{...local,second:60},{...local,year:1999}]) assert.throws(()=>wire.createClockModePacket(record,44,invalid));
  assert.throws(()=>wire.createClockModePacket({...record,version:256},44,local));
});
