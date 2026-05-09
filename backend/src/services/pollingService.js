import { PrismaClient } from '@prisma/client';
import { syncStatus } from './printerService.js';
import { getIO } from '../websocket/index.js';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();

const POLL_INTERVAL_MS = parseInt(process.env.PRINTER_POLL_INTERVAL_MS ?? '30000', 10);
// connect_server printers are considered offline if no telemetry received within this window
const CONNECT_STALE_MS = parseInt(process.env.CONNECT_STALE_TIMEOUT_MS ?? '120000', 10); // 2 minutes

let intervalHandle = null;

export function startPolling() {
  if (intervalHandle) return;

  logger.info(`[polling] Printer sync every ${POLL_INTERVAL_MS / 1000}s`);

  intervalHandle = setInterval(async () => {
    let printers;
    try {
      printers = await prisma.printer.findMany({ select: { printerId: true, name: true } });
    } catch (err) {
      logger.error(`[polling] Failed to fetch printers: ${err.message}`);
      return;
    }

    for (const printer of printers) {
      try {
        const updated = await syncStatus(printer.printerId);
        await checkConnectStaleness(updated);
      } catch (err) {
        logger.error(`[polling] Unhandled error syncing ${printer.name}: ${err.message}`);
      }
    }
  }, POLL_INTERVAL_MS);
}

export function stopPolling() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

async function checkConnectStaleness(printer) {
  if (printer?.connectMode !== 'connect_server') return;
  if (printer.status === 'OFFLINE') return; // already marked

  const lastSeen = printer.currentJobDetails?.lastTelemetryAt;
  if (!lastSeen) return; // never heard from — let it sit as UNKNOWN until first contact

  const age = Date.now() - new Date(lastSeen).getTime();
  if (age < CONNECT_STALE_MS) return;

  logger.warn(`[polling] connect_server printer ${printer.name} stale (last seen ${Math.round(age / 1000)}s ago) — marking OFFLINE`);
  await prisma.printer.update({
    where: { printerId: printer.printerId },
    data: { status: 'OFFLINE' },
  });
  getIO()?.emit('printer:status_update', { printerId: printer.printerId, status: 'OFFLINE' });
}

