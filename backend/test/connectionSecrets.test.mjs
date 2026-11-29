import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toPublicPrinter, toPublicHolder } from '../src/utils/printerSerializer.js';
import {
  isSecretKey,
  mergeConnectionDetails,
  redactCameraUrl,
} from '../src/utils/connectionSecrets.js';
import { update } from '../src/services/printerService.js';

// Secrets in a printer's connectionDetails (the PrusaLink API key, passwords,
// ...) are write-only: printers:view could read them from every printer
// response and socket broadcast.

const API_KEY = 'prusalink-API-KEY-secret';
const PASSWORD = 'basic-auth-PASSWORD';
const CAM_PASSWORD = 'cam-PASS';

const stored = () => ({
  printerId: 'p1',
  name: 'MK4',
  type: 'prusalink',
  connectionDetails: {
    base_url: 'http://192.168.1.50',
    apiKey: API_KEY,
    username: 'maker',
    password: PASSWORD,
    printerModel: 'MK4',
  },
  cameraUrl: `rtsp://admin:${CAM_PASSWORD}@192.168.1.60/stream`,
  spoolHolders: [],
});

test('apiKey, password and type "password" config fields are secret; others are not', () => {
  for (const key of ['apiKey', 'api_key', 'password', 'token', 'clientSecret']) assert.ok(isSecretKey(key), key);
  for (const key of ['base_url', 'username', 'printerModel', 'fingerprint', 'serialNumber', 'connectDeviceId']) {
    assert.ok(!isSecretKey(key), key);
  }
});

test('serializer never returns apiKey or password, and lists the stored secrets', () => {
  const out = toPublicPrinter(stored());
  const json = JSON.stringify(out);
  assert.ok(!json.includes(API_KEY), 'api key leaked');
  assert.ok(!json.includes(PASSWORD), 'password leaked');
  assert.ok(!json.includes(CAM_PASSWORD), 'camera password leaked');
  assert.ok(!('apiKey' in out.connectionDetails));
  assert.ok(!('password' in out.connectionDetails));
  assert.deepEqual(out.connectionDetails.secretFieldsSet.sort(), ['apiKey', 'password']);
  // Non-secret fields stay.
  assert.equal(out.connectionDetails.base_url, 'http://192.168.1.50');
  assert.equal(out.connectionDetails.username, 'maker');
  assert.equal(out.connectionDetails.printerModel, 'MK4');
  assert.equal(out.cameraUrl, 'rtsp://admin:********@192.168.1.60/stream');
});

test('serializer: blank secrets are not reported as set; embedded printers are redacted', () => {
  const p = { ...stored(), connectionDetails: { base_url: 'http://x', apiKey: '' } };
  assert.deepEqual(toPublicPrinter(p).connectionDetails, { base_url: 'http://x', secretFieldsSet: [] });
  const holder = toPublicHolder({ spoolHolderId: 'h1', printer: stored() });
  assert.ok(!JSON.stringify(holder).includes(API_KEY));
});

test('camera URL without a password is unchanged', () => {
  assert.equal(redactCameraUrl('http://192.168.1.60/stream'), 'http://192.168.1.60/stream');
  assert.equal(redactCameraUrl(null), null);
});

// In-memory stand-in for the parts of PrismaClient printerService.update uses.
function fakeDb(row = stored()) {
  const db = {
    row,
    printer: {
      findUniqueOrThrow: async ({ where }) => {
        if (where.printerId !== db.row.printerId) throw Object.assign(new Error('not found'), { code: 'P2025' });
        return structuredClone(db.row);
      },
      update: async ({ where, data }) => {
        if (where.printerId !== db.row.printerId) throw Object.assign(new Error('not found'), { code: 'P2025' });
        db.row = { ...db.row, ...structuredClone(data) };
        return structuredClone(db.row);
      },
    },
  };
  return db;
}

// What the edit form sends back: the public view, with the secrets blank.
const formEcho = () => structuredClone(toPublicPrinter(stored()));

test('update with blank or omitted secrets keeps the stored values', async () => {
  const db = fakeDb();
  const body = formEcho();
  body.connectionDetails.apiKey = '';
  body.connectionDetails.base_url = 'http://192.168.1.51';
  await update('p1', { name: body.name, connectionDetails: body.connectionDetails, cameraUrl: body.cameraUrl }, db);
  assert.equal(db.row.connectionDetails.apiKey, API_KEY);
  assert.equal(db.row.connectionDetails.password, PASSWORD);
  assert.equal(db.row.connectionDetails.base_url, 'http://192.168.1.51');
  assert.ok(!('secretFieldsSet' in db.row.connectionDetails), 'indicator must not be stored');
  assert.equal(db.row.cameraUrl, `rtsp://admin:${CAM_PASSWORD}@192.168.1.60/stream`);

  // null is treated as blank too.
  await update('p1', { connectionDetails: { base_url: 'http://192.168.1.51', apiKey: null } }, db);
  assert.equal(db.row.connectionDetails.apiKey, API_KEY);
});

test('update with a new secret value replaces the stored one', async () => {
  const db = fakeDb();
  const body = formEcho();
  body.connectionDetails.apiKey = 'new-api-key';
  await update('p1', { connectionDetails: body.connectionDetails }, db);
  assert.equal(db.row.connectionDetails.apiKey, 'new-api-key');
  assert.equal(db.row.connectionDetails.password, PASSWORD);

  await update('p1', { cameraUrl: 'rtsp://admin:other@192.168.1.60/stream' }, db);
  assert.equal(db.row.cameraUrl, 'rtsp://admin:other@192.168.1.60/stream');
});

test('update without connectionDetails does not touch them', async () => {
  const db = fakeDb();
  await update('p1', { name: 'Renamed' }, db);
  assert.equal(db.row.name, 'Renamed');
  assert.equal(db.row.connectionDetails.apiKey, API_KEY);
});

test('mergeConnectionDetails drops blank secrets with nothing stored', () => {
  assert.deepEqual(mergeConnectionDetails(null, { base_url: 'u', apiKey: '', secretFieldsSet: ['apiKey'] }), { base_url: 'u' });
});
