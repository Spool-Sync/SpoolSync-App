import { Server } from 'socket.io';
import logger, { SKIP_DB } from '../middleware/logger.js';
import { resolveBearer, hasPermissions } from '../middleware/auth.js';
import { ALL_PERMISSIONS } from '../utils/permissions.js';
import * as esp32DeviceService from '../services/esp32DeviceService.js';
import { reconcileAllConnectServerHolders } from '../services/connectServerService.js';
import { saveLog } from '../services/logService.js';
import { subscribeToFrames } from '../services/cameraService.js';
import { PrismaClient } from '@prisma/client';
import { toPublicPrinter } from '../utils/printerSerializer.js';

const prisma = new PrismaClient();

// ── Authorisation model ──────────────────────────────────────────────────────
//
// Every socket must authenticate in the handshake (io.use below):
//   - users and integrations: the same JWT or `ss_` API token as the REST API,
//     in `auth: { token }` (or an `Authorization: Bearer …` header);
//   - ESP32 scale devices: their `dev_` device token, in `auth: { deviceToken }`,
//     an `X-Device-Token` header, or the `deviceToken` query parameter (for
//     Engine.IO v3 firmware that cannot send a Socket.IO auth payload).
// With ESP32_ALLOW_LEGACY_REPORTS=true a credential-less socket is let in as a
// "legacy device" that can only send esp32:report for a token-less device.
//
// Server → client events are never broadcast to everyone. Each event is sent
// to the room of the view permission that guards the same data over REST, and
// a socket joins only the rooms its principal holds. Device sockets join none.

/** Room for sockets whose principal holds `perm`. */
export const permRoom = (perm) => `perm:${perm}`;
/** Every user or API-token socket (not devices). */
export const AUTHENTICATED_ROOM = 'authenticated';
/** Super-admins only — where unmapped events go, so a new event fails closed. */
export const SUPERADMIN_ROOM = 'superadmin';

// Event-name prefix → the permission needed to receive it.
const EVENT_PERMISSIONS = {
  printer: 'printers:view',
  camera: 'printers:view',
  timelapse: 'printers:view',
  spool: 'spools:view',
  inventory: 'spools:view',
  filamentType: 'filament_types:view',
  order: 'orders:view',
  storageLocation: 'storage:view',
  holder: 'spool_holders:view',
  ingest: 'spool_holders:view',
  esp32Device: 'esp32_devices:view',
};
// Events any authenticated user may receive. (Logs are not broadcast: reading
// them needs logs:view through GET /api/v1/logs.)
const AUTHENTICATED_EVENTS = new Set();

// Printer records broadcast to clients must never carry secrets
// (printerTokenHash, prusaConnectToken, …): serialize them on the way out.
const PRINTER_RECORD_EVENTS = new Set(['printer:created', 'printer:updated']);

const warnedUnmapped = new Set();

/** The room an event is delivered to. */
export function roomForEvent(event) {
  if (AUTHENTICATED_EVENTS.has(event)) return AUTHENTICATED_ROOM;
  const perm = EVENT_PERMISSIONS[String(event).split(':')[0]];
  if (perm) return permRoom(perm);
  if (!warnedUnmapped.has(event)) {
    warnedUnmapped.add(event);
    logger.warn(`[ws] event "${event}" has no permission mapping; sending to super-admins only`);
  }
  return SUPERADMIN_ROOM;
}

const VIEW_PERMISSIONS = ALL_PERMISSIONS.filter((p) => p.endsWith(':view'));

/** The rooms a principal's socket joins. */
export function roomsFor(principal) {
  if (!principal || principal.type === 'device') return [];
  const rooms = [AUTHENTICATED_ROOM];
  if (principal.type === 'user' && principal.isSuperAdmin) rooms.push(SUPERADMIN_ROOM);
  for (const perm of VIEW_PERMISSIONS) {
    if (hasPermissions(principal, perm)) rooms.push(permRoom(perm));
  }
  return rooms;
}

// ── client:log limits ────────────────────────────────────────────────────────
const LOG_MAX_MESSAGE = 4000; // characters
const LOG_MAX_META = 4000; // characters of JSON
const LOG_RATE_LIMIT = 30; // entries …
const LOG_RATE_WINDOW_MS = 10_000; // … per window, per socket
const LOG_LEVELS = new Set(['info', 'warn', 'error']);
const LOG_PLATFORMS = new Set(['web', 'ios', 'android', 'mobile']);

/** A client log entry made safe to store: capped, single-line, tagged with its sender. */
export function sanitizeClientLog(payload, principal) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const level = p.level === 'log' ? 'info' : LOG_LEVELS.has(p.level) ? p.level : 'info';
  let message =
    typeof p.message === 'string'
      ? p.message
      : Array.isArray(p.args)
        ? p.args.map((a) => String(a)).join(' ')
        : String(p.args ?? '');
  if (message.length > LOG_MAX_MESSAGE) message = message.slice(0, LOG_MAX_MESSAGE) + '…[truncated]';
  const platform = LOG_PLATFORMS.has(p.platform) ? p.platform : 'web';

  let clientMeta = null;
  if (p.meta !== undefined && p.meta !== null) {
    try {
      const json = JSON.stringify(p.meta);
      clientMeta = json.length <= LOG_MAX_META ? JSON.parse(json) : { truncated: json.slice(0, LOG_MAX_META) };
    } catch {
      clientMeta = null;
    }
  }
  // The sender is set by the server and cannot be supplied by the client.
  const sender =
    principal?.type === 'api_token'
      ? { type: 'api_token', tokenId: principal.tokenId, userId: principal.userId ?? null }
      : { type: 'user', userId: principal?.userId ?? null };
  const meta = { client: clientMeta, sender };
  return { level, message, platform, meta };
}

/** A small per-socket fixed-window limiter. */
function rateLimiter(limit, windowMs, now = Date.now) {
  let windowStart = 0;
  let count = 0;
  return () => {
    const t = now();
    if (t - windowStart >= windowMs) {
      windowStart = t;
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}

// ── Dependencies (overridable in tests) ──────────────────────────────────────
const defaultDeps = {
  resolveBearer,
  validateDeviceToken: esp32DeviceService.validateDeviceToken,
  authorizeReport: esp32DeviceService.authorizeReport,
  findDeviceByUniqueId: esp32DeviceService.findByUniqueDeviceId,
  report: esp32DeviceService.report,
  setDevicePresence: esp32DeviceService.setPresence,
  reconcile: reconcileAllConnectServerHolders,
  saveLog,
  subscribeToFrames,
  findPrinterCamera: (printerId) =>
    prisma.printer.findUnique({ where: { printerId }, select: { cameraUrl: true } }),
  legacyReportsAllowed: esp32DeviceService.legacyReportsAllowed,
  reconcileDebounceMs: 250,
};

function bearerFromHeaders(headers = {}) {
  const auth = headers.authorization ?? '';
  return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null;
}

function firstString(...values) {
  for (const v of values) if (typeof v === 'string' && v) return v;
  return null;
}

/** The principal of a handshake, or null. */
async function authenticateHandshake(handshake, deps) {
  const auth = handshake.auth ?? {};
  const headers = handshake.headers ?? {};
  const query = handshake.query ?? {};

  const bearer = firstString(auth.token, bearerFromHeaders(headers));
  const deviceToken = firstString(
    auth.deviceToken,
    headers['x-device-token'],
    query.deviceToken,
    bearer?.startsWith('dev_') ? bearer : null,
  );

  if (deviceToken) {
    const device = await deps.validateDeviceToken(deviceToken);
    return device ? { type: 'device', device, deviceToken } : null;
  }
  if (bearer) return deps.resolveBearer(bearer);
  // Opt-in stop-gap (ESP32_ALLOW_LEGACY_REPORTS=true) for scale firmware that
  // predates device tokens: the socket may only send esp32:report, and only
  // for a registered device that has no token yet (see authorizeReport).
  if (deps.legacyReportsAllowed()) return { type: 'device', device: null, legacy: true };
  return null;
}

/** When the principal's credential stops being valid (ms epoch), or null. */
function expiryOf(principal) {
  if (principal?.jwt?.exp) return principal.jwt.exp * 1000;
  if (principal?.expiresAt) return new Date(principal.expiresAt).getTime();
  return null;
}

const describe = (principal) =>
  principal.type === 'device'
    ? principal.legacy
      ? 'legacy-device'
      : `device:${principal.device.uniqueDeviceId}`
    : principal.type === 'api_token'
      ? `token:${principal.prefix ?? principal.tokenId}`
      : `user:${principal.userId}`;

let io = null;
let server = null;

export function initWebsocket(httpServer, overrides = {}) {
  const deps = { ...defaultDeps, ...overrides };

  server = new Server(httpServer, {
    cors: false,
    allowEIO3: true,
    // Don't let engine.io destroy non-socket.io upgrades — the printer Connect
    // transport (raw ws on /p/ws, see connectWs.js) shares this HTTP server.
    destroyUpgrade: false,
  });

  // Unauthenticated sockets are refused before any handler (or DB work) runs.
  server.use(async (socket, next) => {
    try {
      const principal = await authenticateHandshake(socket.handshake, deps);
      if (!principal) {
        const err = new Error('Unauthorized');
        err.data = { code: 'UNAUTHORIZED' };
        return next(err);
      }
      socket.data.principal = principal;
      return next();
    } catch (err) {
      logger.error(`[ws] handshake auth failed: ${err.message}`);
      const e = new Error('Unauthorized');
      e.data = { code: 'UNAUTHORIZED' };
      return next(e);
    }
  });

  // Coalesce the connect-time holder reconcile: many sockets opening at once
  // (or reconnect storms) run it once.
  let reconcileTimer = null;
  const scheduleReconcile = () => {
    if (reconcileTimer) return;
    reconcileTimer = setTimeout(() => {
      Promise.resolve()
        .then(() => deps.reconcile())
        .catch((err) => logger.error(`[ws] holder reconcile failed: ${err.message}`))
        .finally(() => {
          reconcileTimer = null;
        });
    }, deps.reconcileDebounceMs);
    reconcileTimer.unref?.();
  };

  server.on('connection', (socket) => {
    const principal = socket.data.principal;
    const who = describe(principal);
    const isDevice = principal.type === 'device';
    logger.info(`WebSocket client connected: ${socket.id} (${who})`);

    for (const room of roomsFor(principal)) socket.join(room);

    // Drop the socket when its credential expires; the client reconnects with
    // a fresh token (or is refused).
    const exp = expiryOf(principal);
    let expiryTimer = null;
    if (exp) {
      const ms = Math.min(Math.max(exp - Date.now(), 0), 2 ** 31 - 1);
      expiryTimer = setTimeout(() => socket.disconnect(true), ms);
      expiryTimer.unref?.();
    }

    // Reconcile connect_server printer holder counts when a UI client connects
    // so it shows the correct slot layout immediately after opening.
    if (!isDevice && hasPermissions(principal, 'printers:view')) scheduleReconcile();

    socket.onAny((event, ...args) => {
      if (event === 'client:log') return; // stored below, rate limited
      // Event names only: payloads can carry client data.
      logger.debug(`[ws:any] socket=${socket.id.slice(0, 6)} ${who} event=${event}`);
    });

    // ── ESP32 presence ─────────────────────────────────────────────────────
    // A device socket marks its board online while it stays open. A token
    // socket is known at connect; a legacy (token-less) one from its first
    // accepted report.
    let presenceDeviceId = null;
    const markDeviceOnline = (deviceId) => {
      if (presenceDeviceId || !deviceId) return;
      presenceDeviceId = deviceId;
      Promise.resolve()
        .then(() => deps.setDevicePresence(deviceId, socket.id, true))
        .catch((err) => logger.error(`[ws] device presence failed: ${err.message}`));
    };
    if (isDevice) markDeviceOnline(principal.device?.deviceId);

    // Per-socket camera unsubscribe functions: printerId → unsubFn
    const cameraUnsubs = new Map();

    socket.on('disconnect', () => {
      logger.info(`WebSocket client disconnected: ${socket.id} (${who})`);
      if (presenceDeviceId) {
        Promise.resolve()
          .then(() => deps.setDevicePresence(presenceDeviceId, socket.id, false))
          .catch((err) => logger.error(`[ws] device presence failed: ${err.message}`));
      }
      if (expiryTimer) clearTimeout(expiryTimer);
      for (const unsub of cameraUnsubs.values()) unsub();
      cameraUnsubs.clear();
    });

    // ── Live camera feed (needs printers:view) ─────────────────────────────
    socket.on('camera:subscribe', async ({ printerId } = {}) => {
      if (typeof printerId !== 'string' || !printerId) return;
      if (!hasPermissions(principal, 'printers:view')) {
        logger.warn(`[ws:camera] ${who} refused camera:subscribe (no printers:view)`);
        return;
      }
      try {
        // Unsubscribe any existing subscription for this printer on this socket
        cameraUnsubs.get(printerId)?.();
        cameraUnsubs.delete(printerId);

        const printer = await deps.findPrinterCamera(printerId);
        if (!printer?.cameraUrl || !socket.connected) return;

        const unsub = deps.subscribeToFrames(printerId, printer.cameraUrl, (frame) => {
          if (!socket.connected) return;
          socket.emit('camera:frame', {
            printerId,
            data: Buffer.isBuffer(frame) ? frame.toString('base64') : String(frame),
          });
        });

        cameraUnsubs.set(printerId, unsub);
        logger.info(`[ws:camera] socket=${socket.id.slice(0, 6)} ${who} subscribed to printer=${printerId}`);
      } catch (err) {
        logger.error(`[ws:camera] subscribe failed: ${err.message}`);
      }
    });

    socket.on('camera:unsubscribe', ({ printerId } = {}) => {
      if (typeof printerId !== 'string' || !printerId) return;
      cameraUnsubs.get(printerId)?.();
      cameraUnsubs.delete(printerId);
    });

    // ── Client logs (web + mobile): users and API tokens only ──────────────
    const allowLog = rateLimiter(LOG_RATE_LIMIT, LOG_RATE_WINDOW_MS);
    let droppedLogs = 0;
    socket.on('client:log', (payload) => {
      if (isDevice) return;
      if (!allowLog()) {
        if (droppedLogs++ === 0) logger.warn(`[ws] client:log rate limit hit for ${who}; dropping entries`);
        return;
      }
      droppedLogs = 0;
      const entry = sanitizeClientLog(payload, principal);
      const sender = entry.meta.sender.userId ?? entry.meta.sender.tokenId ?? 'unknown';
      const line = entry.message.replace(/[\r\n]+/g, ' ');
      const fn = entry.level === 'error' ? logger.error : entry.level === 'warn' ? logger.warn : logger.info;
      // Printed for operators, but kept out of the DB as a 'server' entry —
      // the tagged client entry below is the stored copy.
      fn.call(logger, `[client:${sender}][${entry.platform}] ${line}`, { [SKIP_DB]: true });

      Promise.resolve()
        .then(() => deps.saveLog({ ...entry, socketId: socket.id }))
        .catch((err) => logger.error(`[ws] log persist failed: ${err.message}`));
    });

    // ── ESP32 report ───────────────────────────────────────────────────────
    // A device socket reports for its own device. A user/API-token socket may
    // report for a registered device only with esp32_devices:edit. Anything
    // else is refused. The optional ack receives { ok, error? }.
    socket.on('esp32:report', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const body = payload && typeof payload === 'object' ? payload : {};
        let device = null;
        if (isDevice) {
          device = await deps.authorizeReport({
            deviceToken: firstString(body.deviceToken) ?? principal.deviceToken,
            uniqueDeviceId: body.uniqueDeviceId,
          });
        } else if (body.deviceToken) {
          device = await deps.authorizeReport({ deviceToken: body.deviceToken, uniqueDeviceId: body.uniqueDeviceId });
        } else if (hasPermissions(principal, 'esp32_devices:edit')) {
          device = await deps.findDeviceByUniqueId(body.uniqueDeviceId);
        }
        if (!device) {
          logger.warn(`[ws:esp32:report] refused from ${who} for device=${String(body.uniqueDeviceId).slice(0, 64)}`);
          socket.emit('esp32:report_error', { error: 'Unauthorized' });
          return reply({ ok: false, error: 'Unauthorized' });
        }
        logger.info(`[ws:esp32:report] socket=${socket.id.slice(0, 6)} ${who} device=${device.uniqueDeviceId}`);
        if (isDevice) markDeviceOnline(device.deviceId);
        await deps.report(device, body);
        reply({ ok: true });
      } catch (err) {
        logger.error(`[esp32:report] ${err.message}`, { stack: err.stack });
        reply({ ok: false, error: 'Report failed' });
      }
    });
  });

  // getIO() hands services this permission-routed broadcaster instead of the
  // raw server, so `getIO()?.emit(event, data)` never reaches everyone.
  io = {
    emit(event, ...args) {
      const out = PRINTER_RECORD_EVENTS.has(event) ? args.map(toPublicPrinter) : args;
      return server.to(roomForEvent(event)).emit(event, ...out);
    },
  };

  logger.info('WebSocket server initialized');
  return server;
}

/** The permission-routed broadcaster: `.emit(event, payload)` goes to authorised sockets only. */
export function getIO() {
  return io;
}

/** Close the Socket.IO server (tests). */
export async function closeWebsocket() {
  if (server) await new Promise((resolve) => server.close(() => resolve()));
  server = null;
  io = null;
}
