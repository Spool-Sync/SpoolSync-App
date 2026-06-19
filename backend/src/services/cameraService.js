import { spawn } from 'child_process';
import { mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();
const BOUNDARY = 'spoolsyncframe';
const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

// ── Per-printer frame cache ───────────────────────────────────────────────────
// Keeps one persistent FFmpeg process alive per printer so that snapshot
// requests return the latest JPEG frame immediately instead of re-connecting
// to the camera on every poll.  The process is killed after IDLE_TTL_MS of
// no snapshot requests (unless there are active push subscribers).
const IDLE_TTL_MS = 30_000;
const frameCache = new Map(); // printerId → CacheEntry
const frameSubscribers = new Map(); // printerId → Set<(frame: Buffer) => void>

function makeFfArgs(cameraUrl) {
  return [
    '-loglevel', 'error',
    ...(cameraUrl.startsWith('rtsp://') ? ['-rtsp_transport', 'tcp'] : []),
    '-i', cameraUrl,
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-q:v', '5',
    '-r', '5',
    '-vf', 'scale=640:360',
    'pipe:1',
  ];
}

function getOrCreateCache(printerId, cameraUrl) {
  const existing = frameCache.get(printerId);
  // Reuse if already running with the same URL
  if (existing && existing.cameraUrl === cameraUrl) return existing;
  // URL changed — kill old process and start fresh
  if (existing) {
    clearTimeout(existing.idleTimer);
    try { existing.ff?.kill('SIGTERM'); } catch { /**/ }
    frameCache.delete(printerId);
  }

  const entry = { cameraUrl, frame: null, ff: null, idleTimer: null, waiters: [] };
  frameCache.set(printerId, entry);

  const ff = spawn('ffmpeg', makeFfArgs(cameraUrl), { stdio: ['ignore', 'pipe', 'pipe'] });
  entry.ff = ff;

  let buf = Buffer.alloc(0);

  ff.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    let soiPos;
    while ((soiPos = buf.indexOf(JPEG_SOI)) !== -1) {
      const eoiPos = buf.indexOf(JPEG_EOI, soiPos + 2);
      if (eoiPos === -1) break;
      entry.frame = buf.subarray(soiPos, eoiPos + 2);
      buf = buf.subarray(eoiPos + 2);
      // Wake up any requests that were waiting for the first frame
      if (entry.waiters.length) {
        const waiters = entry.waiters.splice(0);
        for (const cb of waiters) cb(entry.frame);
      }
      // Push to live subscribers (socket camera feed)
      const subs = frameSubscribers.get(printerId);
      if (subs?.size) {
        for (const cb of subs) cb(entry.frame);
      }
    }
    if (soiPos === -1) buf = Buffer.alloc(0);
  });

  ff.stderr.on('data', (d) => {
    process.stderr.write(`[camera-cache:${printerId}] ${d}`);
  });

  const cleanup = () => {
    frameCache.delete(printerId);
    const waiters = entry.waiters.splice(0);
    for (const cb of waiters) cb(null); // unblock any pending waiters
  };
  ff.on('close', cleanup);
  ff.on('error', (err) => {
    if (err.code === 'ENOENT') {
      process.stderr.write('[camera] ffmpeg not found — install ffmpeg in the container\n');
    }
    cleanup();
  });

  return entry;
}

function touchCache(printerId) {
  const entry = frameCache.get(printerId);
  if (!entry) return;
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    // Don't kill if there are active push subscribers
    if (frameSubscribers.get(printerId)?.size) {
      touchCache(printerId); // re-arm
      return;
    }
    try { entry.ff?.kill('SIGTERM'); } catch { /**/ }
    frameCache.delete(printerId);
  }, IDLE_TTL_MS);
}

// ── Push-subscriber API (used by WebSocket camera streaming) ──────────────────

/**
 * Subscribe to live JPEG frames for a printer.
 * Starts the FFmpeg process if not already running.
 * Returns an unsubscribe function.
 */
export function subscribeToFrames(printerId, cameraUrl, callback) {
  getOrCreateCache(printerId, cameraUrl);
  touchCache(printerId);

  if (!frameSubscribers.has(printerId)) frameSubscribers.set(printerId, new Set());
  frameSubscribers.get(printerId).add(callback);

  // Send the latest cached frame immediately if available
  const entry = frameCache.get(printerId);
  if (entry?.frame) callback(entry.frame);

  return () => {
    const subs = frameSubscribers.get(printerId);
    if (!subs) return;
    subs.delete(callback);
    if (subs.size === 0) frameSubscribers.delete(printerId);
  };
}

function waitForFrame(entry, timeoutMs = 6000) {
  if (entry.frame) return Promise.resolve(entry.frame);
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) { settled = true; resolve(null); }
    }, timeoutMs);
    entry.waiters.push((frame) => {
      if (!settled) { settled = true; clearTimeout(timer); resolve(frame); }
    });
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Streams a camera feed (RTSP or HTTP MJPEG) as multipart/x-mixed-replace MJPEG
 * for browser <img> tags.  Each client gets its own dedicated FFmpeg process.
 */
export async function streamCamera(printerId, res) {
  const printer = await prisma.printer.findUnique({ where: { printerId } });
  if (!printer) return res.status(404).json({ error: 'Printer not found' });
  if (!printer.cameraUrl) return res.status(404).json({ error: 'No camera URL configured for this printer' });

  const { cameraUrl } = printer;

  res.setHeader('Content-Type', `multipart/x-mixed-replace; boundary=${BOUNDARY}`);
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Connection', 'close');
  res.flushHeaders();

  const ff = spawn('ffmpeg', makeFfArgs(cameraUrl), { stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = Buffer.alloc(0);

  ff.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    let soiPos;
    while ((soiPos = buf.indexOf(JPEG_SOI)) !== -1) {
      const eoiPos = buf.indexOf(JPEG_EOI, soiPos + 2);
      if (eoiPos === -1) break;
      const frame = buf.subarray(soiPos, eoiPos + 2);
      buf = buf.subarray(eoiPos + 2);
      if (!res.writable) { ff.kill('SIGTERM'); return; }
      res.write(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
      res.write(frame);
      res.write('\r\n');
    }
    if (soiPos === -1) buf = Buffer.alloc(0);
  });

  ff.stderr.on('data', (d) => {
    process.stderr.write(`[camera:${printerId}] ${d}`);
  });

  ff.on('close', () => { if (res.writable) res.end(); });
  ff.on('error', (err) => {
    if (err.code === 'ENOENT') {
      process.stderr.write('[camera] ffmpeg not found — install ffmpeg in the container\n');
    }
    if (res.writable) res.end();
  });

  const cleanup = () => { try { ff.kill('SIGTERM'); } catch { /**/ } };
  res.on('close', cleanup);
  res.on('error', cleanup);
}

/**
 * Returns a single JPEG frame from the printer's camera.
 * Uses a persistent per-printer FFmpeg process so frames are available
 * immediately on subsequent polls — no per-request reconnect overhead.
 */
export async function snapshotCamera(printerId, res) {
  const printer = await prisma.printer.findUnique({ where: { printerId } });
  if (!printer) return res.status(404).json({ error: 'Printer not found' });
  if (!printer.cameraUrl) return res.status(404).json({ error: 'No camera URL configured' });

  const entry = getOrCreateCache(printerId, printer.cameraUrl);
  touchCache(printerId); // reset idle timer on every request

  const frame = await waitForFrame(entry);
  if (!frame) return res.status(502).json({ error: 'No frame captured' });
  if (!res.writable) return;

  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Content-Length', frame.length);
  res.setHeader('Cache-Control', 'no-store');
  res.end(frame);
}

// ── Camera posters ────────────────────────────────────────────────────────────
// A background poller periodically captures one JPEG frame per camera-equipped
// printer and caches it (in memory + on disk).  The frontend shows this poster
// instantly while the live MJPEG stream warms up in the background, so the user
// never stares at a blank box waiting for FFmpeg to connect.
const POSTER_DIR = path.join(process.env.FILE_STORAGE_PATH ?? '/app/files', 'camera-posters');
const POSTER_INTERVAL_MS = parseInt(process.env.CAMERA_POSTER_INTERVAL_MS ?? '60000', 10);
const POSTER_CAPTURE_TIMEOUT_MS = parseInt(process.env.CAMERA_POSTER_TIMEOUT_MS ?? '12000', 10);
const posterCache = new Map(); // printerId → Buffer (latest captured frame)
const posterInFlight = new Set(); // printerIds currently being captured
let posterInterval = null;

function posterPath(printerId) {
  return path.join(POSTER_DIR, `${String(printerId).replace(/[^\w.-]/g, '_')}.jpg`);
}

/** Capture a single scaled JPEG frame from a camera URL into a Buffer (one-shot ffmpeg). */
function captureSnapshotToBuffer(cameraUrl) {
  return new Promise((resolve, reject) => {
    const args = [
      '-loglevel', 'error',
      ...(cameraUrl.startsWith('rtsp://') ? ['-rtsp_transport', 'tcp'] : []),
      // Fail fast on dead/stalled cameras: abort if no I/O for 5s (µs units)
      // instead of blocking the capture until the hard SIGKILL timeout.
      '-rw_timeout', '5000000',
      '-i', cameraUrl,
      '-frames:v', '1',
      '-vf', 'scale=640:360',
      '-q:v', '5',
      '-f', 'image2',
      '-vcodec', 'mjpeg',
      'pipe:1',
    ];
    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let errOut = '';
    const timer = setTimeout(() => {
      try { ff.kill('SIGKILL'); } catch { /**/ }
      reject(new Error('snapshot timeout'));
    }, POSTER_CAPTURE_TIMEOUT_MS);
    ff.stdout.on('data', (c) => chunks.push(c));
    ff.stderr.on('data', (d) => { errOut += d.toString(); });
    ff.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg snapshot exited ${code}: ${errOut.trim()}`));
    });
    ff.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

/** Latest cached poster for a printer, lazily hydrated from disk so it survives restarts. */
async function getPoster(printerId) {
  const cached = posterCache.get(printerId);
  if (cached) return cached;
  try {
    const buf = await readFile(posterPath(printerId));
    posterCache.set(printerId, buf);
    return buf;
  } catch {
    return null;
  }
}

/** Capture a fresh poster and store it in memory + on disk. */
async function refreshPoster(printerId, cameraUrl) {
  const buf = await captureSnapshotToBuffer(cameraUrl);
  posterCache.set(printerId, buf);
  try {
    await mkdir(POSTER_DIR, { recursive: true });
    await writeFile(posterPath(printerId), buf);
  } catch (err) {
    logger.warn(`[camera-poster] failed to persist poster for ${printerId}: ${err.message}`);
  }
  return buf;
}

/** Kick off a background poster capture (deduped) without blocking a request. */
function triggerPosterRefresh(printerId) {
  if (posterInFlight.has(printerId)) return;
  posterInFlight.add(printerId);
  prisma.printer
    .findUnique({ where: { printerId }, select: { cameraUrl: true } })
    .then((printer) => (printer?.cameraUrl ? refreshPoster(printerId, printer.cameraUrl) : null))
    .catch(() => { /* camera unreachable — the next poll will retry */ })
    .finally(() => posterInFlight.delete(printerId));
}

/**
 * Serve the cached poster JPEG for a printer.  Always responds instantly: it
 * returns the warm cached frame, or 404 on a cold miss while kicking off a
 * background capture so the next request is warm.  It never blocks on a slow
 * or unreachable camera — the frontend falls back to the live stream.
 */
export async function servePoster(printerId, res) {
  const buf = await getPoster(printerId);
  if (!buf) {
    triggerPosterRefresh(printerId);
    return res.status(404).json({ error: 'No poster available yet' });
  }
  if (!res.writable) return;
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Content-Length', buf.length);
  res.setHeader('Cache-Control', 'no-store');
  res.end(buf);
}

async function pollPosters() {
  let printers;
  try {
    printers = await prisma.printer.findMany({
      where: { cameraUrl: { not: null }, NOT: { status: 'OFFLINE' } },
      select: { printerId: true, cameraUrl: true },
    });
  } catch (err) {
    logger.error(`[camera-poster] failed to fetch printers: ${err.message}`);
    return;
  }

  for (const printer of printers) {
    if (posterInFlight.has(printer.printerId)) continue; // a capture is already running
    posterInFlight.add(printer.printerId);
    refreshPoster(printer.printerId, printer.cameraUrl)
      .catch(() => { /* camera offline / ffmpeg error — keep the last good poster */ })
      .finally(() => posterInFlight.delete(printer.printerId));
  }
}

/** Start the periodic poster refresh loop (idempotent). */
export function startPosterPolling() {
  if (posterInterval) return;
  logger.info(`[camera-poster] capturing posters every ${POSTER_INTERVAL_MS / 1000}s`);
  pollPosters(); // warm immediately on boot
  posterInterval = setInterval(pollPosters, POSTER_INTERVAL_MS);
}

export function stopPosterPolling() {
  if (posterInterval) {
    clearInterval(posterInterval);
    posterInterval = null;
  }
}

/**
 * Capture a single JPEG frame from a camera URL via FFmpeg (used for timelapse thumbnails etc).
 */
export async function captureSnapshot(cameraUrl, outputPath) {
  await mkdir(path.dirname(outputPath), { recursive: true });
  return new Promise((resolve, reject) => {
    const args = [
      '-y',
      '-loglevel', 'error',
      ...(cameraUrl.startsWith('rtsp://') ? ['-rtsp_transport', 'tcp'] : []),
      '-i', cameraUrl,
      '-frames:v', '1',
      '-q:v', '2',
      outputPath,
    ];
    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let errOut = '';
    ff.stderr.on('data', (d) => { errOut += d.toString(); });
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg snapshot exited ${code}: ${errOut.trim()}`));
    });
    ff.on('error', (err) => reject(err));
  });
}
