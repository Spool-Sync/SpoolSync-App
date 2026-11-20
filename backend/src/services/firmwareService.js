/**
 * Firmware Service — over-the-air firmware updates for SpoolSync printers.
 *
 * Pipeline (see prusa-firmware/.gitlab-ci.yml):
 *   CI builds a .bbf per model → uploads to the Honex CDN (namespace
 *   `prusa-firmware`) with a version-stamped filename → records every version
 *   in a `manifest` KV.
 *
 * This service:
 *   - reads that manifest (cached) and offers the versions available for a
 *     given printer's model,
 *   - on update, downloads the chosen .bbf and PUSHES it to the printer over
 *     its existing Connect websocket using the firmware's inline-download
 *     protocol (see websocket/connectWs.js), then queues `M997` to flash it.
 *
 * Only connect_server printers with a live websocket can be updated this way;
 * a busy (printing/paused) printer is refused with 409.
 */

import logger from '../middleware/logger.js';
import { getById } from './printerService.js';
import { queueGcode } from './connectServerService.js';
import { hasLiveConnectSocket, pushInlineFile } from '../websocket/connectWs.js';
import { getIO } from '../websocket/index.js';

const CDN_BASE = process.env.FIRMWARE_CDN_BASE || 'https://cdn.honex.life';
const CDN_NS = process.env.FIRMWARE_CDN_NS || 'prusa-firmware';
const MANIFEST_URL = `${CDN_BASE}/value-store/${CDN_NS}/manifest`;
const MANIFEST_TTL_MS = 10 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
// After the last byte is served the firmware still has to finalize the transfer
// (its on-USB partial file is renamed to the final name in a later planner
// step). M997 reboots and the bootloader reads the final file, so give the
// printer a moment to finish the rename before queuing the flash.
const FINALIZE_GRACE_MS = 3_000;

// Destination on the printer's USB. Must be a valid 8.3 short file name so the
// `M997 S0 O /usb/<sfn>` flash command can address it directly (the bootloader
// reflashes by SFN — same assumption as flashFirmwareFile for connect_server).
const USB_DEST = 'spoolfw.bbf';

let _cache = { at: 0, data: null };

/** id_str (firmware printer_model) → CI build preset key. */
function presetForModelString(s) {
  const m = String(s || '').toLowerCase().replace(/\s+/g, '');
  if (!m) return null;
  if (m.includes('coreonel')) return 'coreonel';
  if (m.includes('coreone')) return 'coreone'; // incl. COREONEOAK
  if (m.includes('mk4')) return 'mk4'; // incl. MK4S, MK4*MMU*
  if (m.includes('mk3.5') || m.includes('mk35') || m.includes('mk3.9') || m.includes('mk39')) return 'mk3.5';
  if (m.includes('mini')) return 'mini';
  if (m.includes('ix')) return 'ix';
  if (/(^|[^a-z])xl([^a-z]|$)/.test(m) || m === 'xl' || m.includes('xl')) return 'xl';
  return null;
}

/**
 * Resolve the firmware build preset for a printer from its reported model.
 * connectionDetails.printerModel is set from the Connect INFO/telemetry
 * `printer_model` id_str (e.g. "MK4", "COREONE"); printerType is a fallback.
 */
export function mapPrinterModel(printer) {
  const cd = printer?.connectionDetails ?? {};
  return presetForModelString(cd.printerModel) ?? presetForModelString(cd.printerType) ?? null;
}

/** Parse "6.5.3+177" → { parts:[6,5,3], suffix:177 } for ordering. */
function parseVersion(v) {
  const s = String(v || '').trim().replace(/^v/i, '');
  const [base, suf] = s.split('+');
  const parts = base.split(/[.\-]/).map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n));
  const suffix = suf != null ? parseInt(suf, 10) || 0 : 0;
  return { parts, suffix, raw: s };
}

/** Newer-first comparator. */
function compareVersionsDesc(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const d = (pb.parts[i] ?? 0) - (pa.parts[i] ?? 0);
    if (d) return d;
  }
  return pb.suffix - pa.suffix;
}

function versionsEqual(a, b) {
  return parseVersion(a).raw === parseVersion(b).raw;
}

/** True when `a` is a strictly newer build than `b`. */
function isNewer(a, b) {
  return compareVersionsDesc(a, b) < 0;
}

/** Fetch + cache the CDN manifest. */
export async function getManifest({ force = false } = {}) {
  if (!force && _cache.data && Date.now() - _cache.at < MANIFEST_TTL_MS) return _cache.data;
  let res;
  try {
    res = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(10_000) });
  } catch (err) {
    throw Object.assign(new Error(`Firmware CDN unreachable: ${err.message}`), { status: 502 });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Firmware manifest unavailable (HTTP ${res.status})`), { status: 502 });
  }
  const data = await res.json().catch(() => null);
  const versions = Array.isArray(data?.versions) ? data.versions : [];
  _cache = { at: Date.now(), data: { versions, latest_version: data?.latest_version ?? null } };
  return _cache.data;
}

/**
 * Available firmware versions for a printer's model, newest-first, each flagged
 * whether it matches the printer's currently-reported version.
 */
export async function getAvailableForPrinter(printerId) {
  const printer = await getById(printerId);
  const model = mapPrinterModel(printer);
  // firmwareVersion is set from the Connect INFO event; fall back to the
  // `firmware` captured at registration before the first INFO arrives.
  const current = printer.connectionDetails?.firmwareVersion ?? printer.connectionDetails?.firmware ?? null;
  const live = printer.connectMode === 'connect_server' && hasLiveConnectSocket(printerId);

  if (!model) {
    return { model: null, currentVersion: current, canUpdate: false,
      reason: 'Could not determine the printer model', versions: [] };
  }

  const manifest = await getManifest().catch((err) => {
    logger.warn(`[firmware] manifest fetch failed: ${err.message}`);
    return { versions: [] };
  });

  const versions = manifest.versions
    .filter((v) => v.model === model)
    .sort((a, b) => compareVersionsDesc(a.version, b.version))
    .map((v) => ({
      version: v.version,
      url: v.url,
      size: v.size ?? null,
      built_at: v.built_at ?? null,
      isCurrent: !!current && versionsEqual(v.version, current),
    }));

  return {
    model,
    currentVersion: current,
    connectMode: printer.connectMode,
    canUpdate: live,
    reason: live ? null
      : (printer.connectMode !== 'connect_server'
        ? 'Over-the-air updates are only available for printers running SpoolSync custom firmware'
        : 'Printer is not currently connected'),
    versions,
  };
}

/**
 * Update status for many printers at once, keyed by printerId — backs the
 * "update available" badge on the printers list.
 *
 * Takes printers the caller has already loaded and reads the cached manifest
 * once, so badging the whole list costs no extra queries and at most one CDN
 * fetch every MANIFEST_TTL_MS.
 */
export async function getUpdateStatusMany(printers) {
  const manifest = await getManifest().catch((err) => {
    logger.warn(`[firmware] manifest fetch failed: ${err.message}`);
    return { versions: [] };
  });
  return computeUpdateStatus(printers, manifest.versions, hasLiveConnectSocket);
}

/**
 * Pure core of getUpdateStatusMany, split out for testability: given the
 * printers, the manifest's version list, and a "is this printer live?"
 * predicate, produce the per-printer badge status. No I/O.
 */
function computeUpdateStatus(printers, versions, isLive) {
  // Newest build per model, computed once rather than per printer.
  const newestByModel = new Map();
  for (const v of versions) {
    const best = newestByModel.get(v.model);
    if (!best || isNewer(v.version, best.version)) newestByModel.set(v.model, v);
  }

  const status = {};
  for (const printer of printers) {
    const model = mapPrinterModel(printer);
    const current = printer.connectionDetails?.firmwareVersion ?? printer.connectionDetails?.firmware ?? null;
    const latest = model ? newestByModel.get(model) ?? null : null;
    // Only SpoolSync custom-firmware printers can take these builds; stock
    // printers would otherwise be badged for an update they can't apply.
    const eligible = printer.connectMode === 'connect_server';

    status[printer.printerId] = {
      model,
      currentVersion: current,
      latestVersion: latest?.version ?? null,
      // Compared by ordering, not string equality, so "6.5.3" and "6.5.3+0"
      // are correctly treated as the same build. An unknown current version
      // (printer hasn't reported INFO yet) never counts as out of date.
      updateAvailable: !!(eligible && latest && current && isNewer(latest.version, current)),
      canUpdate: eligible && isLive(printer.printerId),
    };
  }
  return status;
}

/**
 * Start an OTA update: download the chosen .bbf and push it to the printer over
 * the websocket, then queue the flash. Returns once the transfer has been
 * kicked off; progress + completion are reported via Socket.IO events
 * (printer:firmware_progress / printer:firmware_flashing / printer:firmware_error).
 */
export async function startFirmwareUpdate(printerId, version) {
  const printer = await getById(printerId);

  if (printer.connectMode !== 'connect_server') {
    throw Object.assign(new Error('Over-the-air updates are only available for printers running SpoolSync custom firmware'), { status: 400 });
  }
  if (!hasLiveConnectSocket(printerId)) {
    throw Object.assign(new Error('Printer is not currently connected'), { status: 409 });
  }
  if (printer.status === 'PRINTING' || printer.status === 'PAUSED') {
    throw Object.assign(new Error('Printer is busy — cannot update firmware while a job is active'), { status: 409 });
  }

  const model = mapPrinterModel(printer);
  if (!model) throw Object.assign(new Error('Could not determine the printer model'), { status: 400 });

  const manifest = await getManifest();
  const entry = manifest.versions.find((v) => v.model === model && versionsEqual(v.version, version));
  if (!entry) {
    throw Object.assign(new Error(`No firmware "${version}" available for model ${model}`), { status: 404 });
  }

  // Download the .bbf into memory (a few MB).
  let res;
  try {
    res = await fetch(entry.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch (err) {
    throw Object.assign(new Error(`Could not download firmware from CDN: ${err.message}`), { status: 502 });
  }
  if (!res.ok) {
    throw Object.assign(new Error(`Firmware download failed (HTTP ${res.status})`), { status: 502 });
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (entry.size && buffer.length !== entry.size) {
    logger.warn(`[firmware] ${entry.file}: downloaded ${buffer.length}B, manifest says ${entry.size}B`);
  }
  logger.info(`[firmware] pushing ${entry.file} (${buffer.length} B) to printer ${printerId} over websocket`);

  const io = getIO();
  const emit = (event, extra) => io?.emit(event, { printerId, version, model, ...extra });
  emit('printer:firmware_progress', { progress: 0, sent: 0, total: buffer.length });

  // Push asynchronously; the API call returns "started" and the UI follows the
  // Socket.IO events. The inline-download protocol is driven by the printer's
  // chunk requests over the websocket.
  pushInlineFile(printerId, {
    buffer,
    destPath: `/usb/${USB_DEST}`,
    onProgress: (sent) =>
      emit('printer:firmware_progress', { progress: Math.round((sent / buffer.length) * 100), sent, total: buffer.length }),
  })
    .then(async () => {
      emit('printer:firmware_progress', { progress: 100, sent: buffer.length, total: buffer.length });
      await new Promise((r) => setTimeout(r, FINALIZE_GRACE_MS));
      await queueGcode(printerId, `M997 S0 O /usb/${USB_DEST}`);
      emit('printer:firmware_flashing', {});
      logger.info(`[firmware] transfer to ${printerId} complete; queued M997 flash`);
    })
    .catch((err) => {
      emit('printer:firmware_error', { message: err.message });
      logger.error(`[firmware] push to ${printerId} failed: ${err.message}`);
    });

  return { started: true, model, version: entry.version, size: buffer.length };
}

// Test seam for pure helpers (model mapping + version ordering).
export const __test = { presetForModelString, compareVersionsDesc, versionsEqual, parseVersion, computeUpdateStatus };
