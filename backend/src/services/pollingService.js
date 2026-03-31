import { PrismaClient } from '@prisma/client';
import { syncStatus, syncSlotSpoolIds } from './printerService.js';
import { captureSnapshot } from './cameraService.js';
import * as timelapseService from './timelapseService.js';
import { getIO } from '../websocket/index.js';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();

const POLL_INTERVAL_MS = parseInt(process.env.PRINTER_POLL_INTERVAL_MS ?? '30000', 10);
// connect_server printers are considered offline if no telemetry received within this window
const CONNECT_STALE_MS = parseInt(process.env.CONNECT_STALE_TIMEOUT_MS ?? '120000', 10); // 2 minutes
// Fast-check interval for printers currently paused for a timelapse frame
const TIMELAPSE_FAST_POLL_MS = 500;

let intervalHandle = null;
let timelapseIntervalHandle = null;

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
        await checkTimelapseCapture(updated);
        // Sync spool IDs from firmware back to DB so catalog selections on the
        // printer are reflected in SpoolSync without any manual action.
        // Non-fatal: syncSlotSpoolIds swallows its own errors.
        if (updated?.type === 'prusalink_buddy') {
          await syncSlotSpoolIds(printer.printerId);
        }
      } catch (err) {
        logger.error(`[polling] Unhandled error syncing ${printer.name}: ${err.message}`);
      }
    }
  }, POLL_INTERVAL_MS);

  // Fast loop: only runs checkTimelapseCapture for printers that are PAUSED
  // with timelapse enabled — so captures happen within ~3s of the printer pausing.
  timelapseIntervalHandle = setInterval(async () => {
    let candidates;
    try {
      candidates = await prisma.printer.findMany({
        where: { status: 'PAUSED' },
      });
    } catch {
      return;
    }

    for (const printer of candidates) {
      const cfg = printer.timelapseConfig;
      if (!cfg?.enabled || !printer.cameraUrl) continue;
      try {
        await checkTimelapseCapture(printer);
      } catch (err) {
        logger.error(`[timelapse fast-poll] Error for ${printer.printerId}: ${err.message}`);
      }
    }
  }, TIMELAPSE_FAST_POLL_MS);
}

export function stopPolling() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  if (timelapseIntervalHandle) {
    clearInterval(timelapseIntervalHandle);
    timelapseIntervalHandle = null;
  }
}

// Tracks printers currently mid-capture so the fast-poll doesn't re-enter
const capturingPrinters = new Set();

/**
 * After each poll cycle, check if the printer is paused for a timelapse snapshot.
 * If so: capture a frame, update the frame count, then resume the print.
 *
 * @param {object} printer - Printer record with timelapseConfig and status fields
 */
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

async function checkTimelapseCapture(printer) {
  if (!printer) return;
  if (!printer.cameraUrl) return;

  const cfg = printer.timelapseConfig;
  if (!cfg?.enabled) return;
  if (printer.status !== 'PAUSED') return;

  const cd = printer.connectionDetails;
  if (!cd?.base_url) return;

  // Prevent the 3 s fast-poll from starting a second capture while one is in flight
  if (capturingPrinters.has(printer.printerId)) return;

  // Confirm the printer is paused specifically for a timelapse frame.
  // The firmware sets timelapse_awaiting=true (exposed as state.flags.timelapse_paused)
  // via M9001 (After layer change G-code). Without this check a manual user pause
  // would also trigger a capture.
  // NOTE: the flag lives at /api/printer (OctoPrint-compat), not /api/v1/printer.
  let apiStatus = null;
  try {
    const res = await fetch(`${cd.base_url}/api/printer`, {
      headers: {
        'Accept': 'application/json',
        ...(cd.apiKey ? { 'X-Api-Key': cd.apiKey } : {}),
      },
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) apiStatus = await res.json();
  } catch (err) {
    logger.warn(`[timelapse] Failed to fetch printer flags for ${printer.printerId}: ${err.message}`);
    return;
  }

  if (!apiStatus?.state?.flags?.timelapse_paused) return;

  // Use printingStartedAt epoch as a stable job ID
  const jobId = printer.printingStartedAt
    ? String(new Date(printer.printingStartedAt).getTime())
    : 'unknown';

  const frameN = (cfg.frameCount ?? 0) + 1;
  const outPath = timelapseService.framePath(printer.printerId, jobId, frameN);

  capturingPrinters.add(printer.printerId);
  try {
    logger.info(`[timelapse] Capturing frame ${frameN} for printer ${printer.printerId} job ${jobId}`);
    await captureSnapshot(printer.cameraUrl, outPath);

    // Persist updated frame count and push to all connected clients
    const updatedConfig = { ...cfg, frameCount: frameN, currentJobId: jobId };
    await prisma.printer.update({
      where: { printerId: printer.printerId },
      data: { timelapseConfig: updatedConfig },
    });
    getIO()?.emit('printer:updated', { printerId: printer.printerId, timelapseConfig: updatedConfig });

    // Resume via the firmware's timelapse endpoint — clears timelapse_awaiting
    // and calls marlin_client::print_resume() internally.
    await fetch(`${cd.base_url}/api/v1/timelapse/resume`, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        ...(cd.apiKey ? { 'X-Api-Key': cd.apiKey } : {}),
      },
      signal: AbortSignal.timeout(5000),
    });

    logger.info(`[timelapse] Frame ${frameN} captured and print resumed for ${printer.printerId}`);
  } catch (err) {
    logger.error(`[timelapse] Capture/resume failed for ${printer.printerId}: ${err.message}`);
  } finally {
    capturingPrinters.delete(printer.printerId);
  }
}
