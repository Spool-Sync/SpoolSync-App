import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { io as connectClient } from 'socket.io-client';

import { initWebsocket, getIO, closeWebsocket, roomForEvent, sanitizeClientLog } from '../src/websocket/index.js';

// Principals the fake resolveBearer hands out, by raw token.
const PRINCIPALS = {
  'jwt-admin': { type: 'user', userId: 'u-admin', isSuperAdmin: true, customRoles: [] },
  'jwt-printers': { type: 'user', userId: 'u-printers', isSuperAdmin: false, customRoles: [{ permissions: ['printers:view'] }] },
  'jwt-spools': { type: 'user', userId: 'u-spools', isSuperAdmin: false, customRoles: [{ permissions: ['spools:view'] }] },
  'jwt-esp32-editor': { type: 'user', userId: 'u-esp', isSuperAdmin: false, customRoles: [{ permissions: ['esp32_devices:edit'] }] },
  ss_viewer: { type: 'api_token', tokenId: 't-1', prefix: 'ss_viewer', permissions: ['spools:view'], userId: 'u-spools' },
};

const DEVICE = { deviceId: 'd-1', uniqueDeviceId: 'esp-1', deviceTokenHash: 'h' };
const DEVICE_TOKEN = 'dev_good';

const calls = { reports: [], logs: [], cameraSubs: [], presence: [] };
let legacy = false;

const deps = {
  resolveBearer: async (raw) => PRINCIPALS[raw] ?? null,
  validateDeviceToken: async (raw) => (raw === DEVICE_TOKEN ? DEVICE : null),
  authorizeReport: async ({ deviceToken, uniqueDeviceId }) => {
    if (deviceToken === DEVICE_TOKEN && (!uniqueDeviceId || uniqueDeviceId === DEVICE.uniqueDeviceId)) return DEVICE;
    return null;
  },
  findDeviceByUniqueId: async (id) => (id === DEVICE.uniqueDeviceId ? DEVICE : null),
  report: async (device, body) => {
    calls.reports.push({ device, body });
    return device;
  },
  setDevicePresence: async (deviceId, socketId, online) => {
    calls.presence.push({ deviceId, socketId, online });
  },
  reconcile: async () => {},
  saveLog: async (entry) => {
    calls.logs.push(entry);
    return { logId: String(calls.logs.length), ...entry };
  },
  findPrinterCamera: async () => ({ cameraUrl: 'http://camera.invalid/stream' }),
  subscribeToFrames: (printerId, _url, onFrame) => {
    calls.cameraSubs.push(printerId);
    setImmediate(() => onFrame(Buffer.from('frame')));
    return () => {};
  },
  legacyReportsAllowed: () => legacy,
  reconcileDebounceMs: 1,
};

let httpServer;
let url;
const sockets = [];

before(async () => {
  httpServer = createServer((_req, res) => res.end());
  initWebsocket(httpServer, deps);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  for (const s of sockets) s.disconnect();
  await closeWebsocket();
});

// connect resolves with the connected socket, or rejects with the connect_error.
function connect(opts = {}) {
  return new Promise((resolve, reject) => {
    const s = connectClient(url, { transports: ['websocket'], forceNew: true, reconnection: false, ...opts });
    sockets.push(s);
    const timer = setTimeout(() => reject(new Error('connect hung')), 5000);
    s.on('connect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.on('connect_error', (err) => {
      clearTimeout(timer);
      s.disconnect();
      reject(err);
    });
  });
}

// received resolves true if the socket gets `event` within ms, else false.
function received(socket, event, ms = 300) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off(event, on);
      resolve(false);
    }, ms);
    const on = () => {
      clearTimeout(timer);
      socket.off(event, on);
      resolve(true);
    };
    socket.on(event, on);
  });
}

const tick = () => new Promise((r) => setTimeout(r, 50));

test('an unauthenticated connection is rejected', async () => {
  await assert.rejects(connect(), /Unauthorized/);
});

test('an invalid JWT, API token or device token is rejected', async () => {
  await assert.rejects(connect({ auth: { token: 'jwt-forged' } }), /Unauthorized/);
  await assert.rejects(connect({ auth: { token: 'ss_forged' } }), /Unauthorized/);
  await assert.rejects(connect({ auth: { deviceToken: 'dev_forged' } }), /Unauthorized/);
});

test('a valid JWT in auth.token, an Authorization header or an API token is accepted', async () => {
  (await connect({ auth: { token: 'jwt-admin' } })).disconnect();
  (await connect({ extraHeaders: { Authorization: 'Bearer jwt-printers' } })).disconnect();
  (await connect({ auth: { token: 'ss_viewer' } })).disconnect();
});

test('a user without printers:view gets no printer events or camera frames', async () => {
  const spoolsOnly = await connect({ auth: { token: 'jwt-spools' } });
  const printers = await connect({ auth: { token: 'jwt-printers' } });
  await tick();

  const denied = received(spoolsOnly, 'printer:updated');
  const allowed = received(printers, 'printer:updated');
  getIO().emit('printer:updated', { printerId: 'p-1' });
  assert.equal(await denied, false);
  assert.equal(await allowed, true);

  const before = calls.cameraSubs.length;
  const noFrame = received(spoolsOnly, 'camera:frame');
  spoolsOnly.emit('camera:subscribe', { printerId: 'p-1' });
  assert.equal(await noFrame, false);
  assert.equal(calls.cameraSubs.length, before, 'no camera subscription was opened');

  const frame = received(printers, 'camera:frame', 1000);
  printers.emit('camera:subscribe', { printerId: 'p-1' });
  assert.equal(await frame, true);

  spoolsOnly.disconnect();
  printers.disconnect();
});

test('spool events reach spools:view holders only', async () => {
  const spools = await connect({ auth: { token: 'ss_viewer' } });
  const printers = await connect({ auth: { token: 'jwt-printers' } });
  await tick();

  const a = received(spools, 'spool:updated');
  const b = received(printers, 'spool:updated');
  getIO().emit('spool:updated', { spoolId: 's-1' });
  assert.equal(await a, true);
  assert.equal(await b, false);

  spools.disconnect();
  printers.disconnect();
});

test('an event with no permission mapping goes to super-admins only', async () => {
  assert.equal(roomForEvent('mystery:event'), 'superadmin');
  assert.equal(roomForEvent('printer:updated'), 'perm:printers:view');
});

test('esp32:report without a device credential is rejected', async () => {
  const before = calls.reports.length;
  const viewer = await connect({ auth: { token: 'jwt-spools' } });
  const ack = await viewer.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-1', channels: [{ channel: 0, raw_adc: 1 }] });
  assert.deepEqual(ack, { ok: false, error: 'Unauthorized' });

  // A wrong token in the body does not help either.
  const ack2 = await viewer.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-1', deviceToken: 'dev_forged' });
  assert.equal(ack2.ok, false);
  assert.equal(calls.reports.length, before, 'no report was applied');
  viewer.disconnect();
});

test('a device socket reports for its own device only', async () => {
  const device = await connect({ auth: { deviceToken: DEVICE_TOKEN } });
  const before = calls.reports.length;

  assert.deepEqual(await device.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-1', channels: [] }), { ok: true });
  assert.equal(calls.reports.length, before + 1);
  assert.equal(calls.reports.at(-1).device.deviceId, 'd-1');

  const other = await device.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-2', channels: [] });
  assert.equal(other.ok, false);
  assert.equal(calls.reports.length, before + 1);

  // Devices receive no broadcasts.
  const got = received(device, 'printer:updated');
  getIO().emit('printer:updated', { printerId: 'p-1' });
  assert.equal(await got, false);
  device.disconnect();
});

test('a device socket marks its board online until it disconnects; user sockets do not', async () => {
  await tick(); // let earlier tests' device disconnects settle
  const start = calls.presence.length;
  const user = await connect({ auth: { token: 'jwt-esp32-editor' } });
  await user.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-1' });
  await tick();
  assert.equal(calls.presence.length, start, 'a user reporting for a device is not the device');

  const device = await connect({ auth: { deviceToken: DEVICE_TOKEN } });
  await tick();
  assert.deepEqual(calls.presence.slice(start).map((p) => [p.deviceId, p.online]), [['d-1', true]]);
  // Reports on the same socket do not re-announce it.
  await device.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-1' });
  await tick();
  assert.equal(calls.presence.length, start + 1);

  device.disconnect();
  user.disconnect();
  await tick();
  const events = calls.presence.slice(start);
  assert.deepEqual(events.map((p) => [p.deviceId, p.online]), [['d-1', true], ['d-1', false]]);
  assert.equal(events[0].socketId, events[1].socketId);
});

test('presence: a device stays online until its last socket closes', async () => {
  const presence = await import('../src/services/esp32Presence.js');
  presence.reset();
  assert.equal(presence.connected('d', 's1'), true);
  assert.equal(presence.connected('d', 's2'), false);
  assert.equal(presence.isOnline('d'), true);
  assert.equal(presence.disconnected('d', 's1'), false);
  assert.equal(presence.isOnline('d'), true);
  assert.equal(presence.disconnected('d', 's2'), true);
  assert.equal(presence.isOnline('d'), false);
  assert.equal(presence.disconnected('d', 's2'), false, 'a repeated close is not a transition');
});

test('the device token is accepted from the X-Device-Token header and the query string', async () => {
  (await connect({ extraHeaders: { 'X-Device-Token': DEVICE_TOKEN } })).disconnect();
  (await connect({ query: { deviceToken: DEVICE_TOKEN } })).disconnect();
});

test('a user with esp32_devices:edit may report for a registered device', async () => {
  const editor = await connect({ auth: { token: 'jwt-esp32-editor' } });
  assert.deepEqual(await editor.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-1' }), { ok: true });
  assert.equal((await editor.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'unknown' })).ok, false);
  editor.disconnect();
});

test('legacy mode lets a credential-less socket in, but only to report', async () => {
  legacy = true;
  try {
    const s = await connect();
    const before = calls.reports.length;
    const ack = await s.timeout(2000).emitWithAck('esp32:report', { uniqueDeviceId: 'esp-1' });
    // The fake authorizeReport refuses token-less reports; what matters is the socket got no rooms.
    assert.equal(ack.ok, false);
    assert.equal(calls.reports.length, before);
    const got = received(s, 'log:new');
    getIO().emit('log:new', { logId: 'x' });
    assert.equal(await got, false);
    const logs = calls.logs.length;
    s.emit('client:log', { level: 'error', message: 'hi' });
    await tick();
    assert.equal(calls.logs.length, logs, 'devices cannot write client logs');
    s.disconnect();
  } finally {
    legacy = false;
  }
});

test('client:log is tagged with the sender, capped and rate limited', async () => {
  const s = await connect({ auth: { token: 'jwt-spools' } });
  const before = calls.logs.length;
  s.emit('client:log', {
    level: 'error',
    platform: 'server',
    message: 'x'.repeat(10_000),
    meta: { sender: { userId: 'someone-else' } },
  });
  await tick();
  const entry = calls.logs.at(-1);
  assert.equal(calls.logs.length, before + 1);
  assert.equal(entry.platform, 'web', 'a client cannot claim the server platform');
  assert.equal(entry.meta.sender.userId, 'u-spools');
  assert.ok(entry.message.length < 4100);

  for (let i = 0; i < 100; i++) s.emit('client:log', { level: 'info', message: `m${i}` });
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(calls.logs.length - before <= 30, `rate limited (got ${calls.logs.length - before})`);
  s.disconnect();
});

test('sanitizeClientLog accepts the old { level, args } shape', () => {
  const e = sanitizeClientLog({ level: 'log', args: ['a', 'b'] }, PRINCIPALS['jwt-admin']);
  assert.equal(e.level, 'info');
  assert.equal(e.message, 'a b');
});
