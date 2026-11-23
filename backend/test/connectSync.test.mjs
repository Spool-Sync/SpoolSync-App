import { test } from 'node:test';
import assert from 'node:assert/strict';

import { invalid, findPrinter } from '../src/services/connectSync.js';

const ok = { connectId: 'd1', status: 'PRINTING', activeTool: 0, slots: [{ index: 0, spoolId: 's1' }, { index: 1, spoolId: null }] };

test('a well-formed printer passes, and each field is held to its shape', () => {
  assert.equal(invalid(ok), null);
  assert.match(invalid({ ...ok, connectId: '' }), /connectId/);
  assert.match(invalid({ ...ok, status: 'IDLE' }), /status/);
  assert.match(invalid({ ...ok, activeTool: 1.5 }), /activeTool/);
  assert.match(invalid({ ...ok, slots: [{ index: 16 }] }), /slot index/);
  assert.match(invalid({ ...ok, slots: 'x' }), /slots/);
});

test('only a Prusa Connect Local printer is found, by its Connect device id', async () => {
  let asked;
  const rows = [{ printerId: 'b', name: 'Valve', connectionDetails: { connectDeviceId: 'd9' } }];
  const db = { printer: { findMany: async (q) => { asked = q; return rows; } } };
  assert.equal((await findPrinter({ connectId: 'd9', serial: 'SN-1', name: 'Valve' }, db)).printerId, 'b');
  assert.deepEqual(asked.where, { type: 'prusa_connect_local' }, 'no other integration\'s printer is looked at');
  assert.equal(await findPrinter({ connectId: 'dx', name: 'Valve' }, db), null, 'a name alone matches nothing');
});
