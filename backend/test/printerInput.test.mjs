import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { printerInputFrom } from '../src/utils/printerInput.js';

test('printer input keeps the client-settable fields', () => {
  const body = { name: 'MK4', type: 'prusalink', connectionDetails: { base_url: 'http://p' }, cameraUrl: null, connectMode: 'local' };
  assert.deepEqual(printerInputFrom(body), body);
});

test('printer input refuses fields SpoolSync writes itself', () => {
  for (const field of ['printerTokenHash', 'prusaConnectToken', 'connectFingerprint', 'pendingCommand', 'status', 'currentJobDetails', 'printerId']) {
    assert.throws(() => printerInputFrom({ name: 'MK4', [field]: 'x' }), (err) => err.status === 400 && err.message.includes(field));
  }
});

test('printer input validates types', () => {
  assert.throws(() => printerInputFrom({ name: '' }), { status: 400 });
  assert.throws(() => printerInputFrom({ connectionDetails: 'x' }), { status: 400 });
  assert.throws(() => printerInputFrom({ connectMode: 'cloud' }), { status: 400 });
  assert.throws(() => printerInputFrom(null), { status: 400 });
});

test('the printers controller passes only allowed fields to the service', () => {
  const src = readFileSync(new URL('../src/controllers/printerController.js', import.meta.url), 'utf8');
  assert.ok(!/printerService\.(create|update)\([^)]*req\.body\)/.test(src.replace(/printerInputFrom\(req\.body\)/g, '')));
  assert.ok(src.includes('printerService.create(printerInputFrom(req.body))'));
});
