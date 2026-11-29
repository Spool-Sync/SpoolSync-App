import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { createLogsRouter } from '../src/routes/logs.js';
import { SYSTEM_ROLES } from '../src/services/bootstrapService.js';
import { ALL_PERMISSIONS } from '../src/utils/permissions.js';
import { REDACTED, redactText, redactValue } from '../src/utils/redact.js';

// Principals the fake authenticate middleware signs in, by the X-Test-User header.
const roleUser = (permissions) => ({ type: 'user', isSuperAdmin: false, customRoles: [{ permissions }] });
const PRINCIPALS = {
  noRoles: roleUser([]),
  viewer: roleUser(SYSTEM_ROLES.find((r) => r.name === 'Viewer').permissions),
  editor: roleUser(SYSTEM_ROLES.find((r) => r.name === 'Editor').permissions),
  logReader: roleUser(['logs:view']),
  administrator: roleUser(SYSTEM_ROLES.find((r) => r.name === 'Administrator').permissions),
  superAdmin: { type: 'user', isSuperAdmin: true, customRoles: [] },
  readToken: { type: 'api_token', permissions: ['logs:view'] },
};

let calls;
const logService = {
  getLogs: async (q) => { calls.push(['get', q]); return [{ logId: 'l1', message: 'hello' }]; },
  clearLogs: async () => { calls.push(['clear']); },
};
const authenticate = (req, res, next) => {
  const user = PRINCIPALS[req.headers['x-test-user']];
  if (!user) return res.status(401).json({ message: 'Unauthorized' });
  req.user = user;
  next();
};

let server;
let base;
before(async () => {
  const app = express();
  app.use('/api/v1/logs', createLogsRouter({ authenticate, logService }));
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}/api/v1/logs`;
});
after(() => server.close());

const request = (method, who) => {
  calls = [];
  return fetch(base, { method, headers: who ? { 'x-test-user': who } : {} });
};

test('logs:view and logs:delete are in the permission catalogue', () => {
  assert.ok(ALL_PERMISSIONS.includes('logs:view'));
  assert.ok(ALL_PERMISSIONS.includes('logs:delete'));
});

test('a signed-out caller gets 401', async () => {
  assert.equal((await request('GET')).status, 401);
  assert.equal((await request('DELETE')).status, 401);
  assert.deepEqual(calls, []);
});

for (const who of ['noRoles', 'viewer', 'editor']) {
  test(`a user without logs permissions (${who}) gets 403 for reading and clearing`, async () => {
    assert.equal((await request('GET', who)).status, 403);
    assert.equal((await request('DELETE', who)).status, 403);
    assert.deepEqual(calls, [], 'the log service is never called');
  });
}

test('logs:view reads logs but cannot clear them', async () => {
  const res = await request('GET', 'logReader');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), [{ logId: 'l1', message: 'hello' }]);
  assert.equal((await request('DELETE', 'logReader')).status, 403);
  assert.deepEqual(calls, []);
});

test('an API token needs the permission too', async () => {
  assert.equal((await request('GET', 'readToken')).status, 200);
  assert.equal((await request('DELETE', 'readToken')).status, 403);
});

for (const who of ['administrator', 'superAdmin']) {
  test(`${who} reads and clears logs`, async () => {
    const read = await request('GET', who);
    assert.equal(read.status, 200);
    assert.equal(calls[0][0], 'get');
    const clear = await request('DELETE', who);
    assert.equal(clear.status, 204);
    assert.deepEqual(calls, [['clear']]);
  });
}

test('only the Administrator system role holds the logs permissions', () => {
  const holds = (name) => SYSTEM_ROLES.find((r) => r.name === name).permissions.filter((p) => p.startsWith('logs:'));
  assert.deepEqual(holds('Administrator'), ['logs:view', 'logs:delete']);
  assert.deepEqual(holds('Editor'), []);
  assert.deepEqual(holds('Viewer'), []);
});

test('secrets are redacted from log text', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.abcdefghijk';
  const cases = [
    ['Authorization: Bearer abc.def-123', /Bearer \[REDACTED\]/, 'abc.def-123'],
    ['GET /api/v1/files/x?token=secret123&size=2', /token=\[REDACTED\]&size=2/, 'secret123'],
    ['login {"email":"a@b.c","password":"hunter2"}', /"password":"\[REDACTED\]"/, 'hunter2'],
    ['created ss_AbCdEf0123456789xyz for user', /ss_\[REDACTED\]/, 'AbCdEf0123456789xyz'],
    [`session ${jwt}`, /session \[REDACTED\]/, jwt],
    ['client_secret=s3cr3t, ok', /client_secret=\[REDACTED\], ok/, 's3cr3t'],
  ];
  for (const [input, expected, secret] of cases) {
    const out = redactText(input);
    assert.match(out, expected, input);
    assert.ok(!out.includes(secret), `${secret} leaked: ${out}`);
  }
  assert.equal(redactText('printer Core One connected'), 'printer Core One connected');
});

test('secret keys are redacted from log metadata, at any depth', () => {
  const meta = {
    screen: 'Spools',
    headers: { Authorization: 'Bearer xyz', 'X-Printer-Token': 'ss_printertoken123', accept: 'json' },
    body: [{ password: 'pw', note: 'token=abc' }],
    empty: { token: null },
  };
  assert.deepEqual(redactValue(meta), {
    screen: 'Spools',
    headers: { Authorization: REDACTED, 'X-Printer-Token': REDACTED, accept: 'json' },
    body: [{ password: REDACTED, note: `token=${REDACTED}` }],
    empty: { token: null },
  });
});
