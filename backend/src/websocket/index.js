import { Server } from 'socket.io';
import logger from '../middleware/logger.js';
import * as esp32DeviceService from '../services/esp32DeviceService.js';
import { reconcileAllConnectServerHolders } from '../services/connectServerService.js';
import { saveLog } from '../services/logService.js';
import { subscribeToFrames } from '../services/cameraService.js';
import { PrismaClient } from '@prisma/client';
import { toPublicPrinter } from '../utils/printerSerializer.js';

const prisma = new PrismaClient();

let io = null;

const PRINTER_RECORD_EVENTS = new Set(['printer:created', 'printer:updated']);

export function initWebsocket(httpServer) {
  io = new Server(httpServer, {
    cors: false,
    allowEIO3: true,
    // Don't let engine.io destroy non-socket.io upgrades — the printer Connect
    // transport (raw ws on /p/ws, see connectWs.js) shares this HTTP server.
    destroyUpgrade: false,
  });

  // Printer records broadcast to every client must never carry secrets
  // (printerTokenHash, prusaConnectToken, …): serialize them on the way out.
  const rawEmit = io.emit.bind(io);
  io.emit = (event, ...args) =>
    rawEmit(event, ...(PRINTER_RECORD_EVENTS.has(event) ? args.map(toPublicPrinter) : args));

  io.on('connection', (socket) => {
    logger.info(`WebSocket client connected: ${socket.id}`);

    // Reconcile connect_server printer holder counts on every client connect
    // so the UI reflects the correct slot layout immediately after opening.
    reconcileAllConnectServerHolders().catch(err =>
      logger.error(`[ws] holder reconcile failed: ${err.message}`)
    );

    socket.onAny((event, ...args) => {
      // Event names only: payloads can carry client data and are not stored.
      logger.debug(`[ws:any] socket=${socket.id.slice(0, 6)} event=${event}`);
    });

    // Per-socket camera unsubscribe functions: printerId → unsubFn
    const cameraUnsubs = new Map();

    socket.on('disconnect', () => {
      logger.info(`WebSocket client disconnected: ${socket.id}`);
      for (const unsub of cameraUnsubs.values()) unsub();
      cameraUnsubs.clear();
    });

    // ── Live camera feed ───────────────────────────────────────────────────
    socket.on('camera:subscribe', async ({ printerId } = {}) => {
      if (!printerId) return;
      // Unsubscribe any existing subscription for this printer on this socket
      cameraUnsubs.get(printerId)?.();

      const printer = await prisma.printer.findUnique({
        where: { printerId },
        select: { cameraUrl: true },
      });
      if (!printer?.cameraUrl) return;

      const unsub = subscribeToFrames(printerId, printer.cameraUrl, (frame) => {
        if (!socket.connected) return;
        socket.emit('camera:frame', {
          printerId,
          data: frame.toString('base64'),
        });
      });

      cameraUnsubs.set(printerId, unsub);
      logger.info(`[ws:camera] socket=${socket.id.slice(0, 6)} subscribed to printer=${printerId}`);
    });

    socket.on('camera:unsubscribe', ({ printerId } = {}) => {
      if (!printerId) return;
      cameraUnsubs.get(printerId)?.();
      cameraUnsubs.delete(printerId);
    });

    // Forward client logs (web + mobile) — persist to DB and broadcast for live UI
    socket.on('client:log', (payload) => {
      // Support both old { level, args[] } and new { level, message, platform, meta }
      const level = payload.level ?? 'info';
      const message = payload.message ?? (Array.isArray(payload.args) ? payload.args.join(' ') : String(payload.args ?? ''));
      const platform = payload.platform ?? 'web';
      const meta = payload.meta ?? null;

      const fn = level === 'error' ? logger.error : level === 'warn' ? logger.warn : logger.info;
      fn.call(logger, `[client:${socket.id.slice(0, 6)}][${platform}] ${message}`);

      // Not broadcast: Socket.IO clients are not authenticated, and reading
      // logs needs logs:view (GET /api/v1/logs).
      saveLog({ level, message, platform, meta, socketId: socket.id })
        .catch((err) => logger.error(`[ws] log persist failed: ${err.message}`));
    });

    // ESP32 firmware reports over WebSocket instead of HTTP POST for lower latency.
    socket.on('esp32:report', async (payload) => {
      try {
        logger.info(`[ws:esp32:report] received from socket=${socket.id.slice(0, 6)} device=${payload?.uniqueDeviceId} channels=${JSON.stringify(payload?.channels)}`);
        await esp32DeviceService.report(payload.uniqueDeviceId, payload);
      } catch (err) {
        logger.error(`[esp32:report] ${err.message}`, { stack: err.stack });
      }
    });
  });

  logger.info('WebSocket server initialized');
  return io;
}

export function getIO() {
  return io;
}
