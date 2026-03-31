import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';
import * as integrationService from './integrationService.js';
import { updateWeight } from './spoolService.js';
import logger from '../middleware/logger.js';
import {
  isBuddyPrinter,
  detectCustomFirmware,
  fetchPrinterInfo,
  setSpoolSyncEnabled,
  pushFilamentToFirmware,
  triggerFilamentLoad,
  triggerFilamentUnload,
  triggerFilamentChange,
  configureSyslog,
  fetchFilamentSensorState,
  fetchFilamentState,
  pushCatalogToFirmware,
  sendSpoolSyncCredentials,
} from './spoolSyncFirmwareService.js';
import { generatePrinterToken } from './apiTokenService.js';
import {
  queueFilamentLoad,
  queueFilamentUnload,
  queueFilamentChange,
} from './connectServerService.js';
import * as timelapseService from './timelapseService.js';

// PrusaLink integration types that might be running custom firmware.
const UPGRADEABLE_TYPES = new Set(['prusalink']);
// How long to wait between re-probes of a standard prusalink printer (ms).
const FIRMWARE_RECHECK_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
// In-memory cache: printerId → timestamp of last firmware probe.
const firmwareCheckCache = new Map();
// In-memory cache: printerId → timestamp of last extruder-count sync (buddy printers).
const extruderSyncCache = new Map();

const prisma = new PrismaClient();

// States that indicate a print job finished (not paused, not error)
const PRINT_COMPLETED_STATES = new Set(['OPERATIONAL', 'UNKNOWN', 'OFFLINE']);

const printerInclude = {
  spoolHolders: {
    include: {
      esp32Device: { select: { deviceId: true, name: true } },
      associatedSpool: { include: { filamentType: true } },
      stagedSpool: { include: { filamentType: true } },
    },
    orderBy: { slotIndex: 'asc' },
  },
};

export async function create(data) {
  // Auto-detect custom firmware: if the user picked a standard prusalink type
  // but the printer is actually running our custom firmware, transparently
  // upgrade the type before saving so the full buddy auto-config runs.
  let resolvedType = data.type;
  if (UPGRADEABLE_TYPES.has(data.type)) {
    const isCustom = await detectCustomFirmware(data.connectionDetails);
    if (isCustom) {
      logger.info(`[printerService] custom firmware detected at ${data.connectionDetails?.base_url} — upgrading type to prusalink_buddy`);
      resolvedType = 'prusalink_buddy';
    }
  }

  const printer = await prisma.printer.create({
    data: { ...data, type: resolvedType },
    include: printerInclude,
  });
  getIO()?.emit('printer:created', printer);

  // Auto-configure prusalink_buddy printers: detect extruder count and enable SpoolSync mode.
  if (isBuddyPrinter(printer)) {
    await _runBuddyAutoConfig(printer);
  }

  // Mark this printer as freshly checked so polling doesn't immediately re-probe.
  firmwareCheckCache.set(printer.printerId, Date.now());

  return getById(printer.printerId);
}

/**
 * Run the full prusalink_buddy auto-configuration for a newly detected printer:
 *  1. Fetch extruder count and create the right number of spool holder slots.
 *  2. Enable SpoolSync mode on the firmware.
 */
async function _runBuddyAutoConfig(printer) {
  const cd = printer.connectionDetails;
  const info = await fetchPrinterInfo(cd);
  const extruderCount = info?.extruder_count ?? 1;
  if (extruderCount > 0) {
    await setSpoolHolderCount(printer.printerId, extruderCount);
  }
  await setSpoolSyncEnabled(cd, true);

  // Push syslog destination if configured via env var
  const syslogHost = process.env.SYSLOG_HOST;
  if (syslogHost) {
    await configureSyslog(cd, syslogHost);
  }

  // Generate a per-printer callback token and send it along with the SpoolSync
  // server URL.  The printer stores these so it can authenticate callbacks to
  // SpoolSync (e.g. when the user selects a spool from the catalog on the LCD).
  const externalUrl = process.env.SPOOLSYNC_EXTERNAL_URL;
  if (externalUrl) {
    const printerToken = await generatePrinterToken(printer.printerId);
    await sendSpoolSyncCredentials(cd, externalUrl, printerToken);
  } else {
    logger.warn('[printerService] SPOOLSYNC_EXTERNAL_URL not set — printer callback credentials not sent');
  }

  // The printer will pull its spool catalog from GET /api/v1/printer-callbacks/catalog
  // on its own schedule — no push needed here.
}

/**
 * Check if a standard prusalink printer is now running custom firmware and,
 * if so, upgrade it in the database and run buddy auto-config.
 * Uses an in-memory TTL cache to avoid probing on every poll.
 * Returns the (possibly upgraded) printer record.
 */
async function _maybeUpgradeToBuddy(printer) {
  if (!UPGRADEABLE_TYPES.has(printer.type)) return printer;

  const lastCheck = firmwareCheckCache.get(printer.printerId) ?? 0;
  if (Date.now() - lastCheck < FIRMWARE_RECHECK_INTERVAL_MS) return printer;

  firmwareCheckCache.set(printer.printerId, Date.now());

  const isCustom = await detectCustomFirmware(printer.connectionDetails);
  if (!isCustom) return printer;

  logger.info(`[printerService] custom firmware detected on existing printer ${printer.printerId} (${printer.name}) — upgrading to prusalink_buddy`);

  const upgraded = await prisma.printer.update({
    where: { printerId: printer.printerId },
    data: { type: 'prusalink_buddy' },
    include: printerInclude,
  });
  getIO()?.emit('printer:updated', upgraded);

  await _runBuddyAutoConfig(upgraded);
  return getById(printer.printerId);
}

// Inject features array from the integration config into a printer record.
async function _withFeatures(printer) {
  const features = await integrationService.getFeatures(printer.type);
  return { ...printer, features };
}

async function _withFeaturesMany(printers) {
  return Promise.all(printers.map(_withFeatures));
}

export async function list() {
  const printers = await prisma.printer.findMany({ include: printerInclude, orderBy: { name: 'asc' } });
  return _withFeaturesMany(printers);
}

export async function getById(printerId) {
  const printer = await prisma.printer.findUniqueOrThrow({ where: { printerId }, include: printerInclude });
  return _withFeatures(printer);
}

export async function update(printerId, data) {
  const printer = await prisma.printer.update({ where: { printerId }, data, include: printerInclude });
  getIO()?.emit('printer:updated', printer);
  return printer;
}

export async function remove(printerId) {
  await prisma.printer.delete({ where: { printerId } });
  getIO()?.emit('printer:deleted', { printerId });
}

export async function syncStatus(printerId) {
  let printer = await getById(printerId);

  // Push-mode printers (connect_server) report their own status via /p/telemetry.
  // Nothing to poll — return the current record so the polling loop can run staleness checks.
  if (printer.connectMode === 'connect_server') {
    return printer;
  }

  // Opportunistically upgrade standard prusalink printers to prusalink_buddy
  // if we detect the custom firmware (throttled to once per 10 minutes).
  printer = await _maybeUpgradeToBuddy(printer);

  // For buddy printers: fetch firmware info on every poll to get active_tool in real-time.
  // Reuse the same response to throttle the extruder_count change check (every 10 minutes).
  let activeTool = undefined;
  if (isBuddyPrinter(printer)) {
    const info = await fetchPrinterInfo(printer.connectionDetails);
    if (info?.active_tool != null) {
      activeTool = info.active_tool;
    }
    if (printer.features?.includes('filament_reload')) {
      const lastSync = extruderSyncCache.get(printerId) ?? 0;
      if (Date.now() - lastSync >= FIRMWARE_RECHECK_INTERVAL_MS) {
        extruderSyncCache.set(printerId, Date.now());
        const extruderCount = info?.extruder_count;
        if (extruderCount && extruderCount !== printer.spoolHolders.length) {
          logger.info(`[printerService] extruder count changed for ${printer.name}: ${printer.spoolHolders.length} → ${extruderCount}`);
          await setSpoolHolderCount(printerId, extruderCount);
          printer = await getById(printerId);
        }
      }
    }
  }

  const prevStatus = printer.status;

  const integration = await integrationService.getIntegration(printer.type);
  if (!integration) return printer;

  try {
    const newStatus = await integration.getStatus(printer.connectionDetails);
    const jobDetails = await integration.getPrintProgress(printer.connectionDetails);

    let printingStartedAt = printer.printingStartedAt;

    // ── Transition: → PRINTING ────────────────────────────────────────────────
    // Exclude PAUSED→PRINTING (timelapse resume) so printingStartedAt stays stable
    // as the timelapse session key for the whole print.
    if (newStatus === 'PRINTING' && prevStatus !== 'PRINTING' && prevStatus !== 'PAUSED') {
      printingStartedAt = new Date();
      // Snapshot start weights for all associated spools
      for (const holder of printer.spoolHolders) {
        if (holder.associatedSpoolId && holder.currentWeight_g != null) {
          await prisma.spool.update({
            where: { spoolId: holder.associatedSpoolId },
            data: { printStartWeight_g: holder.currentWeight_g },
          });
        }
      }
    }

    // ── Transition: PRINTING → completed ─────────────────────────────────────
    if (prevStatus === 'PRINTING' && PRINT_COMPLETED_STATES.has(newStatus)) {
      const jobStartedAt = printer.printingStartedAt ?? new Date();

      for (const holder of printer.spoolHolders) {
        if (!holder.associatedSpoolId) continue;

        const spool = await prisma.spool.findUnique({
          where: { spoolId: holder.associatedSpoolId },
          select: { spoolId: true, printStartWeight_g: true },
        });
        if (!spool) continue;

        const endWeight = holder.currentWeight_g;
        const startWeight = spool.printStartWeight_g;
        const filamentUsed = (startWeight != null && endWeight != null)
          ? Math.max(0, startWeight - endWeight)
          : null;

        // Record the print job
        await prisma.printJob.create({
          data: {
            printerId,
            spoolId: spool.spoolId,
            filamentUsed_g: filamentUsed,
            fileName: typeof jobDetails === 'object' ? (jobDetails?.fileName ?? jobDetails?.storagePath ?? null) : null,
            startedAt: jobStartedAt,
            completedAt: new Date(),
          },
        });

        // Now apply the accumulated weight change
        if (endWeight != null) {
          await updateWeight(spool.spoolId, endWeight, 'print_complete');
        }

        // Clear the snapshot
        await prisma.spool.update({
          where: { spoolId: spool.spoolId },
          data: { printStartWeight_g: null },
        });
      }

      printingStartedAt = null;
    }

    // ── Timelapse: compile on any print-end transition (normal OR interrupted) ──
    // Covers: PRINTING→OPERATIONAL (normal finish), PRINTING→ERROR (failure/cancel),
    //         PAUSED→ERROR/OPERATIONAL (interrupted while paused for a timelapse frame).
    const PRINT_ENDED_STATES = new Set(['OPERATIONAL', 'UNKNOWN', 'OFFLINE', 'ERROR']);
    const prevWasPrinting = prevStatus === 'PRINTING' || prevStatus === 'PAUSED';
    if (prevWasPrinting && PRINT_ENDED_STATES.has(newStatus)) {
      const tlCfg = printer.timelapseConfig;
      if (tlCfg?.frameCount > 0 && tlCfg?.currentJobId) {
        const jobId = tlCfg.currentJobId;
        // Compile asynchronously — don't block the sync cycle
        timelapseService.compileVideo(printerId, jobId)
          .then(() => logger.info(`[timelapse] Video compiled for printer ${printerId} job ${jobId}`))
          .catch((err) => logger.error(`[timelapse] Video compile failed for ${printerId}: ${err.message}`));
        // Reset frame counter so a subsequent print starts clean
        prisma.printer.update({
          where: { printerId },
          data: { timelapseConfig: { ...tlCfg, frameCount: 0, currentJobId: null } },
        }).catch(() => {});
      }
    }

    const updated = await prisma.printer.update({
      where: { printerId },
      data: {
        status: newStatus,
        currentJobDetails: jobDetails,
        printingStartedAt,
        ...(activeTool !== undefined ? { activeTool } : {}),
      },
      include: printerInclude,
    });

    getIO()?.emit('printer:status_update', { printerId, status: newStatus });
    if (jobDetails) getIO()?.emit('printer:job_update', { printerId, jobDetails });

    return updated;
  } catch (err) {
    logger.error(`[printerService] syncStatus failed for printer ${printerId} (${printer.name}): ${err.message}`);

    const errored = await prisma.printer.update({
      where: { printerId },
      data: { status: 'ERROR' },
      include: printerInclude,
    });
    getIO()?.emit('printer:status_update', { printerId, status: 'ERROR' });
    return errored;
  }
}

// Set the number of spool holder slots for a printer.
// Creates holders up to `count`; removes extras (preferring empty ones).
export async function setSpoolHolderCount(printerId, count) {
  const existing = await prisma.spoolHolder.findMany({
    where: { attachedPrinterId: printerId, assignmentType: 'PRINTER' },
    orderBy: { slotIndex: 'asc' },
  });

  const diff = count - existing.length;

  if (diff > 0) {
    // Determine the next slotIndex and display number from the current max.
    // Using max+1 (rather than length+1) keeps indices stable after deletions.
    const maxSlotIndex = existing.reduce((m, h) => Math.max(m, h.slotIndex ?? -1), -1);
    for (let i = 0; i < diff; i++) {
      const slotIndex = maxSlotIndex + 1 + i;
      await prisma.spoolHolder.create({
        data: {
          name: `Slot ${slotIndex + 1}`,
          slotIndex,
          type: 'PASSIVE',
          assignmentType: 'PRINTER',
          attachedPrinterId: printerId,
        },
      });
    }
  } else if (diff < 0) {
    // Remove extras, preferring unoccupied ones then highest slotIndex.
    const toRemove = [...existing]
      .sort((a, b) => {
        if (!a.associatedSpoolId && b.associatedSpoolId) return -1;
        if (a.associatedSpoolId && !b.associatedSpoolId) return 1;
        return (b.slotIndex ?? 0) - (a.slotIndex ?? 0);
      })
      .slice(0, Math.abs(diff));
    for (const h of toRemove) {
      await prisma.spoolHolder.delete({ where: { spoolHolderId: h.spoolHolderId } });
    }
  }

  const printer = await getById(printerId);
  getIO()?.emit('printer:updated', printer);
  return printer;
}

// Link an ESP32 channel to a specific spool holder on this printer
export async function configureHolder(spoolHolderId, { esp32DeviceId, channel, hasLoadCell, hasNfc, nfcReaderChannel, type }) {
  const holder = await prisma.spoolHolder.update({
    where: { spoolHolderId },
    data: {
      ...(esp32DeviceId !== undefined && { esp32DeviceId: esp32DeviceId || null }),
      ...(channel !== undefined && { channel: channel ?? null }),
      ...(hasLoadCell !== undefined && { hasLoadCell }),
      ...(hasNfc !== undefined && { hasNfc }),
      ...(nfcReaderChannel !== undefined && { nfcReaderChannel: nfcReaderChannel ?? null }),
      ...(type !== undefined && { type }),
    },
    include: {
      esp32Device: { select: { deviceId: true, name: true } },
      associatedSpool: { include: { filamentType: true } },
    },
  });
  getIO()?.emit('holder:updated', holder);
  return holder;
}

// Assign a spool to a printer slot (also sets spool.currentPrinterId)
export async function assignSpoolToHolder(spoolHolderId, spoolId, force = false) {
  const holder = await prisma.spoolHolder.findUniqueOrThrow({
    where: { spoolHolderId },
    select: { attachedPrinterId: true, assignmentType: true, associatedSpoolId: true },
  });

  // Block assignment while printer is printing (unless force=true)
  if (!force && holder.attachedPrinterId) {
    const printerStatus = await prisma.printer.findUnique({
      where: { printerId: holder.attachedPrinterId },
      select: { status: true, name: true },
    });
    if (printerStatus?.status === 'PRINTING') {
      const err = new Error(`Cannot change filament while ${printerStatus.name} is printing`);
      err.statusCode = 409;
      throw err;
    }
  }

  // If a different spool is already in this slot, clear its printStartWeight snapshot
  if (holder.associatedSpoolId && holder.associatedSpoolId !== spoolId) {
    await prisma.spool.update({
      where: { spoolId: holder.associatedSpoolId },
      data: { printStartWeight_g: null },
    });
  }

  // Clear this slot from wherever the new spool currently lives
  const prev = await prisma.spoolHolder.findFirst({
    where: { associatedSpoolId: spoolId },
    select: { spoolHolderId: true, attachedPrinterId: true },
  });
  if (prev) {
    await prisma.spoolHolder.update({
      where: { spoolHolderId: prev.spoolHolderId },
      data: { associatedSpoolId: null },
    });
  }

  await prisma.spoolHolder.update({
    where: { spoolHolderId },
    data: { associatedSpoolId: spoolId },
  });

  const updated = await getById(holder.attachedPrinterId);
  getIO()?.emit('printer:updated', updated);

  // If the spool moved from a different printer, notify that printer's clients too
  // so the frontend store removes it and doesn't show the spool on two printers.
  if (prev?.attachedPrinterId && prev.attachedPrinterId !== holder.attachedPrinterId) {
    const prevPrinter = await getById(prev.attachedPrinterId);
    if (prevPrinter) getIO()?.emit('printer:updated', prevPrinter);
  }

  // Push filament type to firmware if the integration supports it (non-fatal).
  if (updated.features?.includes('filament_push')) {
    const spool = updated.spoolHolders.find(h => h.spoolHolderId === spoolHolderId);
    const toolIndex = spool?.slotIndex ?? -1;
    if (toolIndex >= 0) {
      // If SpoolSync had no spool assigned to this slot, check the filament
      // sensor before triggering an unload. Skip the unload only when the
      // sensor positively confirms no filament is present; otherwise fall back
      // to the safe default of sending M702 (which exits cleanly if empty).
      if (!holder.associatedSpoolId) {
        const sensorMap = await fetchFilamentSensorState(updated.connectionDetails);
        const sensorHasFilament = sensorMap?.[toolIndex];
        if (sensorHasFilament !== false) {
          await triggerFilamentUnload(updated.connectionDetails, toolIndex, null);
        }
      }
      if (spool?.associatedSpool?.filamentType) {
        await pushFilamentToFirmware(
          updated.connectionDetails,
          toolIndex,
          spool.associatedSpool.filamentType,
          spool.associatedSpool.spoolId,
        );
      }
    }
  }

  return updated;
}

// Remove a spool from a holder slot
export async function removeSpoolFromHolder(spoolHolderId, force = false) {
  const holder = await prisma.spoolHolder.findUniqueOrThrow({
    where: { spoolHolderId },
    select: {
      associatedSpoolId: true,
      slotIndex: true,
      attachedPrinterId: true,
      associatedSpool: { select: { filamentType: true } },
    },
  });

  // Block removal while printer is printing (unless force=true)
  if (!force && holder.attachedPrinterId) {
    const printerStatus = await prisma.printer.findUnique({
      where: { printerId: holder.attachedPrinterId },
      select: { status: true, name: true },
    });
    if (printerStatus?.status === 'PRINTING') {
      const err = new Error(`Cannot change filament while ${printerStatus.name} is printing`);
      err.statusCode = 409;
      throw err;
    }
  }

  if (holder.associatedSpoolId) {
    await prisma.spool.update({
      where: { spoolId: holder.associatedSpoolId },
      data: { printStartWeight_g: null },
    });
  }

  await prisma.spoolHolder.update({
    where: { spoolHolderId },
    data: { associatedSpoolId: null },
  });

  const printer = await getById(holder.attachedPrinterId);
  getIO()?.emit('printer:updated', printer);

  // Trigger physical unload + clear filament metadata on firmware (non-fatal).
  if (printer.features?.includes('filament_push')) {
    const toolIndex = holder.slotIndex ?? -1;
    if (toolIndex >= 0) {
      // Unload the physical filament. Pass the removed spool's filament type so the
      // firmware can pre-heat to the correct nozzle temperature before retracting.
      // triggerFilamentUnload is safe even if the slot is physically empty — the
      // firmware's M702 checks its own filament sensor and exits cleanly if nothing
      // is detected.
      await triggerFilamentUnload(printer.connectionDetails, toolIndex, holder.associatedSpool?.filamentType ?? null);
      // Clear the filament-type metadata slot on the printer.
      await pushFilamentToFirmware(printer.connectionDetails, toolIndex, null);
    }
  }

  return printer;
}

/**
 * Batch-reload filaments into printer slots.
 * assignments: [{ spoolHolderId, spoolId | null }]
 *   spoolId null  → clear that slot
 *   spoolId value → assign that spool to the slot
 *
 * When firmware support is added, this will also send the physical
 * load/unload command to the printer after updating the database.
 * See FILAMENT_RELOAD_FIRMWARE_API.md for the planned API contract.
 */
export async function reloadFilaments(printerId, assignments) {
  for (const { spoolHolderId, spoolId } of assignments) {
    if (spoolId) {
      await assignSpoolToHolder(spoolHolderId, spoolId);
    } else {
      await removeSpoolFromHolder(spoolHolderId);
    }
  }

  // TODO: send hardware reload command to printer via integration
  // (see FILAMENT_RELOAD_FIRMWARE_API.md)
  logger.info(`reloadFilaments: staged ${assignments.length} slot(s) for printer ${printerId} — hardware command not yet implemented`);

  const printer = await getById(printerId);
  getIO()?.emit('printer:updated', printer);
  return printer;
}

// Stage a spool (or an empty/unload) as pending onto a holder (buddy printers only).
// spoolId=null means "stage for removal" — the slot will be unloaded during begin-reload.
// Does NOT commit to associatedSpoolId; that happens during begin-reload.
export async function stageSpoolToHolder(spoolHolderId, spoolId) {
  const holder = await prisma.spoolHolder.findUniqueOrThrow({
    where: { spoolHolderId },
    select: { attachedPrinterId: true },
  });

  const printerForCheck = await getById(holder.attachedPrinterId);
  if (!printerForCheck.features?.includes('filament_reload')) {
    const err = new Error('This printer does not support the filament_reload feature');
    err.statusCode = 400;
    throw err;
  }

  if (spoolId) {
    await prisma.spool.findUniqueOrThrow({ where: { spoolId } });
  }

  await prisma.spoolHolder.update({
    where: { spoolHolderId },
    data: {
      stagedSpoolId: spoolId ?? null,
      stagedEmpty: spoolId == null,
    },
  });

  const printer = await getById(holder.attachedPrinterId);
  getIO()?.emit('printer:updated', printer);
  return printer;
}

// Clear a staged spool (or staged-empty) without committing it.
export async function clearStagedSpool(spoolHolderId) {
  const holder = await prisma.spoolHolder.findUniqueOrThrow({
    where: { spoolHolderId },
    select: { attachedPrinterId: true },
  });

  await prisma.spoolHolder.update({
    where: { spoolHolderId },
    data: { stagedSpoolId: null, stagedEmpty: false },
  });

  const printer = await getById(holder.attachedPrinterId);
  getIO()?.emit('printer:updated', printer);
  return printer;
}

// Begin a sequential filament reload for all staged slots.
// Supports both buddy printers (filament_reload feature) and connect_server printers.
// Returns the printer immediately (reload runs in the background).
export async function beginReload(printerId) {
  const printer = await getById(printerId);
  const isConnect = printer.connectMode === 'connect_server';
  if (!printer.features?.includes('filament_reload') && !isConnect) {
    const err = new Error('This printer does not support the filament reload feature');
    err.statusCode = 400;
    throw err;
  }

  // toolIndex comes directly from the stable slotIndex field on each holder.
  const stagedHolders = printer.spoolHolders
    .filter(h => h.assignmentType === 'PRINTER')
    .map(h => ({ holder: h, toolIndex: h.slotIndex ?? 0 }))
    .filter(({ holder }) => holder.stagedSpoolId || holder.stagedEmpty);

  if (stagedHolders.length === 0) return printer;

  const reloadJobState = {
    status: 'reloading',
    total: stagedHolders.length,
    done: 0,
    currentTool: null,
    currentMaterial: null,
    currentColor: null,
    currentSpoolName: null,
  };

  const initial = await prisma.printer.update({
    where: { printerId },
    data: { reloadJobState },
    include: printerInclude,
  });
  getIO()?.emit('printer:updated', initial);

  // Non-blocking: run queue in background (errors handled inside _runReloadQueue)
  _runReloadQueue(printerId, stagedHolders).catch(() => {});

  return initial;
}

async function _runReloadQueue(printerId, queue) {
  try {
    const printerForSensor = await getById(printerId);
    const isConnect = printerForSensor.connectMode === 'connect_server';

    // Fetch filament sensor state for buddy printers so each slot can make an
    // accurate replace/load decision. Not available for connect_server — fall back
    // to the DB association state.
    const sensorMap = isConnect
      ? null
      : await fetchFilamentSensorState(printerForSensor?.connectionDetails);

    for (const { holder, toolIndex } of queue) {
      const ft = holder.stagedSpool?.filamentType;
      const doneIndex = queue.findIndex(q => q.holder.spoolHolderId === holder.spoolHolderId);

      // Capture replace flag BEFORE commit so it's available for progressState and firmware call.
      // Prefer the live sensor reading over the DB state: if the sensor says the slot is
      // empty, there is nothing to unload even though associatedSpoolId is set in the DB.
      // Fall back to the DB state when the sensor is unavailable (null / unknown).
      const sensorHasFilament = sensorMap?.[toolIndex];
      const replace = (sensorHasFilament !== null && sensorHasFilament !== undefined)
        ? sensorHasFilament
        : !!holder.associatedSpoolId;
      const isUnload = holder.stagedEmpty;

      // Update progress state with full filament details for the banner UI.
      const progressState = {
        status: 'reloading',
        total: queue.length,
        done: doneIndex,
        currentTool: toolIndex,
        isReplace: replace,
        isUnload,
        currentBrand: isUnload ? null : (ft?.brand ?? null),
        currentMaterial: isUnload ? null : (ft?.material ?? null),
        currentSpoolName: isUnload ? null : (ft?.name ?? null),
        currentColor: isUnload ? null : (ft?.colorHex ?? null),
        currentNozzleTempMin: isUnload ? null : (ft?.nozzleTempMin ?? null),
        currentNozzleTempMax: isUnload ? null : (ft?.nozzleTempMax ?? null),
      };
      const progPrinter = await prisma.printer.update({
        where: { printerId },
        data: { reloadJobState: progressState },
        include: printerInclude,
      });
      getIO()?.emit('printer:updated', progPrinter);

      if (isUnload) {
        // Staged-empty: physically unload filament and clear the slot assignment.
        await removeSpoolFromHolder(holder.spoolHolderId, true);
        await prisma.spoolHolder.update({
          where: { spoolHolderId: holder.spoolHolderId },
          data: { stagedEmpty: false },
        });
        if (isConnect) {
          await queueFilamentUnload(printerId, toolIndex);
        }
      } else {
        // Commit: promote stagedSpoolId → associatedSpoolId.
        await assignSpoolToHolder(holder.spoolHolderId, holder.stagedSpoolId, true);

        // Clear the staged pointer now that we've committed.
        await prisma.spoolHolder.update({
          where: { spoolHolderId: holder.spoolHolderId },
          data: { stagedSpoolId: null },
        });

        if (isConnect) {
          // Queue the appropriate G-code via the Connect command queue.
          // replace=true → M600 (filament change, works with or without filament)
          // replace=false → M701 (load into empty slot)
          if (replace) {
            await queueFilamentChange(printerId, toolIndex);
          } else {
            await queueFilamentLoad(printerId, toolIndex);
          }
        } else {
          // Buddy firmware: trigger physical filament change via direct HTTP.
          //   XL (replace=true)  → M1600: full unload + load with nozzle heating
          //   XL (replace=false) → M701:  load into empty slot with preheat
          //   MMU (any)          → M704:  preload to FINDA
          const cd = progPrinter.connectionDetails;
          await triggerFilamentChange(cd, toolIndex, replace);
        }
      }

      // Emit incremental progress
      const afterCommit = await prisma.printer.update({
        where: { printerId },
        data: { reloadJobState: { ...progressState, done: doneIndex + 1 } },
        include: printerInclude,
      });
      getIO()?.emit('printer:updated', afterCommit);
    }

    // All done: clear reload state
    const finished = await prisma.printer.update({
      where: { printerId },
      data: { reloadJobState: null },
      include: printerInclude,
    });
    getIO()?.emit('printer:updated', finished);
  } catch (err) {
    logger.error(`[printerService] _runReloadQueue error for ${printerId}: ${err.message}`);
    // Clear stuck reloadJobState so the UI doesn't stay in "reloading" indefinitely.
    try {
      const errored = await prisma.printer.update({
        where: { printerId },
        data: { reloadJobState: null },
        include: printerInclude,
      });
      getIO()?.emit('printer:updated', errored);
    } catch (clearErr) {
      logger.error(`[printerService] failed to clear reloadJobState for ${printerId}: ${clearErr.message}`);
    }
    throw err;
  }
}

export async function associateSpoolHolder(printerId, spoolHolderId) {
  await prisma.spoolHolder.update({
    where: { spoolHolderId },
    data: { attachedPrinterId: printerId },
  });
  const printer = await getById(printerId);
  getIO()?.emit('printer:updated', printer);
  return printer;
}

export async function dissociateSpoolHolder(printerId, spoolHolderId) {
  await prisma.spoolHolder.update({
    where: { spoolHolderId, attachedPrinterId: printerId },
    data: { attachedPrinterId: null },
  });
  const printer = await getById(printerId);
  getIO()?.emit('printer:updated', printer);
  return printer;
}

export async function getPrintJobs(printerId) {
  return prisma.printJob.findMany({
    where: { printerId },
    include: { spool: { include: { filamentType: true } } },
    orderBy: { completedAt: 'desc' },
    take: 50,
  });
}

/**
 * Push the active spool catalog to a buddy printer's firmware.
 * Fetches all ACTIVE spools and formats them compactly for the printer UI's
 * Manufacturer → Material → Color browser.  Non-fatal — failure is logged.
 */
export async function pushCatalog(printerId) {
  const printer = await getById(printerId);
  if (!isBuddyPrinter(printer)) return;

  const spools = await prisma.spool.findMany({
    where: { status: 'ACTIVE' },
    include: { filamentType: true },
    orderBy: [
      { filamentType: { brand: 'asc' } },
      { filamentType: { material: 'asc' } },
      { filamentType: { colorHex: 'asc' } },
    ],
  });

  await pushCatalogToFirmware(printer.connectionDetails, spools);
}

/**
 * Sync per-slot spool IDs from the printer firmware back to the SpoolSync DB.
 * Called periodically so that spool selections made on the printer UI (catalog
 * browser) are reflected in SpoolSync without any manual action.
 *
 * Logic:
 *   - If firmware slot has a spool_id not matching the DB → update DB assignment.
 *   - If firmware slot has no spool_id → leave DB as-is (manual load, untracked).
 */
export async function syncSlotSpoolIds(printerId) {
  const printer = await getById(printerId);
  if (!isBuddyPrinter(printer)) return;

  const toolStates = await fetchFilamentState(printer.connectionDetails);
  if (!toolStates) return;

  for (const { tool, spool_id: firmwareSpoolId } of toolStates) {
    if (!firmwareSpoolId) continue; // untracked slot — leave DB alone

    const holder = printer.spoolHolders.find(h => h.slotIndex === tool);
    if (!holder) continue;

    if (holder.associatedSpoolId === firmwareSpoolId) continue; // already in sync

    // Verify the referenced spool exists in our DB before assigning.
    const spool = await prisma.spool.findUnique({
      where: { spoolId: firmwareSpoolId },
      select: { spoolId: true },
    });
    if (!spool) {
      logger.warn(`[printerService] syncSlotSpoolIds: firmware slot ${tool} references unknown spool ${firmwareSpoolId} — ignoring`);
      continue;
    }

    // Remove the spool from any other holder it was in first.
    await prisma.spoolHolder.updateMany({
      where: { associatedSpoolId: firmwareSpoolId, NOT: { spoolHolderId: holder.spoolHolderId } },
      data: { associatedSpoolId: null },
    });

    await prisma.spoolHolder.update({
      where: { spoolHolderId: holder.spoolHolderId },
      data: { associatedSpoolId: firmwareSpoolId },
    });

    logger.info(`[printerService] syncSlotSpoolIds: printer=${printerId} slot=${tool} → spool ${firmwareSpoolId} (selected on printer)`);
    getIO()?.emit('printer:updated', await getById(printerId));
  }
}
