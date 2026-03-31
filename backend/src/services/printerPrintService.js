/**
 * Printer Print Service
 *
 * Uploads a file to a PrusaLink printer and optionally starts printing.
 *
 * Supported integration types: prusalink, prusalink_buddy
 */

import { readFile } from 'fs/promises';
import { getById as getPrinter } from './printerService.js';
import { getFilePath } from './fileService.js';
import { getStorageNames } from './printerFileService.js';
import { getIO } from '../websocket/index.js';
import logger from '../middleware/logger.js';

const UPLOAD_TIMEOUT_MS = 10 * 60_000; // 10 minutes
const CHUNK_SIZE = 256 * 1024; // 256 KB
const SUPPORTED_TYPES = new Set(['prusalink', 'prusalink_buddy']);

/**
 * Wrap a Buffer in a ReadableStream that emits Socket.IO progress events.
 * Requires `duplex: 'half'` on the fetch call (Node 18+).
 */
function createProgressStream(buffer, uploadId) {
  const total = buffer.length;
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= total) {
        controller.close();
        return;
      }
      const end = Math.min(offset + CHUNK_SIZE, total);
      controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset + offset, end - offset));
      offset = end;
      getIO()?.emit('printer:upload_progress', {
        uploadId,
        progress: Math.round((offset / total) * 100),
        sent: offset,
        total,
      });
    },
  });
}

/**
 * Core upload: send a buffer to a printer's file storage.
 * Used by both the stored-file flow and direct drag-drop uploads.
 */
async function uploadBufferToPrinter(printer, buffer, filename, { printAfterUpload = true, uploadId = null } = {}) {
  const { base_url, apiKey } = printer.connectionDetails;
  const safeFilename = filename.replace(/[^a-zA-Z0-9._\-]/g, '_');

  // Discover available storage (e.g. "usb"); fall back to "local" if discovery fails.
  // /api/v1/files/local returns 403 on printers without internal storage.
  let storageName = 'local';
  try {
    const storages = await getStorageNames(base_url, printer.connectionDetails, printer.name);
    if (storages.length > 0) storageName = storages[0];
  } catch (err) {
    logger.warn(`[printerPrintService] storage discovery failed for "${printer.name}", using "local": ${err.message}`);
  }

  const url = `${base_url}/api/v1/files/${storageName}/${encodeURIComponent(safeFilename)}`;
  const body = uploadId ? createProgressStream(buffer, uploadId) : buffer;

  let res;
  try {
    res = await fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': buffer.length.toString(),
        'Accept': 'application/json',
        ...(printAfterUpload ? { 'Print-After-Upload': '?1' } : {}),
        ...(apiKey ? { 'X-Api-Key': apiKey } : {}),
      },
      body,
      duplex: 'half',
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch (err) {
    if (err.name === 'TimeoutError') {
      throw Object.assign(new Error('Upload to printer timed out — the file may be too large or the printer is slow to respond'), { status: 504 });
    }
    throw err;
  }

  if (!res.ok) {
    let detail = '';
    try {
      const json = await res.json();
      detail = json?.message || json?.title || '';
    } catch {
      detail = await res.text().catch(() => '');
    }
    const message = detail || `Printer returned ${res.status}`;
    const outStatus = [400, 401, 403, 404, 409, 422, 423].includes(res.status) ? res.status : 502;
    throw Object.assign(new Error(message), { status: outStatus });
  }

  logger.info(`[printerPrintService] sent "${filename}" to printer "${printer.name}" (${printer.printerId})`);
  return { ok: true, filename: safeFilename };
}

/** Upload a file already stored in SpoolSync to a printer. */
export async function printFileOnPrinter(printerId, fileId, { printAfterUpload = true, uploadId = null } = {}) {
  const printer = await getPrinter(printerId);
  if (!SUPPORTED_TYPES.has(printer.type)) {
    throw Object.assign(new Error('File printing requires a prusalink or prusalink_buddy printer'), { status: 400 });
  }
  const { file, filePath } = await getFilePath(fileId);
  const buffer = await readFile(filePath);
  return uploadBufferToPrinter(printer, buffer, file.name, { printAfterUpload, uploadId });
}

/** Upload a raw buffer (e.g. from a direct drag-drop) to a printer. */
export async function uploadDirectToPrinter(printerId, buffer, filename, { printAfterUpload = false, uploadId = null } = {}) {
  const printer = await getPrinter(printerId);
  if (!SUPPORTED_TYPES.has(printer.type)) {
    throw Object.assign(new Error('File printing requires a prusalink or prusalink_buddy printer'), { status: 400 });
  }
  return uploadBufferToPrinter(printer, buffer, filename, { printAfterUpload, uploadId });
}
