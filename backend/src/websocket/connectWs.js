// connectWs.js — Prusa Connect WebSocket server for connect_server printers.
//
// The firmware (WEBSOCKET build) connects to GET /p/ws with Fingerprint+Token
// headers and `Sec-WebSocket-Protocol: prusa-connect`. Over the upgraded
// connection:
//   - printer → server : plain JSON text frames (telemetry, or events that
//     carry an "event" field + command_id)
//   - server → printer : [type char][8 hex command-id][payload]
//       type 'J' = JSON command {command,kwargs} ; 'G' = raw g-code
//
// This gives instant command delivery (vs. waiting for the next HTTP poll).
// The legacy HTTP /p/telemetry path still works as a fallback (firmware built
// without WEBSOCKET).
import { WebSocketServer } from 'ws';
import { randomBytes } from 'node:crypto';
import logger from '../middleware/logger.js';
import {
  authenticateConnectRequest,
  processTelemetry,
  processEvent,
  registerWsCommandSender,
  registerWsBroadcaster,
  catalogChangedCommand,
  buildFullCatalogDump,
  CATALOG_DUMP_PAGE_SIZE,
  nextCommandId,
  getConnectPrinter,
} from '../services/connectServerService.js';

const printerSockets = new Map(); // printerId -> ws

// Active firmware pushes: printerId -> inline-transfer session. The firmware's
// inline-download protocol streams a file over this same websocket — see
// pushInlineFile / serveInlineRange below.
const inlineSessions = new Map();
const INLINE_TRANSFER_TIMEOUT_MS = 5 * 60_000;
const INLINE_SUBFRAME = 64 * 1024; // bytes per T-frame served to the printer

function hexId(id) {
  return (id >>> 0).toString(16).padStart(8, '0');
}

function frameCommand(command, id) {
  // Raw g-code goes as type 'G'; everything else as a JSON command ('J').
  if (command.command === 'Gcode' && command.kwargs?.gcode) {
    return 'G' + hexId(id) + String(command.kwargs.gcode);
  }
  return 'J' + hexId(id) + JSON.stringify(command);
}

/** True if the printer currently has an open Connect websocket. */
export function hasLiveConnectSocket(printerId) {
  const ws = printerSockets.get(printerId);
  return !!ws && ws.readyState === ws.OPEN;
}

function endInlineSession(printerId, err) {
  const s = inlineSessions.get(printerId);
  if (!s) return;
  inlineSessions.delete(printerId);
  if (s.timer) clearTimeout(s.timer);
  if (err) s.reject(err);
  else s.resolve();
}

/**
 * Push a binary file to a connected printer using the firmware's inline-download
 * protocol (server → printer `T<file_id>` chunks, served on demand as the
 * printer requests byte ranges). Resolves once the whole file has been pulled;
 * rejects on disconnect/timeout. The caller queues the flash (M997) afterwards.
 */
export function pushInlineFile(printerId, { buffer, destPath, onProgress }) {
  return new Promise((resolve, reject) => {
    const ws = printerSockets.get(printerId);
    if (!ws || ws.readyState !== ws.OPEN) {
      reject(Object.assign(new Error('Printer is not connected'), { status: 409 }));
      return;
    }
    if (inlineSessions.has(printerId)) {
      reject(Object.assign(new Error('A firmware transfer is already in progress'), { status: 409 }));
      return;
    }

    const fileId = nextCommandId();
    const session = { fileId, buffer, destPath, onProgress, resolve, reject, sentBytes: 0, timer: null };
    session.timer = setTimeout(
      () => endInlineSession(printerId, new Error('Firmware transfer timed out')),
      INLINE_TRANSFER_TIMEOUT_MS,
    );
    inlineSessions.set(printerId, session);

    // The firmware does NOT verify this hash on the inline path (it only writes
    // the streamed bytes), so an opaque random token is sufficient.
    const hash = randomBytes(16).toString('base64');
    const cmd = {
      command: 'START_INLINE_DOWNLOAD',
      kwargs: { path: destPath, orig_size: buffer.length, team_id: 1, hash },
    };
    try {
      ws.send('J' + hexId(fileId) + JSON.stringify(cmd));
      logger.info(`[connect-ws] → ${printerId} START_INLINE_DOWNLOAD ${destPath} (${buffer.length} B, file_id ${fileId})`);
    } catch (e) {
      endInlineSession(printerId, e);
    }
  });
}

/** Serve a printer-requested [start,end] (inclusive) range as T-framed chunks. */
function serveInlineRange(printerId, start, end) {
  const session = inlineSessions.get(printerId);
  if (!session) return;
  const ws = printerSockets.get(printerId);
  if (!ws || ws.readyState !== ws.OPEN) {
    endInlineSession(printerId, new Error('Printer disconnected mid-transfer'));
    return;
  }

  const lo = Math.max(0, Number(start) || 0);
  const hi = Math.min(Number(end), session.buffer.length - 1);
  if (Number.isNaN(hi) || hi < lo) return;

  const header = Buffer.from('T' + hexId(session.fileId), 'ascii');
  try {
    for (let off = lo; off <= hi; off += INLINE_SUBFRAME) {
      const sliceEnd = Math.min(off + INLINE_SUBFRAME - 1, hi);
      ws.send(Buffer.concat([header, session.buffer.subarray(off, sliceEnd + 1)]));
    }
  } catch (e) {
    endInlineSession(printerId, e);
    return;
  }

  if (hi + 1 > session.sentBytes) {
    session.sentBytes = hi + 1;
    try { session.onProgress?.(session.sentBytes); } catch { /* ignore */ }
  }
  // The final segment ends at orig_size-1: the printer writes+syncs and stops
  // requesting, so this is our completion signal.
  if (hi >= session.buffer.length - 1) {
    endInlineSession(printerId);
  }
}

function sendCommandWs(printerId, command) {
  const ws = printerSockets.get(printerId);
  if (!ws || ws.readyState !== ws.OPEN) return false;
  try {
    ws.send(frameCommand(command, nextCommandId()));
    logger.info(`[connect-ws] → ${printerId} command ${command.command}${command.kwargs?.gcode ? ' ' + command.kwargs.gcode : ''}`);
    return true;
  } catch (e) {
    logger.error(`[connect-ws] send to ${printerId} failed: ${e.message}`);
    return false;
  }
}

// Push a command to every connected printer (catalog-change notifications).
function broadcastCommandWs(command) {
  let n = 0;
  for (const printerId of printerSockets.keys()) {
    if (sendCommandWs(printerId, command)) n += 1;
  }
  if (n > 0) logger.info(`[connect-ws] broadcast ${command.command} to ${n} printer(s)`);
}

// Printers currently receiving a streamed catalog dump (debounce: ignore the
// printer's per-telemetry re-requests while a stream is in flight).
const dumpStreaming = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stream the whole catalog to a printer as back-to-back CATALOG_RESP pages
// (~40ms apart) instead of one page per telemetry round-trip, so the on-USB
// cache builds in a few seconds. The firmware ingests pages in order (TCP) and
// commits on the final (more=false) page.
async function streamCatalogDump(printerId) {
  if (dumpStreaming.has(printerId)) return;
  dumpStreaming.add(printerId);
  try {
    const { version, items } = await buildFullCatalogDump();
    const size = CATALOG_DUMP_PAGE_SIZE;
    const pages = Math.max(1, Math.ceil(items.length / size));
    logger.info(`[connect-ws] streaming catalog dump to ${printerId}: ${items.length} spools / ${pages} pages (v${version})`);
    for (let p = 0; p < pages; p++) {
      const slice = items.slice(p * size, p * size + size);
      const more = p + 1 < pages;
      const ok = sendCommandWs(printerId, {
        command: 'CATALOG_RESP', kwargs: { level: 'dump', page: p, more, version, items: slice },
      });
      if (!ok) {
        logger.warn(`[connect-ws] catalog dump to ${printerId} aborted (socket gone) at page ${p}`);
        return;
      }
      await sleep(40);
    }
    logger.info(`[connect-ws] catalog dump to ${printerId} complete`);
  } catch (e) {
    logger.error(`[connect-ws] catalog dump to ${printerId} failed: ${e.message}`);
  } finally {
    dumpStreaming.delete(printerId);
  }
}

async function handleMessage(printerId, raw) {
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    logger.warn(`[connect-ws] non-JSON message from ${printerId}`);
    return;
  }

  // Inline file-transfer chunk request (during a firmware push). The printer
  // sends these instead of telemetry while a transfer is active; serve the
  // requested byte range directly and skip the DB/telemetry path.
  if (body.transfer === 'inline') {
    const session = inlineSessions.get(printerId);
    if (session && Number(body.file_id) === session.fileId) {
      serveInlineRange(printerId, body.start, body.end);
    } else {
      logger.warn(`[connect-ws] inline request from ${printerId} with no matching session (file_id ${body?.file_id})`);
    }
    return;
  }

  // Re-fetch the printer per message so state-transition logic and any queued
  // command see fresh DB state (mirrors the HTTP path which re-auths each time).
  const printer = await getConnectPrinter(printerId);
  if (!printer) return;

  if (body.event) {
    logger.info(`[connect-ws] ← ${printerId} event ${body.event}`);
    await processEvent(printer, body);
  } else {
    // Telemetry. Process it for state, then push any pending/enrichment command.
    const cmd = await processTelemetry(printer, body);
    // A 'dump' catalog request is served by streaming ALL pages back-to-back
    // (much faster than one page per telemetry); ignore the single-page reply.
    if (body.catalog_req?.level === 'dump') {
      streamCatalogDump(printerId).catch((e) =>
        logger.error(`[connect-ws] dump stream error for ${printerId}: ${e.message}`));
    } else if (cmd) {
      sendCommandWs(printerId, cmd);
    }
  }
}

export function initConnectWs(httpServer) {
  // noServer: we route the HTTP 'upgrade' event ourselves so socket.io (the UI
  // transport) keeps handling its own path.
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: () => 'prusa-connect', // firmware requires this echoed back
  });

  httpServer.on('upgrade', async (req, socket, head) => {
    const url = req.url || '';
    if (!url.startsWith('/p/ws')) return; // not ours — let socket.io handle it

    const fingerprint = req.headers['fingerprint'];
    const token = req.headers['token'];
    let auth = null;
    try {
      auth = await authenticateConnectRequest(fingerprint, token);
    } catch (e) {
      logger.error(`[connect-ws] auth error: ${e.message}`);
    }
    if (!auth) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const printerId = auth.printer.printerId;
      const prev = printerSockets.get(printerId);
      if (prev && prev !== ws) {
        try { prev.close(); } catch { /* ignore */ }
      }
      printerSockets.set(printerId, ws);
      logger.info(`[connect-ws] printer ${printerId} connected`);

      // Tell the printer the current catalog version so it can refresh its on-USB
      // cache if it changed (or expired) while the printer was offline.
      catalogChangedCommand()
        .then((cmd) => sendCommandWs(printerId, cmd))
        .catch((e) => logger.warn(`[connect-ws] catalog version push failed: ${e.message}`));

      ws.on('message', (data) =>
        handleMessage(printerId, data).catch((e) =>
          logger.error(`[connect-ws] message error for ${printerId}: ${e.message}`),
        ),
      );
      ws.on('close', () => {
        if (printerSockets.get(printerId) === ws) printerSockets.delete(printerId);
        // A firmware transfer cannot survive a reconnect (the firmware resets
        // its download state), so fail any in-flight session.
        endInlineSession(printerId, new Error('Printer disconnected'));
        logger.info(`[connect-ws] printer ${printerId} disconnected`);
      });
      ws.on('error', (e) => logger.error(`[connect-ws] socket error ${printerId}: ${e.message}`));
    });
  });

  registerWsCommandSender(sendCommandWs);
  registerWsBroadcaster(broadcastCommandWs);
  logger.info('[connect-ws] /p/ws WebSocket server ready');
}

// Test seam: lets the inline-transfer protocol be driven without a real
// printer/DB by registering a fake socket and feeding it messages. Not used by
// production code.
export const __test = { printerSockets, handleMessage };
