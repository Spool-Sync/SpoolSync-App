import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createRegisterHandler, REGISTRATION_DISABLED } from '../src/controllers/userController.js';
import { registrationStatusHandler } from '../src/routes/auth.js';
import { createSettingsRouter } from '../src/routes/settings.js';
import * as appSettingsService from '../src/services/appSettingsService.js';
import { SYSTEM_ROLES } from '../src/services/bootstrapService.js';

// Public sign-up (POST /users/register) is closed until an administrator opens
// it with PUT /settings/registration (settings:edit). The sign-in page reads the
// flag from the unauthenticated GET /auth/registration.

// In-memory stand-in for prisma.appSettings. `row` null = table has no row yet.
function fakeDb(row = null) {
  const db = {
    row,
    appSettings: {
      findUnique: async ({ where }) => (db.row && db.row.id === where.id ? { ...db.row } : null),
      upsert: async ({ where, create, update }) => {
        db.row = db.row && db.row.id === where.id ? { ...db.row, ...update } : { ...create };
        return { ...db.row };
      },
    },
  };
  return db;
}

// appSettingsService bound to a fake database.
const settingsOn = (db) => ({
  getSettings: () => appSettingsService.getSettings(db),
  isRegistrationEnabled: () => appSettingsService.isRegistrationEnabled(db),
  updateSettings: (body) => appSettingsService.updateSettings(body, db),
});

const roleUser = (permissions) => ({ type: 'user', isSuperAdmin: false, customRoles: [{ permissions }] });
const PRINCIPALS = {
  viewer: roleUser(SYSTEM_ROLES.find((r) => r.name === 'Viewer').permissions),
  editor: roleUser(SYSTEM_ROLES.find((r) => r.name === 'Editor').permissions),
  settingsViewer: roleUser(['settings:view']),
  settingsEditor: roleUser(['settings:view', 'settings:edit']),
  administrator: roleUser(SYSTEM_ROLES.find((r) => r.name === 'Administrator').permissions),
  superAdmin: { type: 'user', isSuperAdmin: true, customRoles: [] },
  readToken: { type: 'api_token', permissions: ['settings:view'] },
};
const authenticate = (req, res, next) => {
  const user = PRINCIPALS[req.headers['x-test-user']];
  if (!user) return res.status(401).json({ message: 'Unauthorized' });
  req.user = user;
  next();
};

let db;
let registered;
const users = {
  register: async (body) => {
    registered.push(body);
    return { userId: 'u-new', username: body.username, email: body.email };
  },
};

let server;
let base;
before(async () => {
  const app = express();
  app.use(express.json());
  // Resolve the fake per request so each test can swap `db`.
  const settings = {
    getSettings: () => settingsOn(db).getSettings(),
    isRegistrationEnabled: () => settingsOn(db).isRegistrationEnabled(),
    updateSettings: (body) => settingsOn(db).updateSettings(body),
  };
  app.post('/api/v1/users/register', createRegisterHandler({ settings, users }));
  app.get('/api/v1/auth/registration', registrationStatusHandler(settings));
  app.use('/api/v1/settings', createSettingsRouter({ authenticate, appSettingsService: settings }));
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
after(() => server.close());

const call = (method, path, { who, body } = {}) => {
  const headers = { 'content-type': 'application/json' };
  if (who) headers['x-test-user'] = who;
  return fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
};
const NEW_USER = { username: 'mallory', email: 'mallory@example.com', password: 'pw-123456' };

const reset = (row) => {
  db = fakeDb(row);
  registered = [];
};

// --- POST /users/register ---------------------------------------------------

test('registration is refused when no settings row exists (default off)', async () => {
  reset(null);
  const res = await call('POST', '/users/register', { body: NEW_USER });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, REGISTRATION_DISABLED);
  assert.deepEqual(registered, [], 'no account is created');
});

test('registration is refused when the setting is off', async () => {
  reset({ id: 1, registrationEnabled: false });
  const res = await call('POST', '/users/register', { body: NEW_USER });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'Registration is disabled', message: 'Registration is disabled' });
  assert.deepEqual(registered, []);
});

test('registration is allowed when the setting is on', async () => {
  reset({ id: 1, registrationEnabled: true });
  const res = await call('POST', '/users/register', { body: NEW_USER });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).username, 'mallory');
  assert.deepEqual(registered, [NEW_USER]);
});

// --- GET /auth/registration (public) ----------------------------------------

test('the public flag is readable without authentication', async () => {
  reset(null);
  let res = await call('GET', '/auth/registration');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { enabled: false });

  reset({ id: 1, registrationEnabled: true });
  res = await call('GET', '/auth/registration');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { enabled: true });
});

// --- GET/PUT /settings/registration -----------------------------------------

test('a signed-out caller cannot read or change the setting', async () => {
  reset(null);
  assert.equal((await call('GET', '/settings/registration')).status, 401);
  assert.equal((await call('PUT', '/settings/registration', { body: { registrationEnabled: true } })).status, 401);
  assert.equal(db.row, null);
});

for (const who of ['viewer', 'editor', 'settingsViewer', 'readToken']) {
  test(`toggling needs settings:edit (${who} gets 403)`, async () => {
    reset(null);
    const res = await call('PUT', '/settings/registration', { who, body: { registrationEnabled: true } });
    assert.equal(res.status, 403);
    assert.equal(db.row, null, 'nothing is written');
    assert.equal((await call('POST', '/users/register', { body: NEW_USER })).status, 403);
  });
}

test('reading the setting needs settings:view', async () => {
  reset({ id: 1, registrationEnabled: true });
  assert.equal((await call('GET', '/settings/registration', { who: 'editor' })).status, 403);
  const res = await call('GET', '/settings/registration', { who: 'settingsViewer' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { registrationEnabled: true });
});

for (const who of ['settingsEditor', 'administrator', 'superAdmin']) {
  test(`${who} opens and closes registration`, async () => {
    reset(null);
    let res = await call('PUT', '/settings/registration', { who, body: { registrationEnabled: true } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { registrationEnabled: true });
    assert.deepEqual(db.row, { id: 1, registrationEnabled: true });
    assert.equal((await call('POST', '/users/register', { body: NEW_USER })).status, 201);

    res = await call('PUT', '/settings/registration', { who, body: { registrationEnabled: false } });
    assert.equal(res.status, 200);
    assert.equal((await call('POST', '/users/register', { body: NEW_USER })).status, 403);
    assert.deepEqual(await (await call('GET', '/auth/registration')).json(), { enabled: false });
  });
}

test('a non-boolean value is rejected', async () => {
  reset(null);
  for (const body of [{}, { registrationEnabled: 'true' }, { registrationEnabled: 1 }]) {
    const res = await call('PUT', '/settings/registration', { who: 'administrator', body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(db.row, null);
});

test('updateSettings validates its input type', async () => {
  await assert.rejects(appSettingsService.updateSettings({ registrationEnabled: 'yes' }, fakeDb()), (e) => e.status === 400);
});
