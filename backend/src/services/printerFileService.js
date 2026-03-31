/**
 * Printer File Service
 *
 * Proxies file management operations to PrusaLink (Buddy firmware) printers.
 *
 * Discovered API (verified against MK4 / prusa-mk4.prague.local):
 *
 *   GET  /api/v1/storage                         → list available storage locations
 *   GET  /api/v1/files/{storage}                 → list files (tree, Buddy format)
 *   GET  /api/v1/files/{storage}/{path}          → file info (includes size)
 *   POST /api/v1/files/{storage}/{path}          → start printing (no body)
 *   DELETE /api/v1/files/{storage}/{path}        → delete file
 *   PUT  /api/v1/files/{storage}/{path}          → upload (with optional ?print=1)
 *
 * Storage names come from /api/v1/storage (e.g. "usb").
 * /api/v1/files/local returns 403 on printers without internal storage.
 * /api/v1/print does NOT exist on current Buddy firmware.
 *
 * File paths returned by listPrinterFiles are "{storageName}/{shortName}"
 * (no leading slash), usable directly in POST/DELETE calls.
 */

import { getById } from './printerService.js';
import logger from '../middleware/logger.js';

const TIMEOUT_MS = 10_000;
const SUPPORTED_TYPES = new Set(['prusalink', 'prusalink_buddy']);

function normalizeBaseUrl(url) {
  return url ? url.replace(/\/+$/, '') : url;
}

function buildHeaders(cd) {
  return {
    'Accept': 'application/json',
    ...(cd.apiKey ? { 'X-Api-Key': cd.apiKey } : {}),
  };
}

function isPrusalink(printer) {
  return SUPPORTED_TYPES.has(printer.type);
}

/**
 * Parse per-tool filament materials from a PrusaSlicer display name.
 * Convention: {name}_{nozzle}n_{layer}mm_{MATERIAL1,MATERIAL2,...}_{printer}_{time}.{ext}
 * Returns [{tool:0,material:'PLA'}, ...] or [] if not parseable.
 */
export function parseToolsFromDisplayName(displayName) {
  if (!displayName) return [];
  const base = displayName.replace(/\.(bgcode|gcode)$/i, '');
  const parts = base.split('_');
  // Find the layer-height segment (e.g. "0.1mm")
  const layerIdx = parts.findIndex((p) => /^\d+\.?\d*mm$/.test(p));
  if (layerIdx === -1) return [];
  const materialsStr = parts[layerIdx + 1];
  if (!materialsStr) return [];
  // Filament list: all-caps identifiers separated by comma or plus
  const mats = materialsStr.split(/[,+]/).map((m) => m.trim()).filter(Boolean);
  if (mats.length === 0 || !mats.every((m) => /^[A-Za-z][A-Za-z0-9]*$/.test(m))) return [];
  return mats.map((material, i) => ({ tool: i, material: material.toUpperCase() }));
}

/** Recursively collect PRINT_FILE / MACRO nodes from a Buddy file-tree node. */
function walkFiles(node, out = [], prefix = '') {
  const segment = node.name ?? '';
  const currentPath = prefix && segment ? `${prefix}/${segment}` : (segment || prefix);

  if (node.type === 'PRINT_FILE' || node.type === 'MACRO') {
    const displayName = node.display_name || node.name;
    out.push({
      name: node.name,
      path: currentPath,
      displayName,
      size: node.size ?? null,
      timestamp: node.m_timestamp ? new Date(node.m_timestamp * 1000).toISOString() : null,
      hasThumbnail: !!(node.refs?.thumbnail),
      tools: parseToolsFromDisplayName(displayName),
    });
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkFiles(child, out, currentPath);
  }
  return out;
}

/**
 * Perform a fetch against the printer, throwing typed errors on failure.
 * @returns {Response}
 */
async function printerFetch(printerName, url, options = {}) {
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const msg = err.name === 'TimeoutError' || err.name === 'AbortError'
      ? 'Printer did not respond in time (timeout)'
      : `Could not reach printer: ${err.message}`;
    logger.warn(`[printerFileService] ${printerName}: network error for ${url}: ${err.message}`);
    throw Object.assign(new Error(msg), { status: 503 });
  }
  return res;
}

function printerErrorMessage(status) {
  if (status === 401 || status === 403) return 'Printer rejected the API key — check the key in printer settings';
  if (status === 404) return 'Printer does not support this files API endpoint (check firmware version)';
  if (status === 409) return 'Printer is busy — try again when it is idle';
  return null;
}

async function assertOk(res, printerName, url, context = '') {
  if (!res.ok) {
    let detail = '';
    try {
      const ct = res.headers.get('content-type') ?? '';
      if (ct.includes('json')) {
        const body = await res.json();
        detail = body?.message ?? body?.title ?? '';
      }
    } catch { /**/ }
    const msg = printerErrorMessage(res.status)
      ?? (detail ? `Printer returned ${res.status}: ${detail}` : `Printer returned ${res.status}`)
      + (context ? ` (${context})` : '');
    logger.warn(`[printerFileService] ${printerName}: ${url} → HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
    // Preserve meaningful 4xx codes so the frontend sees the right HTTP status.
    // 409 = printer busy, 401/403 = auth failure, 404 = endpoint missing.
    const outStatus = [400, 401, 403, 404, 409, 422, 423].includes(res.status) ? res.status : 502;
    throw Object.assign(new Error(msg), { status: outStatus });
  }
}

/**
 * Discover available storage locations on the printer.
 * Returns an array of storage name strings, e.g. ["usb"].
 */
export async function getStorageNames(base_url, cd, printerName) {
  const url = `${base_url}/api/v1/storage`;
  const res = await printerFetch(printerName, url, { headers: buildHeaders(cd) });
  await assertOk(res, printerName, url, 'storage discovery');
  const data = await res.json();
  // {"storage_list":[{"path":"/usb/","name":"usb","type":"USB","read_only":false,"available":true}]}
  const list = data?.storage_list ?? [];
  return list
    .filter((s) => s.available && !s.read_only === false || s.available)
    .map((s) => s.name)
    .filter(Boolean);
}

export async function listPrinterFiles(printerId) {
  const printer = await getById(printerId);
  if (!isPrusalink(printer)) {
    throw Object.assign(new Error('File listing requires a PrusaLink printer'), { status: 400 });
  }

  const base_url = normalizeBaseUrl(printer.connectionDetails?.base_url);
  if (!base_url) {
    throw Object.assign(new Error('Printer has no base URL configured'), { status: 400 });
  }

  const storageNames = await getStorageNames(base_url, printer.connectionDetails, printer.name);
  if (storageNames.length === 0) {
    return [];
  }

  const allFiles = [];
  for (const storageName of storageNames) {
    const url = `${base_url}/api/v1/files/${storageName}`;
    const res = await printerFetch(printer.name, url, { headers: buildHeaders(printer.connectionDetails) });
    if (!res.ok) {
      // Log and skip inaccessible storage rather than failing the whole request
      logger.warn(`[printerFileService] ${printer.name}: ${url} → HTTP ${res.status}, skipping storage "${storageName}"`);
      continue;
    }
    let data;
    try {
      data = await res.json();
    } catch {
      logger.warn(`[printerFileService] ${printer.name}: invalid JSON from ${url}, skipping`);
      continue;
    }
    try {
      walkFiles(data, allFiles);
    } catch (err) {
      logger.warn(`[printerFileService] ${printer.name}: failed to walk files for storage "${storageName}": ${err.message}`);
    }
  }

  return allFiles.sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? ''));
}

export async function startPrinterFilePrint(printerId, filePath) {
  const printer = await getById(printerId);
  if (!isPrusalink(printer)) {
    throw Object.assign(new Error('File print requires a PrusaLink printer'), { status: 400 });
  }

  const base_url = normalizeBaseUrl(printer.connectionDetails?.base_url);
  // filePath is e.g. "usb/PAW-ST~1.BGC" — POST with no body triggers print
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const url = `${base_url}/api/v1/files/${encodedPath}`;

  const res = await printerFetch(printer.name, url, {
    method: 'POST',
    headers: buildHeaders(printer.connectionDetails),
  });
  await assertOk(res, printer.name, url, `print "${filePath}"`);

  logger.info(`[printerFileService] started print of "${filePath}" on printer "${printer.name}"`);
  return { ok: true };
}

export async function deletePrinterFile(printerId, filePath) {
  const printer = await getById(printerId);
  if (!isPrusalink(printer)) {
    throw Object.assign(new Error('File deletion requires a PrusaLink printer'), { status: 400 });
  }

  const base_url = normalizeBaseUrl(printer.connectionDetails?.base_url);
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const url = `${base_url}/api/v1/files/${encodedPath}`;

  const res = await printerFetch(printer.name, url, {
    method: 'DELETE',
    headers: buildHeaders(printer.connectionDetails),
  });
  await assertOk(res, printer.name, url, `delete "${filePath}"`);

  logger.info(`[printerFileService] deleted "${filePath}" from printer "${printer.name}"`);
  return { ok: true };
}
