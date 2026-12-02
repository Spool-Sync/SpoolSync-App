import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  pushedIsNewer, filamentTypeKey, matchFilamentType, matchSpool, newReadings, validatePayload, ImportError,
} from '../src/services/inventoryImportService.js';

const FT = '11111111-1111-4111-8111-111111111111';
const SP = '22222222-2222-4222-8222-222222222222';

test('the later updatedAt wins; ties and undated pushes keep the server', () => {
  assert.equal(pushedIsNewer('2026-12-02T10:00:00Z', '2026-12-01T10:00:00Z'), true);
  assert.equal(pushedIsNewer('2026-12-01T10:00:00Z', '2026-12-02T10:00:00Z'), false);
  assert.equal(pushedIsNewer('2026-12-01T10:00:00Z', new Date('2026-12-01T10:00:00Z')), false);
  assert.equal(pushedIsNewer(null, '2026-12-01T10:00:00Z'), false);
  assert.equal(pushedIsNewer('2026-12-01T10:00:00Z', null), true);
});

test('a filament type matches by OPT uuid, then id, then brand/name/material/colour', () => {
  const byOpt = { filamentTypeId: 'a', optMaterialUuid: '33333333-3333-4333-8333-333333333333' };
  const byId = { filamentTypeId: FT };
  const byKey = { filamentTypeId: 'c', brand: 'Prusament', name: 'Galaxy Black', material: 'PLA', color: null };
  const index = {
    byOpt: new Map([[byOpt.optMaterialUuid, byOpt]]),
    byId: new Map([[FT, byId]]),
    byKey: new Map([[filamentTypeKey(byKey), byKey]]),
  };
  assert.equal(matchFilamentType({ optMaterialUuid: '33333333-3333-4333-8333-333333333333', filamentTypeId: FT }, index), byOpt);
  assert.equal(matchFilamentType({ filamentTypeId: FT }, index), byId);
  assert.equal(matchFilamentType({ brand: ' prusament', name: 'GALAXY BLACK', material: 'pla' }, index), byKey);
  assert.equal(matchFilamentType({ brand: 'Other', name: 'X', material: 'PLA' }, index), null);
});

test('a spool matches by id, then NFC tag, then instance uuid, and only once', () => {
  const a = { spoolId: SP };
  const b = { spoolId: 'b', nfcTagId: '04:a3:2f:8b' };
  const c = { spoolId: 'c', optInstanceUuid: '44444444-4444-4444-8444-444444444444' };
  const index = {
    byId: new Map([[SP, a], ['b', b], ['c', c]]),
    byNfc: new Map([['04:a3:2f:8b', b]]),
    byOpt: new Map([[c.optInstanceUuid, c]]),
  };
  assert.deepEqual(matchSpool({ spoolId: SP, nfcTagId: '04:A3:2F:8B' }, index), { spool: a, by: 'id' });
  assert.deepEqual(matchSpool({ spoolId: 'x', nfcTagId: '04:A3:2F:8B' }, index), { spool: b, by: 'nfc' });
  assert.deepEqual(matchSpool({ spoolId: 'x', optInstanceUuid: c.optInstanceUuid }, index), { spool: c, by: 'opt' });
  assert.equal(matchSpool({ spoolId: 'x', nfcTagId: '04:a3:2f:8b' }, index, new Set(['b'])), null);
  assert.equal(matchSpool({ spoolId: 'x' }, index), null);
});

test('weight readings the server holds are not added again', () => {
  const existing = [{ id: 'r1', weight_g: 900, recordedAt: new Date('2026-11-01T00:00:00Z') }];
  const pushed = [
    { id: 'r1', weight_g: 900, recordedAt: '2026-11-01T00:00:00Z' }, // same id
    { id: 'r9', weight_g: 900, recordedAt: '2026-11-01T00:00:00.000Z' }, // same time + weight
    { id: 'r2', weight_g: 850, recordedAt: '2026-11-02T00:00:00Z' }, // new
    { id: 'r3', weight_g: 850, recordedAt: '2026-11-02T00:00:00Z' }, // duplicate within the push
    { id: 'r4', weight_g: null, recordedAt: '2026-11-03T00:00:00Z' }, // no weight
  ];
  assert.deepEqual(newReadings(pushed, existing).map((r) => r.id), ['r2']);
});

test('the payload is checked and cleaned', () => {
  assert.throws(() => validatePayload({ version: 2 }), ImportError);
  assert.throws(
    () => validatePayload({ version: 1, spools: [{ spoolId: SP, filamentTypeId: FT, initialWeight_g: 1000 }] }),
    /filament type the push does not carry/,
  );
  const p = validatePayload({
    version: 1,
    filamentTypes: [{ filamentTypeId: FT, name: 'Galaxy Black', brand: 'Prusament', material: 'PLA' }],
    storageLocations: [{ storageLocationId: '55555555-5555-4555-8555-555555555555', name: 'Dry box', type: 'BOGUS', zones: [{ name: 'Top' }] }],
    spools: [{
      spoolId: SP, filamentTypeId: FT, initialWeight_g: '1000', nfcTagId: '04:A3:2F:8B', status: 'NOPE',
      history: [{ weight_g: 990, recordedAt: '2026-11-01T00:00:00Z' }],
    }],
  });
  assert.equal(p.filamentTypes[0].spoolWeight_g, 200);
  assert.equal(p.storageLocations[0].type, 'OTHER');
  assert.equal(p.storageLocations[0].zones.length, 1);
  assert.equal(p.spools[0].initialWeight_g, 1000);
  assert.equal(p.spools[0].currentWeight_g, 1000);
  assert.equal(p.spools[0].nfcTagId, '04:a3:2f:8b');
  assert.equal(p.spools[0].status, 'ACTIVE');
  assert.equal(p.spools[0].history.length, 1);
});
