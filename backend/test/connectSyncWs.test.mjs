import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { WebSocket } from 'ws';

import { initConnectSyncWs } from '../src/websocket/connectSyncWs.js';

// listen starts the module's upgrade route on an ephemeral port.
function listen() {
  const server = createServer((_req, res) => res.end());
  initConnectSyncWs(server);

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// handshake opens a socket and answers the HTTP status of a refused upgrade,
// or 101 when it was accepted.
function handshake(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const done = (status) => {
      ws.removeAllListeners();
      ws.on('error', () => {});
      ws.terminate?.();
      clearTimeout(timer);
      resolve(status);
    };
    const timer = setTimeout(() => reject(new Error('the handshake hung')), 5000);

    ws.on('open', () => done(101));
    ws.on('unexpected-response', (_req, res) => done(res.statusCode));
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('the slot/load feed refuses a socket with no API token', async () => {
  const { server, port } = await listen();

  try {
    assert.equal(await handshake(`ws://127.0.0.1:${port}/api/v1/printers/connect-sync/ws`), 401);
  } finally {
    server.close();
  }
});

test('a token in the query string is not accepted as authentication', async () => {
  const { server, port } = await listen();

  try {
    assert.equal(
      await handshake(`ws://127.0.0.1:${port}/api/v1/printers/connect-sync/ws?token=ss_abc`),
      401,
    );
  } finally {
    server.close();
  }
});
