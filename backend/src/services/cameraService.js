import { spawn } from 'child_process';
import { mkdir } from 'fs/promises';
import path from 'path';
import { PrismaClient } from '@prisma/client';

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
