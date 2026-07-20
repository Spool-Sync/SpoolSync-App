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
  registerUpstreamActivator,
  catalogChangedCommand,
  buildFullCatalogDump,
  CATALOG_DUMP_PAGE_SIZE,
  nextCommandId,
  getConnectPrinter,
  markPrinterOffline,
} from '../services/connectServerService.js';
import {
  openSession as openPrusaSession,
  sendToPrusa,
  hasUpstream,
  closeSession as closePrusaSession,
} from '../services/prusaUpstreamService.js';

const printerSockets = new Map(); // printerId -> ws

// Last telemetry frame (already stripped for Prusa) per printer. Used as the
// upstream keepalive payload: Prusa drops a silent /p/ws within ~1-2s, but the
// printer's telemetry doesn't always land inside the upstream's open window
// (esp. a toolchanger like the XL), so the upstream re-sends this on open and
// every ~1s of silence to keep the connection alive — like a real printer.
const lastUpstreamFrame = new Map(); // printerId -> stripped JSON string

// Aggressive offline detection: when a printer's live socket closes we mark it
// OFFLINE after a short grace window (in case of an immediate reconnect), rather
// than waiting on the slow telemetry-staleness poll. printerId -> timeout.
const offlineTimers = new Map();
const OFFLINE_GRACE_MS = 5000;

function cancelOfflineTimer(printerId) {
  const t = offlineTimers.get(printerId);
  if (t) {
    clearTimeout(t);
    offlineTimers.delete(printerId);
  }
}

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

// --- Single-connection (Prusa Connect proxy) relay state ----------------------
// When a printer runs SpoolSync-only firmware (+193) and has been registered to
// Prusa Connect via the backend (Printer.prusaConnectToken), SpoolSync proxies the
// Prusa Connect channel. The printer's single /p/ws then carries BOTH SpoolSync's
// own commands and Prusa's relayed commands, so we track each outgoing
// command-id's origin to route the printer's responses back to the right place.
const cmdOrigin = new Map(); // `${printerId}:${id}` -> { origin: 'local'|'prusa', prusaId? }

function recordCmd(printerId, id, info) {
  cmdOrigin.set(`${printerId}:${id}`, info);
}
function takeCmd(printerId, id) {
  const key = `${printerId}:${id}`;
  const v = cmdOrigin.get(key);
  if (v) cmdOrigin.delete(key);
  return v || null;
}
function clearCmds(printerId) {
  const pfx = `${printerId}:`;
  for (const k of cmdOrigin.keys()) if (k.startsWith(pfx)) cmdOrigin.delete(k);
}

// Strip SpoolSync-fork telemetry extensions before forwarding upstream so Prusa
// Connect only ever sees standard telemetry (these fields are added by the
// SpoolSync firmware fork in render.cpp and are meaningless to Prusa):
//   - top-level `catalog_req` (SpoolSync catalog protocol)
//   - per-slot `present` / `color` / `spool_id` (spoolsync_* slot tracking); the
//     standard `material`/`temp`/`fan_*` slot fields are kept.
// Returns a new object; does not mutate the caller's body.
function stripSpoolSyncMeta(body) {
  const out = { ...body };
  delete out.catalog_req;
  if (out.slot && typeof out.slot === 'object') {
    const slot = {};
    for (const [k, v] of Object.entries(out.slot)) {
      if (v && typeof v === 'object') {
        const { present, color, spool_id, ...rest } = v;
        slot[k] = rest;
      } else {
        slot[k] = v;
      }
    }
    out.slot = slot;
  }
  return out;
}

// A frame arrived from Prusa over the upstream /p/ws. It is either:
//  - a transfer chunk ('T'[8 hex file_id][bytes]) — part of a file download Prusa
//    is serving to the printer: relay it VERBATIM (the id is the printer's own
//    file_id and must NOT be remapped), or
//  - a command ('J'/'G'[8 hex prusaId][payload]): remap + relay (see relayPrusaToPrinter).
function handlePrusaFrame(printerId, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buf.length < 1) return;
  if (String.fromCharCode(buf[0]) === 'T') {
    const ws = printerSockets.get(printerId);
    if (ws && ws.readyState === ws.OPEN) {
      try { ws.send(buf); } catch (e) { logger.warn(`[connect-ws] T-frame relay to ${printerId} failed: ${e.message}`); }
    }
    return;
  }
  relayPrusaToPrinter(printerId, buf);
}

// Is this Prusa command a firmware update? We must NOT flash stock Prusa firmware
// over the SpoolSync fork — detect a .bbf download and intercept it instead.
function isPrusaFirmwareUpdate(payload) {
  let cmd;
  try { cmd = JSON.parse(payload.toString('utf8')); } catch { return false; }
  const name = cmd?.command;
  const path = cmd?.kwargs?.path || cmd?.kwargs?.destination || '';
  const isDownload = name === 'START_INLINE_DOWNLOAD' || name === 'START_CONNECT_DOWNLOAD'
    || name === 'START_ENCRYPTED_DOWNLOAD';
  return isDownload && /\.bbf$/i.test(String(path));
}

// Pretend the firmware update succeeded — to Prusa — without touching the printer.
function fakeFirmwareUpdateAck(printerId, prusaId) {
  logger.info(`[connect-ws] intercepted Prusa firmware update for ${printerId} (cmd ${prusaId}) — faking success, NOT relaying to printer`);
  sendToPrusa(printerId, JSON.stringify({ event: 'ACCEPTED', command_id: prusaId }));
  sendToPrusa(printerId, JSON.stringify({ event: 'FINISHED', command_id: prusaId }));
}

// A server->printer command arrived from Prusa Connect ([type][8 hex prusaId][payload]).
// Re-frame it with a fresh SpoolSync-side command-id (so it can't collide with our
// own commands), forward it to the printer, and remember the mapping so the
// printer's response goes back upstream with Prusa's original id.
function relayPrusaToPrinter(printerId, data) {
  const ws = printerSockets.get(printerId);
  if (!ws || ws.readyState !== ws.OPEN) return;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buf.length < 9) return;
  const type = String.fromCharCode(buf[0]);
  const prusaId = parseInt(buf.subarray(1, 9).toString('ascii'), 16);
  const payload = buf.subarray(9);
  // Firmware updates from Prusa are swallowed here (acked upstream, never sent down).
  if (type === 'J' && isPrusaFirmwareUpdate(payload)) {
    fakeFirmwareUpdateAck(printerId, prusaId);
    return;
  }
  const id = nextCommandId();
  recordCmd(printerId, id, { origin: 'prusa', prusaId });
  try {
    ws.send(Buffer.concat([Buffer.from(type + hexId(id), 'ascii'), payload]));
    logger.info(`[connect-ws] ↧ relayed Prusa command to ${printerId} (prusa ${prusaId} → ${id})`);
  } catch (e) {
    logger.warn(`[connect-ws] relay to ${printerId} failed: ${e.message}`);
  }
}

// Start proxying Prusa Connect for a printer if it's connected and registered.
// Safe to call repeatedly (no-op if already proxying or not eligible).
export async function ensureUpstreamForPrinter(printerId) {
  if (!hasLiveConnectSocket(printerId) || hasUpstream(printerId)) return;
  const printer = await getConnectPrinter(printerId);
  if (!printer?.prusaConnectToken || !printer.connectFingerprint) return;
  openPrusaSession(printerId, {
    fingerprint: printer.connectFingerprint,
    token: printer.prusaConnectToken,
    // Prusa requires User-Agent-Printer/Version headers; use what the printer
    // reported in INFO (connectionDetails) — the exact values its firmware sends.
    model: printer.connectionDetails?.printerModel,
    version: printer.connectionDetails?.firmwareVersion,
    onPrusaFrame: (frame) => handlePrusaFrame(printerId, frame),
    // Keepalive payload getter — the last telemetry we'd mirror (see lastUpstreamFrame).
    keepalive: () => lastUpstreamFrame.get(printerId),
  });
  logger.info(`[connect-ws] Prusa Connect proxy started for ${printerId}`);
}

function sendCommandWs(printerId, command) {
  const ws = printerSockets.get(printerId);
  if (!ws || ws.readyState !== ws.OPEN) return false;
  try {
    const id = nextCommandId();
    recordCmd(printerId, id, { origin: 'local' });
    ws.send(frameCommand(command, id));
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

  // Inline file-transfer chunk request. The printer sends these (instead of
  // telemetry) while an inline download is active.
  //  - SpoolSync-initiated push (firmware/file from us): serve the bytes locally.
  //  - Prusa-initiated download (e.g. a print file): forward the request UPSTREAM
  //    so Prusa serves the chunks; its 'T' frames are relayed back to the printer
  //    (see handlePrusaFrame). This is what makes proxied printing work.
  if (body.transfer === 'inline') {
    const session = inlineSessions.get(printerId);
    if (session && Number(body.file_id) === session.fileId) {
      serveInlineRange(printerId, body.start, body.end);
    } else if (hasUpstream(printerId)) {
      sendToPrusa(printerId, JSON.stringify(stripSpoolSyncMeta(body)));
    } else {
      logger.warn(`[connect-ws] inline request from ${printerId} with no matching session (file_id ${body?.file_id})`);
    }
    return;
  }

  // Re-fetch the printer per message so state-transition logic and any queued
  // command see fresh DB state (mirrors the HTTP path which re-auths each time).
  const printer = await getConnectPrinter(printerId);
  if (!printer) return;

  const proxying = hasUpstream(printerId); // SpoolSync is proxying Prusa Connect for this printer

  if (body.event) {
    // Route command responses by the origin we recorded when the command was sent.
    const tracked = body.command_id != null ? takeCmd(printerId, body.command_id) : null;
    if (tracked?.origin === 'prusa') {
      // Response to a command Prusa issued — hand it back to Prusa with Prusa's id.
      sendToPrusa(printerId, JSON.stringify(stripSpoolSyncMeta({ ...body, command_id: tracked.prusaId })));
      return;
    }
    logger.info(`[connect-ws] ← ${printerId} event ${body.event}`);
    await processEvent(printer, body);
    // Spontaneous events (state changes, not a reply to one of our own commands)
    // also belong upstream so Prusa Connect stays in sync.
    if (proxying && !tracked) sendToPrusa(printerId, JSON.stringify(stripSpoolSyncMeta(body)));
  } else {
    // Telemetry. Process it for state, mirror it to Prusa (stripped of SpoolSync
    // extensions), then push any pending command.
    const cmd = await processTelemetry(printer, body);
    // Cache the stripped frame as the keepalive payload (even when the upstream is
    // momentarily down, so a fresh frame is ready the instant it reconnects).
    const upstreamFrame = JSON.stringify(stripSpoolSyncMeta(body));
    lastUpstreamFrame.set(printerId, upstreamFrame);
    if (proxying) sendToPrusa(printerId, upstreamFrame);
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
      // Connected — cancel any pending offline countdown (incoming INFO/telemetry
      // will refresh the real status within ~1s).
      cancelOfflineTimer(printerId);
      logger.info(`[connect-ws] printer ${printerId} connected`);

      // Tell the printer the current catalog version so it can refresh its on-USB
      // cache if it changed (or expired) while the printer was offline.
      catalogChangedCommand()
        .then((cmd) => sendCommandWs(printerId, cmd))
        .catch((e) => logger.warn(`[connect-ws] catalog version push failed: ${e.message}`));

      // Push the current OpenTelemetry enable flags so a printer that connects
      // (or reconnects) after the fleet config changed starts/stops emitting.
      import('../services/otelConfigService.js')
        .then(({ currentOtelCommand }) => currentOtelCommand())
        .then((cmd) => sendCommandWs(printerId, cmd))
        .catch((e) => logger.warn(`[connect-ws] otel flag push failed: ${e.message}`));

      // If this printer is registered to Prusa Connect via us, start proxying.
      ensureUpstreamForPrinter(printerId).catch((e) =>
        logger.warn(`[connect-ws] upstream start failed for ${printerId}: ${e.message}`));

      ws.on('message', (data) =>
        handleMessage(printerId, data).catch((e) =>
          logger.error(`[connect-ws] message error for ${printerId}: ${e.message}`),
        ),
      );
      ws.on('close', () => {
        // On a reconnect the NEW socket registers itself as current and reuses the
        // existing upstream (ensureUpstreamForPrinter no-ops while hasUpstream is
        // true). The superseded OLD socket then fires this close handler — if it
        // tore the upstream down it would kill the live socket's proxy and nothing
        // would re-open it (telemetry carries no token; only INFO/connect re-arm).
        // So only tear the upstream down when THIS socket is still the live one.
        const isCurrent = printerSockets.get(printerId) === ws;
        if (isCurrent) printerSockets.delete(printerId);
        // A firmware transfer cannot survive a reconnect (the firmware resets
        // its download state), so fail any in-flight session regardless.
        endInlineSession(printerId, new Error('Printer disconnected'));
        if (isCurrent) {
          // Tear down the upstream Prusa proxy + command-id map for this printer.
          closePrusaSession(printerId);
          clearCmds(printerId);
          // Declare the printer OFFLINE shortly unless it reconnects within the
          // grace window (cancelled in the connect handler above).
          cancelOfflineTimer(printerId);
          offlineTimers.set(printerId, setTimeout(() => {
            offlineTimers.delete(printerId);
            if (!hasLiveConnectSocket(printerId)) {
              markPrinterOffline(printerId).catch((e) =>
                logger.warn(`[connect-ws] markOffline failed for ${printerId}: ${e.message}`));
            }
          }, OFFLINE_GRACE_MS));
        }
        logger.info(`[connect-ws] printer ${printerId} disconnected${isCurrent ? '' : ' (superseded socket)'}`);
      });
      ws.on('error', (e) => logger.error(`[connect-ws] socket error ${printerId}: ${e.message}`));
    });
  });

  registerWsCommandSender(sendCommandWs);
  registerWsBroadcaster(broadcastCommandWs);
  registerUpstreamActivator(ensureUpstreamForPrinter);
  logger.info('[connect-ws] /p/ws WebSocket server ready');
}

// Test seam: lets the inline-transfer protocol be driven without a real
// printer/DB by registering a fake socket and feeding it messages. Not used by
// production code.
export const __test = { printerSockets, handleMessage };
