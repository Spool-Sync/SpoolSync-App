import { spawn } from 'child_process';
import { mkdir } from 'fs/promises';
import path from 'path';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const BOUNDARY = 'spoolsyncframe';
const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

/**
 * Streams a camera feed (RTSP or HTTP MJPEG) as multipart/x-mixed-replace MJPEG
 * so it can be displayed in a browser <img> tag.
 *
 * Transcodes via FFmpeg: RTSP → MJPEG frames → multipart HTTP stream.
 * For plain HTTP MJPEG sources FFmpeg still normalises frame rate / resolution.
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

  const ffArgs = [
    '-loglevel', 'error',
    // RTSP-specific: force TCP transport (more reliable through NAT)
    ...(cameraUrl.startsWith('rtsp://') ? ['-rtsp_transport', 'tcp'] : []),
    '-i', cameraUrl,
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-q:v', '5',       // JPEG quality (2=best, 31=worst)
    '-r', '5',         // 5 fps — enough for a status view
    '-vf', 'scale=640:360',
    'pipe:1',
  ];

  const ff = spawn('ffmpeg', ffArgs, { stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = Buffer.alloc(0);

  ff.stdout.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);

    // Extract complete JPEG frames from the buffer (SOI … EOI)
    let soiPos;
    while ((soiPos = buf.indexOf(JPEG_SOI)) !== -1) {
      const eoiPos = buf.indexOf(JPEG_EOI, soiPos + 2);
      if (eoiPos === -1) break; // incomplete frame — wait for more data

      const frame = buf.subarray(soiPos, eoiPos + 2);
      buf = buf.subarray(eoiPos + 2);

      if (!res.writable) { ff.kill('SIGTERM'); return; }

      res.write(
        `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`,
      );
      res.write(frame);
      res.write('\r\n');
    }

    // Discard orphaned bytes before the first SOI to prevent unbounded growth
    if (soiPos === -1) buf = Buffer.alloc(0);
  });

  ff.stderr.on('data', (d) => {
    // Only log to avoid cluttering; errors are non-fatal here
    process.stderr.write(`[camera:${printerId}] ${d}`);
  });

  ff.on('close', () => {
    if (res.writable) res.end();
  });

  ff.on('error', (err) => {
    if (err.code === 'ENOENT') {
      process.stderr.write('[camera] ffmpeg not found — install ffmpeg in the container\n');
    }
    if (res.writable) res.end();
  });

  // Kill FFmpeg immediately when the client disconnects
  const cleanup = () => { try { ff.kill('SIGTERM'); } catch { /**/ } };
  res.on('close', cleanup);
  res.on('error', cleanup);
}

/**
 * Respond with a single JPEG frame from the printer's camera, suitable for
 * polling from clients that can't consume an MJPEG stream (e.g. React Native).
 */
export async function snapshotCamera(printerId, res) {
  const printer = await prisma.printer.findUnique({ where: { printerId } });
  if (!printer) return res.status(404).json({ error: 'Printer not found' });
  if (!printer.cameraUrl) return res.status(404).json({ error: 'No camera URL configured' });

  const { cameraUrl } = printer;
  const ffArgs = [
    '-loglevel', 'error',
    ...(cameraUrl.startsWith('rtsp://') ? ['-rtsp_transport', 'tcp'] : []),
    '-i', cameraUrl,
    '-frames:v', '1',
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-q:v', '5',
    '-vf', 'scale=640:360',
    'pipe:1',
  ];

  const ff = spawn('ffmpeg', ffArgs, { stdio: ['ignore', 'pipe', 'pipe'] });

  let buf = Buffer.alloc(0);
  let sent = false;

  ff.stdout.on('data', (chunk) => {
    if (sent) return;
    buf = Buffer.concat([buf, chunk]);
    const soiPos = buf.indexOf(JPEG_SOI);
    if (soiPos === -1) return;
    const eoiPos = buf.indexOf(JPEG_EOI, soiPos + 2);
    if (eoiPos === -1) return;
    const frame = buf.subarray(soiPos, eoiPos + 2);
    sent = true;
    ff.kill('SIGTERM');
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', frame.length);
    res.setHeader('Cache-Control', 'no-store');
    res.end(frame);
  });

  ff.on('error', (err) => {
    if (!sent && res.writable) res.status(500).json({ error: err.message });
  });

  ff.on('close', () => {
    if (!sent && res.writable) res.status(502).json({ error: 'No frame captured' });
  });

  res.on('close', () => { try { ff.kill('SIGTERM'); } catch { /**/ } });
}

/**
 * Capture a single JPEG frame from a camera URL via FFmpeg.
 * @param {string} cameraUrl - RTSP or HTTP MJPEG URL
 * @param {string} outputPath - Absolute path to save the JPEG frame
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
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg snapshot exited ${code}: ${errOut.trim()}`));
      }
    });
    ff.on('error', (err) => reject(err));
  });
}
