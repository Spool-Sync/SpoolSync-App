import path from 'path';
import * as printerService from '../services/printerService.js';
import * as printerLedService from '../services/printerLedService.js';
import * as firmwareService from '../services/spoolSyncFirmwareService.js';
import * as printerFileService from '../services/printerFileService.js';
import { uploadDirectToPrinter } from '../services/printerPrintService.js';
import * as printerControlService from '../services/printerControlService.js';
import { streamCamera, snapshotCamera } from '../services/cameraService.js';
import * as timelapseService from '../services/timelapseService.js';
import {
  queueFilamentLoad,
  queueFilamentUnload,
  queueFilamentChange,
  queueSendFileInfo,
  queueGcode,
  queueCommand,
} from '../services/connectServerService.js';
import { getIO } from '../websocket/index.js';
import logger from '../middleware/logger.js';
import { PrismaClient } from '@prisma/client';
import { cacheGet, cacheSet, cacheDel } from '../utils/cache.js';

const prisma = new PrismaClient();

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
    res.json(printers);
  } catch (err) {
    next(err);
  }
}

export async function getOne(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    res.json(printer);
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

export async function getFirmwareSettings(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (!firmwareService.isBuddyPrinter(printer))
      return res.status(400).json({ message: 'Requires prusalink_buddy firmware' });
    res.json(await firmwareService.getSettings(printer.connectionDetails));
  } catch (err) { next(err); }
}

export async function updateFirmwareSettings(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (!firmwareService.isBuddyPrinter(printer))
      return res.status(400).json({ message: 'Requires prusalink_buddy firmware' });
    res.json(await firmwareService.updateSettings(printer.connectionDetails, req.body));
  } catch (err) { next(err); }
}

export async function firmwareFilamentLoad(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode === 'connect_server') {
      await queueFilamentLoad(printer.printerId, req.body.tool ?? 0);
      return res.status(202).json({ queued: true, message: 'Filament load queued, executes within 30s' });
    }
    if (!firmwareService.isBuddyPrinter(printer))
      return res.status(400).json({ message: 'Requires prusalink_buddy firmware or connect_server mode' });
    const ok = await firmwareService.triggerFilamentLoad(printer.connectionDetails, req.body.tool ?? 0);
    res.json({ ok });
  } catch (err) { next(err); }
}

export async function firmwareFilamentUnload(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode === 'connect_server') {
      await queueFilamentUnload(printer.printerId, req.body.tool ?? 0);
      return res.status(202).json({ queued: true, message: 'Filament unload queued, executes within 30s' });
    }
    if (!firmwareService.isBuddyPrinter(printer))
      return res.status(400).json({ message: 'Requires prusalink_buddy firmware or connect_server mode' });
    const ok = await firmwareService.triggerFilamentUnload(printer.connectionDetails, req.body.tool ?? 0);
    res.json({ ok });
  } catch (err) { next(err); }
}

export async function firmwareFilamentChange(req, res, next) {
  try {
    const printer = await printerService.getById(req.params.printerId);
    if (printer.connectMode === 'connect_server') {
      await queueFilamentChange(printer.printerId, req.body.tool ?? 0);
      return res.status(202).json({ queued: true, message: 'Filament change queued, executes within 30s' });
    }
    if (!firmwareService.isBuddyPrinter(printer))
      return res.status(400).json({ message: 'Requires prusalink_buddy firmware or connect_server mode' });
    const ok = await firmwareService.triggerFilamentChange(printer.connectionDetails, req.body.tool ?? 0, !!req.body.replace);
    res.json({ ok });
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

export async function updateTimelapseConfig(req, res, next) {
  try {
    const { printerId } = req.params;
    const { enabled } = req.body;

    const existing = await prisma.printer.findUniqueOrThrow({ where: { printerId } });
    const existingCfg = existing.timelapseConfig ?? {};

    const newCfg = { ...existingCfg, enabled: !!enabled };
    const updated = await prisma.printer.update({
      where: { printerId },
      data: { timelapseConfig: newCfg },
    });

    // Mirror to firmware if this is a buddy printer
    let firmwareWarning = null;
    if (firmwareService.isBuddyPrinter(existing)) {
      await firmwareService.updateSettings(existing.connectionDetails, { timelapse_enabled: !!enabled })
        .catch((err) => {
          logger.warn(`[timelapse] Failed to mirror enabled flag to firmware: ${err.message}`);
          firmwareWarning = `Setting saved, but could not update firmware (${err.message}). Check the printer API key.`;
        });
    }

    res.json({ ...updated, firmwareWarning });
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
