import { test } from 'node:test';
import assert from 'node:assert/strict';

import { invalid, findPrinter, state, changedAfter } from '../src/services/connectSync.js';

const ok = { connectId: 'd1', status: 'PRINTING', activeTool: 0, slots: [{ index: 0, spoolId: 's1' }, { index: 1, spoolId: null }] };

test('a well-formed printer passes, and each field is held to its shape', () => {
  assert.equal(invalid(ok), null);
  assert.equal(invalid({ ...ok, reportedAt: '2026-11-23T10:00:00.000Z' }), null);
  assert.match(invalid({ ...ok, connectId: '' }), /connectId/);
  assert.match(invalid({ ...ok, status: 'IDLE' }), /status/);
  assert.match(invalid({ ...ok, activeTool: 1.5 }), /activeTool/);
  assert.match(invalid({ ...ok, reportedAt: 'yesterday' }), /reportedAt/);
  assert.match(invalid({ ...ok, slots: [{ index: 16 }] }), /slot index/);
  assert.match(invalid({ ...ok, slots: 'x' }), /slots/);
});

test('a slot changed after the module\'s snapshot is not undone by its report', () => {
  const at = (s) => new Date(s);
  assert.equal(changedAfter(at('2026-11-23T10:00:01Z'), '2026-11-23T10:00:00Z'), true);
  assert.equal(changedAfter(at('2026-11-23T10:00:00Z'), '2026-11-23T10:00:00Z'), false);
  assert.equal(changedAfter(at('2026-11-23T09:59:59Z'), '2026-11-23T10:00:00Z'), false);
  assert.equal(changedAfter(at('2026-11-23T10:00:01Z'), null), false, 'no snapshot: nothing is newer');
});

test('the state is the slots of the Connect printers and the spools on them', async () => {
  const at = new Date('2026-11-23T10:00:00.000Z');
  const db = {
    printer: {
      findMany: async (q) => {
        assert.deepEqual(q.where, { type: 'prusa_connect_local' }, 'no other integration\'s printer is read');
        return [{
          printerId: 'p1', name: 'Valve', connectionDetails: { connectDeviceId: 'd1' },
          spoolHolders: [
            { slotIndex: 0, associatedSpoolId: 's1', updatedAt: at },
            { slotIndex: 1, associatedSpoolId: null, updatedAt: at },
          ],
        }, {
          printerId: 'p2', name: 'No Connect id', connectionDetails: {}, spoolHolders: [],
        }];
      },
    },
    spool: {
      findMany: async (q) => {
        assert.deepEqual(q.where, { spoolId: { in: ['s1'] } });
        return [{ spoolId: 's1', filamentTypeId: 'ft1', currentWeight_g: 812.5,
          status: 'ACTIVE', archivedAt: null, updatedAt: at }];
      },
    },
  };

  const s = await state(db);
  assert.match(s.generatedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(s.printers.length, 1, 'a printer with no Connect device id is left out');
  assert.deepEqual(s.printers[0].slots.map((x) => [x.index, x.spoolId]), [[0, 's1'], [1, null]]);
  assert.equal(s.printers[0].slots[0].updatedAt, at.toISOString());
  assert.deepEqual(s.spools, [{
    spoolId: 's1', filamentTypeId: 'ft1', currentWeight_g: 812.5,
    status: 'ACTIVE', archivedAt: null, updatedAt: at.toISOString(),
  }]);
});

test('only a Prusa Connect Local printer is found, by its Connect device id', async () => {
  let asked;
  const rows = [{ printerId: 'b', name: 'Valve', connectionDetails: { connectDeviceId: 'd9' } }];
  const db = { printer: { findMany: async (q) => { asked = q; return rows; } } };
  assert.equal((await findPrinter({ connectId: 'd9', serial: 'SN-1', name: 'Valve' }, db)).printerId, 'b');
  assert.deepEqual(asked.where, { type: 'prusa_connect_local' }, 'no other integration\'s printer is looked at');
  assert.equal(await findPrinter({ connectId: 'dx', name: 'Valve' }, db), null, 'a name alone matches nothing');
});
