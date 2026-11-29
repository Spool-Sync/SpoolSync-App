import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';

import prusaConnectRouter, { createPrusaConnectRouter } from '../src/routes/prusaConnect.js';
import { requirePermission } from '../src/middleware/auth.js';
import { storeToken } from '../src/utils/tokenStore.js';
import { toPublicPrinter, toPublicHolder, PRINTER_SECRET_FIELDS } from '../src/utils/printerSerializer.js';
import { initWebsocket, getIO, closeWebsocket } from '../src/websocket/index.js';

const SECRET = 'eyJ-prusa-connect-account-token-SECRET';

// serve mounts a router where the app does and answers its base URL.
function serve(router) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/prusa-connect', router);
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}/api/v1/prusa-connect` }));
  });
}

// A stand-in for the database-backed login: the caller is whoever `as` names.
function fakeAuth(as) {
  return {
    authenticate: (req, res, next) => {
      if (!as.user) return res.status(401).json({ message: 'Unauthorized' });
      req.user = as.user;
      next();
    },
    requirePermission,
  };
}

const ROUTES = [
  ['POST', '/login', { email: 'a@b.c', password: 'x' }],
  ['GET', '/token'],
  ['POST', '/printers/p1/register/start', {}],
  ['POST', '/printers/p1/register/poll', { code: 'abc' }],
];

function call(base, method, path, body, headers = {}) {
  return fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('every /prusa-connect route refuses a request with no credentials', async () => {
  storeToken('prusaConnect', SECRET);
  const { server, base } = await serve(prusaConnectRouter);
  try {
    for (const [method, path, body] of ROUTES) {
      const res = await call(base, method, path, body);
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.ok(!(await res.text()).includes(SECRET), `${method} ${path} leaked the token`);
    }
  } finally {
    server.close();
  }
});

test('every /prusa-connect route refuses a malformed bearer token', async () => {
  const { server, base } = await serve(prusaConnectRouter);
  try {
    for (const [method, path, body] of ROUTES) {
      const res = await call(base, method, path, body, { authorization: 'Bearer not-a-jwt' });
      assert.equal(res.status, 401, `${method} ${path}`);
    }
  } finally {
    server.close();
  }
});

test('a caller without the permission is forbidden', async () => {
  const as = { user: { type: 'api_token', permissions: ['spools:view'] } };
  const { server, base } = await serve(createPrusaConnectRouter(fakeAuth(as)));
  try {
    for (const [method, path, body] of ROUTES) {
      const res = await call(base, method, path, body);
      assert.equal(res.status, 403, `${method} ${path}`);
    }
    // printers:edit alone does not reach the account routes.
    as.user = { type: 'api_token', permissions: ['printers:edit'] };
    assert.equal((await call(base, 'GET', '/token')).status, 403);
    assert.equal((await call(base, 'POST', '/login', { email: 'a@b.c', password: 'x' })).status, 403);
  } finally {
    server.close();
  }
});

test('GET /token reports hasToken and never returns the token', async () => {
  const as = { user: { type: 'user', isSuperAdmin: true, customRoles: [] } };
  const { server, base } = await serve(createPrusaConnectRouter(fakeAuth(as)));
  try {
    storeToken('prusaConnect', SECRET);
    let res = await call(base, 'GET', '/token');
    assert.equal(res.status, 200);
    let text = await res.text();
    assert.ok(!text.includes(SECRET), 'the token was in the response');
    assert.deepEqual(JSON.parse(text), { hasToken: true });

    // settings:view is enough to ask.
    as.user = { type: 'api_token', permissions: ['settings:view'] };
    storeToken('prusaConnect', undefined);
    res = await call(base, 'GET', '/token');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { hasToken: false });
  } finally {
    server.close();
  }
});

const RAW_PRINTER = {
  printerId: '00000000-0000-0000-0000-000000000300',
  name: 'Workshop MK4',
  type: 'prusalink_connect_server',
  status: 'OPERATIONAL',
  connectMode: 'connect_server',
  printerTokenHash: 'a'.repeat(64),
  prusaConnectToken: 'prusa-device-token-SECRET',
  pendingCommand: { command: 'SEND_INFO', kwargs: {} },
  spoolHolders: [],
};

function assertNoSecrets(printer) {
  for (const f of PRINTER_SECRET_FIELDS) assert.ok(!(f in printer), `${f} is in the printer`);
  const text = JSON.stringify(printer);
  assert.ok(!text.includes(RAW_PRINTER.printerTokenHash));
  assert.ok(!text.includes(RAW_PRINTER.prusaConnectToken));
}

test('a printer response has no printerTokenHash, Prusa token or pending command', () => {
  const pub = toPublicPrinter(RAW_PRINTER);
  assertNoSecrets(pub);
  assert.equal(pub.name, 'Workshop MK4');
  assert.equal(pub.prusaProxy.enabled, true);
  assert.equal(toPublicPrinter({ ...RAW_PRINTER, prusaConnectToken: null }).prusaProxy.enabled, false);
  assert.equal(toPublicPrinter(null), null);

  const holder = toPublicHolder({ spoolHolderId: 'h1', printer: RAW_PRINTER });
  assertNoSecrets(holder.printer);
});

test('printer socket broadcasts are stripped of secrets', async () => {
  const server = createServer();
  const ioServer = initWebsocket(server);
  const sent = [];
  ioServer.to = (room) => ({ emit: (ev, ...args) => { sent.push([ev, ...args, room]); return true; } });
  try {
    const io = getIO();
    io.emit('printer:updated', RAW_PRINTER);
    io.emit('printer:created', RAW_PRINTER);
    io.emit('spool:updated', { printerTokenHash: 'kept, not a printer event' });
    assert.equal(sent.length, 3);
    assertNoSecrets(sent[0][1]);
    assertNoSecrets(sent[1][1]);
    assert.equal(sent[0][1].name, 'Workshop MK4');
    assert.equal(sent[2][1].printerTokenHash, 'kept, not a printer event');
  } finally {
    await closeWebsocket();
    server.close();
  }
});

test('the printers controller serializes every printer it returns', async () => {
  // The controller needs the database, so check its source: every handler
  // that answers with a printer record runs it through the serializer.
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/controllers/printerController.js', import.meta.url), 'utf8');
  assert.ok(!/res(\.status\(\d+\))?\.json\((printer|updated|printers)\)/.test(src), 'a printer is returned unserialized');
  assert.ok(src.includes('printers.map(toPublicPrinter)'));
});
