/**
 * Recording Service
 *
 * Drives camera capture during prints based on each printer's recording mode
 * (stored in Printer.timelapseConfig.mode):
 *
 *   DISABLED   — no capture
 *   TIMELAPSE  — grab one JPEG frame every 15 s while printing, then compile
 *                the frames into a sped-up MP4 when the print ends
 *   PRINT      — record the camera as a continuous real-time MP4 for the whole
 *                print
 *
 * Sessions are started/stopped from printerService.syncStatus as the printer
 * enters/leaves the PRINTING state, and reconciled when the user changes the
 * mode from the UI. Output lands in the same on-disk layout the Recordings
 * (timelapse) page already reads, so finished recordings appear automatically.
 */

import { spawn } from 'child_process';
import { mkdir, readdir, rm, unlink } from 'fs/promises';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';
import logger from '../middleware/logger.js';
import { captureSnapshot } from './cameraService.js';
import { frameDir, framePath, videoPath, compileVideo } from './timelapseService.js';

const prisma = new PrismaClient();

const FRAME_INTERVAL_MS = parseInt(process.env.TIMELAPSE_FRAME_INTERVAL_MS ?? '15000', 10);

// printerId → { mode, jobId, cameraUrl, timer, ff, frameCount }
const sessions = new Map();

/** Resolve the effective recording mode from a timelapseConfig blob. */
export function recordingMode(cfg) {
  if (!cfg) return 'DISABLED';
  if (cfg.mode) return cfg.mode;
  return cfg.enabled ? 'TIMELAPSE' : 'DISABLED'; // legacy { enabled } configs
}

export function isRecording(printerId) {
  return sessions.has(printerId);
}

/** Merge a patch into the printer's timelapseConfig JSON. */
async function persistConfig(printerId, patch) {
  try {
    const row = await prisma.printer.findUnique({
      where: { printerId },
      select: { timelapseConfig: true },
    });
    const cfg = { ...(row?.timelapseConfig ?? {}), ...patch };
    await prisma.printer.update({ where: { printerId }, data: { timelapseConfig: cfg } });
  } catch (err) {
    logger.warn(`[recording] persistConfig failed for ${printerId}: ${err.message}`);
  }
}

/** Gracefully stop a recording ffmpeg so the MP4 finalizes (moov atom written). */
function stopFfmpeg(ff) {
  if (!ff || ff.exitCode !== null || ff.signalCode) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    ff.once('close', finish);
    // 'q' asks ffmpeg to stop and finalize the file cleanly.
    try { ff.stdin.write('q'); } catch { /* stdin may be closed */ }
    setTimeout(() => { try { ff.kill('SIGTERM'); } catch { /**/ } }, 8000);
    setTimeout(finish, 12000); // hard cap so we never hang the caller
  });
}

/** Remove just the raw frame_*.jpg files (keep the compiled MP4). */
async function deleteFrames(printerId, jobId) {
  const dir = frameDir(printerId, jobId);
  try {
    const entries = await readdir(dir);
    await Promise.all(
      entries
        .filter((f) => f.startsWith('frame_') && f.endsWith('.jpg'))
        .map((f) => unlink(path.join(dir, f)).catch(() => {})),
    );
  } catch { /* dir gone — nothing to do */ }
}

/**
 * Begin a recording session for a printer if its mode warrants one.
 * Safe to call repeatedly — a no-op when a session is already active or the
 * mode is DISABLED / the printer has no camera.
 */
export async function startRecording(printer) {
  const printerId = printer.printerId;
  if (sessions.has(printerId)) return;

  const mode = recordingMode(printer.timelapseConfig);
  if (mode === 'DISABLED' || !printer.cameraUrl) return;

  const jobId = `rec_${Date.now()}`;
  const cameraUrl = printer.cameraUrl;
  const session = { mode, jobId, cameraUrl, timer: null, ff: null, frameCount: 0 };
  sessions.set(printerId, session);

  try {
    await mkdir(frameDir(printerId, jobId), { recursive: true });
  } catch (err) {
    logger.error(`[recording] mkdir failed for ${printerId}: ${err.message}`);
    sessions.delete(printerId);
    return;
  }

  await persistConfig(printerId, { mode, enabled: true, currentJobId: jobId, frameCount: 0 });

  if (mode === 'TIMELAPSE') {
    const grab = async () => {
      const n = session.frameCount;
      try {
        await captureSnapshot(cameraUrl, framePath(printerId, jobId, n));
        session.frameCount = n + 1;
        await persistConfig(printerId, { frameCount: session.frameCount });
      } catch (err) {
        logger.warn(`[recording] frame grab failed for ${printerId}: ${err.message}`);
      }
    };
    grab(); // capture an immediate first frame
    session.timer = setInterval(grab, FRAME_INTERVAL_MS);
    logger.info(`[recording] TIMELAPSE started printer=${printerId} job=${jobId} (every ${FRAME_INTERVAL_MS / 1000}s)`);
  } else if (mode === 'PRINT') {
    const out = videoPath(printerId, jobId);
    const args = [
      '-y', '-loglevel', 'error',
      ...(cameraUrl.startsWith('rtsp://') ? ['-rtsp_transport', 'tcp'] : []),
      '-i', cameraUrl,
      '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-an', '-movflags', '+faststart',
      out,
    ];
    const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
    session.ff = ff;
    ff.stderr.on('data', (d) => process.stderr.write(`[recording:${printerId}] ${d}`));
    ff.on('error', (err) => logger.error(`[recording] ffmpeg error ${printerId}: ${err.message}`));
    logger.info(`[recording] PRINT started printer=${printerId} job=${jobId}`);
  }
}

/** Finish an active recording session: compile (timelapse) or finalize (print). */
export async function stopRecording(printerId) {
  const session = sessions.get(printerId);
  if (!session) return;
  sessions.delete(printerId);

  const { mode, jobId, frameCount } = session;
  try {
    if (mode === 'TIMELAPSE') {
      clearInterval(session.timer);
      if (frameCount > 0) {
        await compileVideo(printerId, jobId);
        await deleteFrames(printerId, jobId);
        getIO()?.emit('timelapse:created', { printerId, jobId });
        logger.info(`[recording] TIMELAPSE compiled printer=${printerId} job=${jobId} frames=${frameCount}`);
      } else {
        await rm(frameDir(printerId, jobId), { recursive: true, force: true }).catch(() => {});
      }
    } else if (mode === 'PRINT') {
      await stopFfmpeg(session.ff);
      getIO()?.emit('timelapse:created', { printerId, jobId });
      logger.info(`[recording] PRINT finalized printer=${printerId} job=${jobId}`);
    }
  } catch (err) {
    logger.error(`[recording] stop failed for ${printerId}: ${err.message}`);
  } finally {
    await persistConfig(printerId, { currentJobId: null, frameCount: 0 });
  }
}

/**
 * Make the live session match the printer's current mode + print state.
 * Called after the user changes the recording mode so it takes effect mid-print.
 */
export async function reconcile(printerId) {
  const printer = await prisma.printer.findUnique({ where: { printerId } });
  if (!printer) return;

  const printing = printer.status === 'PRINTING' || printer.status === 'PAUSED';
  const mode = recordingMode(printer.timelapseConfig);
  const active = sessions.get(printerId);

  if (!printing || mode === 'DISABLED' || !printer.cameraUrl) {
    if (active) await stopRecording(printerId);
    return;
  }
  if (active && active.mode !== mode) {
    await stopRecording(printerId);
    await startRecording(printer);
  } else if (!active) {
    await startRecording(printer);
  }
}
