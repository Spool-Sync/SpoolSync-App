import path from 'path';
import * as printerService from '../services/printerService.js';
import * as printerLedService from '../services/printerLedService.js';
import * as printerFileService from '../services/printerFileService.js';
import { uploadDirectToPrinter } from '../services/printerPrintService.js';
import * as printerControlService from '../services/printerControlService.js';
import { streamCamera, snapshotCamera, servePoster } from '../services/cameraService.js';
import * as timelapseService from '../services/timelapseService.js';
import * as recordingService from '../services/recordingService.js';
import * as firmwareService from '../services/firmwareService.js';
import {
  queueFilamentLoad,
  queueFilamentUnload,
  queueFilamentChange,
  queueSendFileInfo,
  queueGcode,
  queueCommand,
  queueMove,
  queueMoveTo,
  queueHome,
  queueSelectTool,
  queueParkTool,
  printerIsMmu,
} from '../services/connectServerService.js';
import { getIO } from '../websocket/index.js';
import logger from '../middleware/logger.js';
import { PrismaClient } from '@prisma/client';
import { cacheGet, cacheSet, cacheDel } from '../utils/cache.js';
import { getProxyStatus } from '../services/prusaUpstreamService.js';

const prisma = new PrismaClient();

// Attach Prusa Connect proxy health for the UI, and NEVER leak the raw
// prusaConnectToken to clients. `prusaProxy.enabled` = printer is in
// single-connection/proxy mode; `.state` = down|connecting|connected|error.
function withProxyStatus(printer) {
  if (!printer) return printer;
  const { prusaConnectToken, ...rest } = printer;
  return { ...rest, prusaProxy: { enabled: !!prusaConnectToken, ...getProxyStatus(printer.printerId) } };
}

export async function cameraStream(req, res, next) {
  try {
    await streamCamera(req.params.printerId, res);
  } catch (err) {
    next(err);
  }
}

export async function cameraSnapshot(req, res, next) {
  try {
    await snapshotCamera(req.params.printerId, res);
  } catch (err) {
    next(err);
  }
}

export async function cameraPoster(req, res, next) {
  try {
    await servePoster(req.params.printerId, res);
  } catch (err) {
    next(err);
  }
}

export async function create(req, res, next) {
  try {
    const printer = await printerService.create(req.body);
    res.status(201).json(printer);
  } catch (err) {
    next(err);
  }
}

export async function list(req, res, next) {
  try {
    const printers = await printerService.list(req.query);
    res.json(printers.map(withProxyStatus));
  } catch (err) {
    next(err);
  }
}

export async function getOne(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    res.json(withProxyStatus(printer));
  } catch (err) {
    next(err);
  }
}

export async function update(req, res, next) {
  try {
    const printer = await printerService.update(req.params.printerId, req.body);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function remove(req, res, next) {
  try {
    await printerService.remove(req.params.printerId);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

export async function syncStatus(req, res, next) {
  try {
    const printer = await printerService.syncStatus(req.params.printerId);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function setSpoolHolderCount(req, res, next) {
  try {
    const count = parseInt(req.body.count);
    if (isNaN(count) || count < 0) return res.status(400).json({ message: 'count must be a non-negative integer' });
    const printer = await printerService.setSpoolHolderCount(req.params.printerId, count);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function configureHolder(req, res, next) {
  try {
    const holder = await printerService.configureHolder(req.params.spoolHolderId, req.body);
    res.json(holder);
  } catch (err) {
    next(err);
  }
}

export async function assignSpool(req, res, next) {
  try {
    const printer = await printerService.assignSpoolToHolder(req.params.spoolHolderId, req.body.spoolId, !!req.body.force);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function removeSpool(req, res, next) {
  try {
    const printer = await printerService.removeSpoolFromHolder(req.params.spoolHolderId, !!req.query.force);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function getPrintJobs(req, res, next) {
  try {
    const jobs = await printerService.getPrintJobs(req.params.printerId);
    res.json(jobs);
  } catch (err) {
    next(err);
  }
}

export async function reloadFilaments(req, res, next) {
  try {
    const { assignments } = req.body;
    if (!Array.isArray(assignments)) return res.status(400).json({ message: 'assignments must be an array' });
    const printer = await printerService.reloadFilaments(req.params.printerId, assignments);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function stageSpool(req, res, next) {
  try {
    const printer = await printerService.stageSpoolToHolder(req.params.spoolHolderId, req.body.spoolId);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function clearStagedSpool(req, res, next) {
  try {
    const printer = await printerService.clearStagedSpool(req.params.spoolHolderId);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function beginReload(req, res, next) {
  try {
    const printer = await printerService.beginReload(req.params.printerId);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function pushCatalog(req, res, next) {
  try {
    await printerService.pushCatalog(req.params.printerId);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

export async function associateSpoolHolder(req, res, next) {
  try {
    const printer = await printerService.associateSpoolHolder(req.params.printerId, req.body.spoolHolderId);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function dissociateSpoolHolder(req, res, next) {
  try {
    const printer = await printerService.dissociateSpoolHolder(req.params.printerId, req.body.spoolHolderId);
    res.json(printer);
  } catch (err) {
    next(err);
  }
}

export async function firmwareFilamentLoad(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode !== 'connect_server')
      return res.status(400).json({ message: 'Requires connect_server firmware' });
    const material = req.body.material ? String(req.body.material) : null;
    await queueFilamentLoad(printer.printerId, req.body.tool ?? 0, material ? { material } : null);
    res.status(202).json({ queued: true, message: 'Filament load queued, executes within 30s' });
  } catch (err) { next(err); }
}

export async function firmwareFilamentUnload(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode !== 'connect_server')
      return res.status(400).json({ message: 'Requires connect_server firmware' });
    await queueFilamentUnload(printer.printerId, req.body.tool ?? 0);
    res.status(202).json({ queued: true, message: 'Filament unload queued, executes within 30s' });
  } catch (err) { next(err); }
}

export async function firmwareFilamentChange(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode !== 'connect_server')
      return res.status(400).json({ message: 'Requires connect_server firmware' });
    await queueFilamentChange(printer.printerId, req.body.tool ?? 0);
    res.status(202).json({ queued: true, message: 'Filament change queued, executes within 30s' });
  } catch (err) { next(err); }
}

export async function firmwareDialogResponse(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode !== 'connect_server')
      return res.status(400).json({ message: 'Requires connect_server firmware' });
    const { dialog_id, button } = req.body;
    if (!dialog_id || !button)
      return res.status(400).json({ message: 'dialog_id and button are required' });
    await queueCommand(printer.printerId, { command: 'DIALOG_ACTION', kwargs: { dialog_id, button } });
    res.status(202).json({ queued: true });
  } catch (err) { next(err); }
}

// ── Manual motion control (jog / home / toolchange) ──────────────────
// Guard shared by every motion endpoint: must be a connect_server printer and
// must not be mid-print (PRINTING/PAUSED) — jogging the head then would ruin
// the job or crash the carriage. Returns the printer when safe, or null after
// having already sent the appropriate error response.
async function requireIdleConnectPrinter(req, res) {
  const printer = await printerService.getById(req.params.printerId);
  if (printer.connectMode !== 'connect_server') {
    res.status(400).json({ message: 'Requires connect_server firmware' });
    return null;
  }
  if (printer.status === 'PRINTING' || printer.status === 'PAUSED') {
    res.status(409).json({ message: 'Printer is busy printing — manual control is disabled' });
    return null;
  }
  return printer;
}

export async function firmwareMove(req, res, next) {
  try {
    const printer = await requireIdleConnectPrinter(req, res);
    if (!printer) return;
    const axis = String(req.body.axis ?? '').toUpperCase();
    const distance = Number(req.body.distance);
    if (!['X', 'Y', 'Z', 'E'].includes(axis))
      return res.status(400).json({ message: 'axis must be one of X, Y, Z, E' });
    if (!Number.isFinite(distance) || distance === 0)
      return res.status(400).json({ message: 'distance must be a non-zero number' });
    await queueMove(printer.printerId, axis, distance);
    res.status(202).json({ queued: true, message: 'Move queued, executes within 30s' });
  } catch (err) { next(err); }
}

// Absolute move (manual-control XY pad / Z slider). Body: { x?, y?, z?, feedrate? }.
export async function firmwareMoveTo(req, res, next) {
  try {
    const printer = await requireIdleConnectPrinter(req, res);
    if (!printer) return;
    const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    const coords = { x: num(req.body.x), y: num(req.body.y), z: num(req.body.z) };
    const provided = ['x', 'y', 'z'].filter((k) => coords[k] !== undefined);
    if (!provided.length)
      return res.status(400).json({ message: 'provide at least one of x, y, z' });
    if (provided.some((k) => !Number.isFinite(coords[k]) || coords[k] < 0))
      return res.status(400).json({ message: 'coordinates must be non-negative numbers' });
    await queueMoveTo(printer.printerId, coords, num(req.body.feedrate));
    res.status(202).json({ queued: true, message: 'Move queued, executes within 30s' });
  } catch (err) { next(err); }
}

export async function firmwareHome(req, res, next) {
  try {
    const printer = await requireIdleConnectPrinter(req, res);
    if (!printer) return;
    const axes = req.body.axes ? String(req.body.axes) : null;
    await queueHome(printer.printerId, axes);
    res.status(202).json({ queued: true, message: 'Home queued, executes within 30s' });
  } catch (err) { next(err); }
}

export async function firmwareTool(req, res, next) {
  try {
    const printer = await requireIdleConnectPrinter(req, res);
    if (!printer) return;
    // Tool controls are only meaningful on a toolchanger (multi-tool, not MMU).
    const d = printer.connectionDetails ?? {};
    const toolCount = d.extruderCount ?? d.tool_count ?? 1;
    const isToolchanger = toolCount > 1 && !printerIsMmu(printer);
    if (!isToolchanger)
      return res.status(400).json({ message: 'Tool control requires a toolchanger printer' });
    const action = req.body.action ?? 'select';
    if (action === 'park') {
      await queueParkTool(printer.printerId, toolCount);
      return res.status(202).json({ queued: true, message: 'Park queued, executes within 30s' });
    }
    if (action === 'select') {
      const tool = Number(req.body.tool);
      if (!Number.isInteger(tool) || tool < 0 || tool >= toolCount)
        return res.status(400).json({ message: `tool must be an integer 0..${toolCount - 1}` });
      await queueSelectTool(printer.printerId, tool);
      return res.status(202).json({ queued: true, message: 'Tool select queued, executes within 30s' });
    }
    return res.status(400).json({ message: "action must be 'select' or 'park'" });
  } catch (err) { next(err); }
}

export async function listPrinterFiles(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode === 'connect_server') {
      // Check Valkey first (fastest), fall back to DB-cached copy in currentJobDetails.
      const cachedFiles =
        (await cacheGet(`printer:files:${printer.printerId}`)) ??
        printer.currentJobDetails?.files ??
        null;
      // Always queue a background refresh so data stays fresh.
      await queueSendFileInfo(printer.printerId, '/usb');
      if (cachedFiles) {
        return res.json({ files: cachedFiles, cached: true, refreshing: true });
      }
      return res.status(202).json({
        files: [],
        cached: false,
        message: 'File list requested from printer, retry in up to 30s',
      });
    }
    res.json(await printerFileService.listPrinterFiles(req.params.printerId));
  } catch (err) { next(err); }
}

export async function startPrinterFilePrint(req, res, next) {
  try {
    if (!req.body.filename) return res.status(400).json({ message: 'filename is required' });
    res.json(await printerFileService.startPrinterFilePrint(req.params.printerId, req.body.filename));
  } catch (err) { next(err); }
}

export async function uploadFileToPrinter(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ message: 'No file provided' });
    const printAfterUpload = req.body.printAfterUpload === 'true' || req.body.printAfterUpload === true;
    const uploadId = req.body.uploadId ?? null;
    const result = await uploadDirectToPrinter(
      req.params.printerId,
      req.file.buffer,
      req.file.originalname,
      { printAfterUpload, uploadId },
    );
    res.json(result);
  } catch (err) { next(err); }
}

export async function deletePrinterFile(req, res, next) {
  try {
    const { path: filePath } = req.query;
    if (!filePath) return res.status(400).json({ message: 'path query param is required' });

    const printer = await printerService.getById(req.params.printerId);

    if (printer.connectMode === 'connect_server') {
      const filename = filePath.split('/').pop();
      // Remove from Valkey cache immediately so the UI stays consistent
      const cached = await cacheGet(`printer:files:${printer.printerId}`);
      if (cached) {
        const updated = cached.filter((f) => f.name !== filename);
        await cacheSet(`printer:files:${printer.printerId}`, updated);
        getIO()?.emit('printer:files_updated', { printerId: printer.printerId, files: updated });
      }
      await cacheDel(`printer:thumbnail:${printer.printerId}:${filename}`);
      // Tell the firmware to delete the file on its next telemetry cycle
      await queueCommand(printer.printerId, { command: 'DELETE_FILE', kwargs: { path: filename } });
      return res.json({ ok: true });
    }

    res.json(await printerFileService.deletePrinterFile(req.params.printerId, filePath));
  } catch (err) { next(err); }
}

export async function flashFirmwareFile(req, res, next) {
  try {
    const { filename } = req.body;
    if (!filename) return res.status(400).json({ message: 'filename is required' });
    if (!filename.toLowerCase().endsWith('.bbf')) {
      return res.status(400).json({ message: 'Only .bbf firmware files can be flashed' });
    }
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode !== 'connect_server') {
      return res.status(400).json({ message: 'Firmware flash from file is only supported for connect_server printers' });
    }
    // Strip any leading path — firmware expects just the SFN on /usb/
    const basename = filename.split('/').pop();
    await queueGcode(printer.printerId, `M997 S0 /usb/${basename}`);
    res.status(202).json({ queued: true, message: `Firmware flash queued for ${basename}, printer will reboot` });
  } catch (err) { next(err); }
}

// List the firmware versions available (from the CDN manifest) for this
// printer's model, newest first.
// Update-available status for every printer at once, keyed by printerId.
// Backs the badge on the printers list — one call instead of one per printer.
export async function getFirmwareUpdates(req, res, next) {
  try {
    const printers = await printerService.list();
    res.json(await firmwareService.getUpdateStatusMany(printers));
  } catch (err) { next(err); }
}

export async function getFirmwareAvailable(req, res, next) {
  try {
    res.json(await firmwareService.getAvailableForPrinter(req.params.printerId));
  } catch (err) { next(err); }
}

// Start an over-the-air firmware update: push the chosen .bbf to the printer
// over its websocket, then flash. Refuses (409) if the printer is busy or
// disconnected. Progress is reported via Socket.IO (printer:firmware_*).
export async function updateFirmware(req, res, next) {
  try {
    const { version } = req.body ?? {};
    if (!version) return res.status(400).json({ message: 'version is required' });
    const result = await firmwareService.startFirmwareUpdate(req.params.printerId, version);
    res.status(202).json(result);
  } catch (err) { next(err); }
}

export async function setLeds(req, res, next) {
  try {
    const { effect = 'solid', color = { r: 255, g: 255, b: 255 }, zone = 'all' } = req.body;
    await printerLedService.startEffect(req.params.printerId, effect, color, zone);
    res.json(printerLedService.getActiveEffect(req.params.printerId));
  } catch (err) {
    next(err);
  }
}

export async function stopLeds(req, res, next) {
  try {
    await printerLedService.startEffect(req.params.printerId, 'restore');
    res.json({ effect: null });
  } catch (err) {
    next(err);
  }
}

const RECORDING_MODES = new Set(['DISABLED', 'TIMELAPSE', 'PRINT']);

export async function updateTimelapseConfig(req, res, next) {
  try {
    const { printerId } = req.params;
    const { mode, enabled } = req.body;

    const existing = await prisma.printer.findUniqueOrThrow({ where: { printerId } });
    const existingCfg = existing.timelapseConfig ?? {};

    // Prefer the new `mode` field; fall back to the legacy boolean `enabled`.
    let newMode;
    if (mode !== undefined) {
      if (!RECORDING_MODES.has(mode)) {
        return res.status(400).json({ error: `Invalid recording mode: ${mode}` });
      }
      newMode = mode;
    } else {
      const prev = existingCfg.mode && existingCfg.mode !== 'DISABLED' ? existingCfg.mode : 'TIMELAPSE';
      newMode = enabled ? prev : 'DISABLED';
    }

    const newCfg = { ...existingCfg, mode: newMode, enabled: newMode !== 'DISABLED' };
    const updated = await prisma.printer.update({
      where: { printerId },
      data: { timelapseConfig: newCfg },
    });

    // Apply the change to any in-progress print immediately.
    recordingService.reconcile(printerId)
      .catch((e) => logger.warn(`[recording] reconcile failed for ${printerId}: ${e.message}`));

    res.json(updated);
  } catch (err) { next(err); }
}

export async function listTimelapse(req, res, next) {
  try {
    const videos = await timelapseService.listVideos(req.params.printerId);
    res.json(videos);
  } catch (err) { next(err); }
}

export async function listAllTimelapses(req, res, next) {
  try {
    const { printerId } = req.query;
    const videos = await timelapseService.listAllVideos(printerId ?? null);

    // Enrich each entry with the printer name
    const printerIds = [...new Set(videos.map((v) => v.printerId))];
    const printerRows = await prisma.printer.findMany({
      where: { printerId: { in: printerIds } },
      select: { printerId: true, name: true },
    });
    const nameMap = Object.fromEntries(printerRows.map((p) => [p.printerId, p.name]));

    res.json(videos.map((v) => ({ ...v, printerName: nameMap[v.printerId] ?? v.printerId })));
  } catch (err) { next(err); }
}

export async function proxyFileThumbnail(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    const filePath = req.query.path;
    if (!filePath) return res.status(400).json({ message: 'path query param is required' });

    if (printer.connectMode === 'connect_server') {
      const filename = filePath.split('/').pop();
      const b64 = await cacheGet(`printer:thumbnail:${printer.printerId}:${filename}`);
      if (!b64) return res.status(404).json({ message: 'Thumbnail not yet available' });
      res.set('Content-Type', 'image/png');
      res.set('Cache-Control', 'public, max-age=3600');
      return res.send(Buffer.from(b64, 'base64'));
    }

    const base_url = (printer.connectionDetails?.base_url ?? '').replace(/\/+$/, '');
    const apiKey = printer.connectionDetails?.apiKey;
    // Sanitize: strip any leading slashes and path traversal
    const safePath = filePath.replace(/^\/+/, '').replace(/\.\./g, '');
    const thumbUrl = `${base_url}/thumb/l/${safePath}`;

    let upstream;
    try {
      upstream = await fetch(thumbUrl, {
        headers: { ...(apiKey ? { 'X-Api-Key': apiKey } : {}) },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return res.status(504).json({ message: 'Could not reach printer for thumbnail' });
    }
    if (!upstream.ok) return res.status(404).json({ message: 'Thumbnail not available' });

    res.set('Content-Type', upstream.headers.get('content-type') || 'image/png');
    res.set('Cache-Control', 'public, max-age=3600');
    const buf = await upstream.arrayBuffer();
    res.send(Buffer.from(buf));
  } catch (err) { next(err); }
}

export async function deleteTimelapse(req, res, next) {
  try {
    const { printerId, jobId } = req.params;
    await timelapseService.deleteTimelapse(printerId, jobId);
    res.status(204).send();
  } catch (err) { next(err); }
}

export async function serveTimelapseFile(req, res, next) {
  try {
    const { printerId, jobId, filename } = req.params;
    // Sanitize path components to prevent directory traversal
    const safePrinterId = path.basename(printerId);
    const safeJobId = path.basename(jobId);
    const safeFilename = path.basename(filename);
    const filePath = timelapseService.frameDir(safePrinterId, safeJobId);
    const fullPath = path.join(filePath, safeFilename);
    res.sendFile(fullPath, (err) => { if (err) next(err); });
  } catch (err) { next(err); }
}

// ── Print job controls ────────────────────────────────────────────────────────

export async function pauseJob(req, res, next) {
  try { res.json(await printerControlService.pauseJob(req.params.printerId)); }
  catch (err) { next(err); }
}

export async function resumeJob(req, res, next) {
  try { res.json(await printerControlService.resumeJob(req.params.printerId)); }
  catch (err) { next(err); }
}

export async function stopJob(req, res, next) {
  try { res.json(await printerControlService.stopJob(req.params.printerId)); }
  catch (err) { next(err); }
}

export async function getTuneState(req, res, next) {
  try { res.json(await printerControlService.getTuneState(req.params.printerId)); }
  catch (err) { next(err); }
}

export async function applyTune(req, res, next) {
  try { res.json(await printerControlService.tune(req.params.printerId, req.body)); }
  catch (err) { next(err); }
}
