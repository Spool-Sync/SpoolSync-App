// connectSyncWs.js — the feed a Prusa Connect module follows.
//
// The SpoolSync module for Prusa Connect pushes its printers into SpoolSync
// (POST /printers/connect-sync). This is the other direction: a WebSocket at
// GET /api/v1/printers/connect-sync/ws over which SpoolSync sends the slots and
// the load state of the spools on them, so assigning a spool in SpoolSync's own
// UI reaches the printer's Tools tab in Connect.
//
// Authentication is the API token the module already uses, sent in the request
// header (never in the query, which ends up in access logs and browser history):
//
//   Authorization: Bearer ss_…
//
// Only `printers:view` is needed, so a token made for this feed alone can read
// nothing else. The upgrade is refused before it reaches the socket when the
// token is missing, unknown, expired or short of that permission. The feed is
// read-only: a client frame is ignored, and there is nothing it can write.
//
// The first frame is a full snapshot. Every later frame is another snapshot,
// coalesced from the changes the services report through connectSyncHub, so a
// client may apply each one wholesale and needs no change cursor. GET
// /api/v1/printers/connect-sync/state answers the same shape for a client that
// cannot keep a socket (a reconnect, or a probe).
import { WebSocketServer } from 'ws';

import logger from '../middleware/logger.js';
import { validateToken } from '../services/apiTokenService.js';
import { state } from '../services/connectSync.js';
import { setConnectSyncBroadcaster } from './connectSyncHub.js';

const PATH = '/api/v1/printers/connect-sync/ws';
// A module needs one socket. The cap keeps a runaway client from holding many;
// the oldest is replaced rather than locked out, so a reconnect never waits.
const MAX_CLIENTS = 8;
// Where a client stops answering pings it is gone: TCP may keep a dead route
// open for minutes, and a stale socket would hold the cap.
const HEARTBEAT_MS = 30_000;
// A change rarely comes alone (a slot clear touches a spool too): wait a moment
// and send one snapshot for the batch.
const COALESCE_MS = 150;

const clients = new Set();
let wss = null;
let timer = null;
let pending = false;

function permissions(record) {
  return new Set(Array.isArray(record?.permissions) ? record.permissions : []);
}

/** The API token on an upgrade request, or null. A query token is not accepted. */
function bearer(req) {
  const header = req.headers.authorization ?? '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

async function authorize(req) {
  const raw = bearer(req);
  if (!raw?.startsWith('ss_')) return null;

  const record = await validateToken(raw);
  if (!record) return null;

  return permissions(record).has('printers:view') ? record : null;
}

/** Sends one snapshot to every live client; a failure closes that client. */
async function sendState() {
  if (clients.size === 0) return;

  let body;
  try {
    body = JSON.stringify({ type: 'state', ...(await state()) });
  } catch (err) {
    logger.error(`[connect-sync-ws] could not read the state: ${err.message}`);
    return;
  }

  for (const ws of clients) {
    if (ws.readyState !== ws.OPEN) continue;
    try {
      ws.send(body);
    } catch (err) {
      logger.warn(`[connect-sync-ws] send failed: ${err.message}`);
      ws.terminate();
    }
  }
}

/** Coalesces a burst of changes into one snapshot. */
function broadcast() {
  pending = true;
  if (timer) return;

  timer = setTimeout(() => {
    timer = null;
    if (!pending) return;
    pending = false;
    sendState();
  }, COALESCE_MS);
  timer.unref?.();
}

function reject(socket, status, text) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export function initConnectSyncWs(httpServer) {
  wss = new WebSocketServer({ noServer: true });
  setConnectSyncBroadcaster(broadcast);

  httpServer.on('upgrade', (req, socket, head) => {
    let path;
    try {
      path = new URL(req.url || '', 'http://localhost').pathname;
    } catch {
      return;
    }

    if (path !== PATH) return; // not ours — another transport may own it

    authorize(req)
      .then((record) => {
        if (!record) {
          reject(socket, 401, 'Unauthorized');
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
          // The cap: a reconnect replaces the socket it left behind.
          if (clients.size >= MAX_CLIENTS) {
            const [oldest] = clients;
            clients.delete(oldest);
            try { oldest.close(1008, 'replaced'); } catch { /* already gone */ }
          }

          ws.isAlive = true;
          ws.tokenName = record.name;
          clients.add(ws);
          logger.info(`[connect-sync-ws] token "${record.name}" connected (${clients.size} client(s))`);

          ws.on('pong', () => { ws.isAlive = true; });
          // Read-only: anything a client sends is discarded.
          ws.on('message', () => {});
          ws.on('close', () => {
            clients.delete(ws);
            logger.info(`[connect-sync-ws] token "${record.name}" disconnected (${clients.size} client(s))`);
          });
          ws.on('error', (err) => {
            logger.warn(`[connect-sync-ws] socket error: ${err.message}`);
            clients.delete(ws);
          });

          sendState().catch((err) => logger.error(`[connect-sync-ws] first snapshot failed: ${err.message}`));
        });
      })
      .catch((err) => {
        logger.error(`[connect-sync-ws] auth error: ${err.message}`);
        reject(socket, 500, 'Internal Server Error');
      });
  });

  const heartbeat = setInterval(() => {
    for (const ws of clients) {
      if (!ws.isAlive) {
        clients.delete(ws);
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* closed under us */ }
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  httpServer.on('close', () => {
    clearInterval(heartbeat);
    if (timer) clearTimeout(timer);
    wss.close();
  });

  logger.info('Prusa Connect sync WebSocket initialized');
}
