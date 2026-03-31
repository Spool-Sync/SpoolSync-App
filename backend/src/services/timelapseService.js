/**
 * Timelapse Service
 *
 * Manages timelapse frame storage and MP4 compilation for printer timelapse recordings.
 * Frames are stored as JPEG files under:
 *   {FILE_STORAGE_PATH}/timelapse/{printerId}/{jobId}/frame_NNNN.jpg
 * Compiled video:
 *   {FILE_STORAGE_PATH}/timelapse/{printerId}/{jobId}/timelapse_{jobId}.mp4
 */

import { spawn } from 'child_process';
import { readdir, rm } from 'fs/promises';
import path from 'path';

const STORAGE = process.env.FILE_STORAGE_PATH ?? '/app/files';

export function frameDir(printerId, jobId) {
  return path.join(STORAGE, 'timelapse', String(printerId), String(jobId));
}

export function framePath(printerId, jobId, n) {
  return path.join(frameDir(printerId, jobId), `frame_${String(n).padStart(4, '0')}.jpg`);
}

export function videoPath(printerId, jobId) {
  return path.join(frameDir(printerId, jobId), `timelapse_${jobId}.mp4`);
}

/**
 * Compile all frames for a job into an MP4 video.
 * @param {string} printerId
 * @param {string} jobId
 * @returns {Promise<string>} path to the compiled MP4
 */
export async function compileVideo(printerId, jobId) {
  const dir = frameDir(printerId, jobId);
  const out = videoPath(printerId, jobId);
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', [
      '-y',
      '-loglevel', 'error',
      '-framerate', '10',
      '-pattern_type', 'glob',
      '-i', path.join(dir, 'frame_*.jpg'),
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      out,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let errOut = '';
    ff.stderr.on('data', (d) => { errOut += d.toString(); });
    ff.on('close', (code) => {
      if (code === 0) {
        resolve(out);
      } else {
        reject(new Error(`ffmpeg compile exited ${code}: ${errOut.trim()}`));
      }
    });
    ff.on('error', (err) => reject(err));
  });
}

/**
 * Delete all files (frames + compiled video) for a specific timelapse job.
 * @param {string} printerId
 * @param {string} jobId
 */
export async function deleteTimelapse(printerId, jobId) {
  const dir = frameDir(String(printerId), String(jobId));
  await rm(dir, { recursive: true, force: true });
}

/**
 * List compiled timelapse videos for a printer.
 * @param {string} printerId
 * @returns {Promise<Array<{jobId, filename, url}>>}
 */
export async function listVideos(printerId) {
  const dir = path.join(STORAGE, 'timelapse', String(printerId));
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => {
        const mp4 = `timelapse_${e.name}.mp4`;
        return {
          jobId: e.name,
          filename: mp4,
          url: `/api/v1/printers/${printerId}/timelapse/${e.name}/${mp4}`,
        };
      });
  } catch {
    return [];
  }
}

/**
 * List compiled timelapse videos across all printers.
 * @param {string|null} printerIdFilter  Optional: restrict to one printer
 * @returns {Promise<Array<{printerId, jobId, filename, url}>>}
 */
export async function listAllVideos(printerIdFilter = null) {
  const base = path.join(STORAGE, 'timelapse');
  try {
    const printerDirs = await readdir(base, { withFileTypes: true });
    const results = [];
    for (const entry of printerDirs) {
      if (!entry.isDirectory()) continue;
      const pid = entry.name;
      if (printerIdFilter && pid !== String(printerIdFilter)) continue;
      const videos = await listVideos(pid);
      for (const v of videos) results.push({ ...v, printerId: pid });
    }
    return results;
  } catch {
    return [];
  }
}
