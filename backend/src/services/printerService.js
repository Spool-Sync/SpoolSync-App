import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';
import { notifyConnectSync } from '../websocket/connectSyncHub.js';
import * as integrationService from './integrationService.js';
import { updateWeight } from './spoolService.js';
import * as recordingService from './recordingService.js';
import logger from '../middleware/logger.js';
import {
  queueFilamentLoad,
  queueFilamentUnload,
  queueFilamentChange,
  queueFilamentPush,
} from './connectServerService.js';
import { mergeConnectionDetails, cleanConnectionDetails, mergeCameraUrl } from '../utils/connectionSecrets.js';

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
  if (data?.connectionDetails !== undefined) {
    data = { ...data, connectionDetails: cleanConnectionDetails(data.connectionDetails) };
  }
  const printer = await prisma.printer.create({
    data,
    include: printerInclude,
  });
  getIO()?.emit('printer:created', printer);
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

// Secrets in connectionDetails (and a cameraUrl password) are write-only: the
// client never sees them, so a missing/blank secret — or the masked cameraUrl
// echoed back — keeps the stored value (utils/connectionSecrets.js).
export async function update(printerId, data, db = prisma) {
  if (data?.connectionDetails !== undefined || data?.cameraUrl !== undefined) {
    const stored = await db.printer.findUniqueOrThrow({
      where: { printerId },
      select: { connectionDetails: true, cameraUrl: true },
    });
    data = { ...data };
    if (data.connectionDetails !== undefined) {
      data.connectionDetails = mergeConnectionDetails(stored.connectionDetails, data.connectionDetails);
    }
    if (data.cameraUrl !== undefined) data.cameraUrl = mergeCameraUrl(stored.cameraUrl, data.cameraUrl);
  }
  const printer = await db.printer.update({ where: { printerId }, data, include: printerInclude });
  getIO()?.emit('printer:updated', printer);
  return printer;
}

export async function remove(printerId) {
  await prisma.printer.delete({ where: { printerId } });
  getIO()?.emit('printer:deleted', { printerId });
}

export async function syncStatus(printerId) {
  let printer = await getById(printerId);

  // Push-mode printers report their own status: connect_server via /p/telemetry,
  // prusa_connect through Prusa Connect's module (services/connectSync.js).
  // Nothing to poll — return the current record so the polling loop can run staleness checks.
  if (printer.connectMode === 'connect_server' || printer.connectMode === 'prusa_connect') {
    return printer;
  }

  const prevStatus = printer.status;

  const integration = await integrationService.getIntegration(printer.type);
  if (!integration) return printer;

  try {
    const newStatus = await integration.getStatus(printer.connectionDetails);
    const jobDetails = await integration.getPrintProgress(printer.connectionDetails);

    let printingStartedAt = printer.printingStartedAt;

    if (newStatus === 'PRINTING' && prevStatus !== 'PRINTING') {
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

    // ── Camera recording (timelapse / print video) ───────────────────────────
    // Start when the printer is printing and nothing is recording yet (also
    // resumes after a server restart); finalize once it stops printing. PAUSED
    // is treated as still-printing so a pause doesn't split the recording.
    if (newStatus === 'PRINTING' && !recordingService.isRecording(printerId)) {
      recordingService.startRecording(printer)
        .catch((e) => logger.error(`[recording] start failed for ${printerId}: ${e.message}`));
    } else if (
      newStatus !== 'PRINTING' &&
      newStatus !== 'PAUSED' &&
      recordingService.isRecording(printerId)
    ) {
      recordingService.stopRecording(printerId)
        .catch((e) => logger.error(`[recording] stop failed for ${printerId}: ${e.message}`));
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

    const updated = await prisma.printer.update({
      where: { printerId },
      data: {
        status: newStatus,
        currentJobDetails: jobDetails,
        printingStartedAt,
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
// In-process per-printer lock so concurrent telemetry/INFO events (e.g. during a
// flapping registration) can't run the read-modify-write below at the same time
// and each create a full set of holders → duplicate slots.
const holderCountLocks = new Map();

// Creates holders up to `count`; removes extras (preferring empty ones). Also
// self-heals any pre-existing duplicate slotIndexes (one holder per slotIndex,
// preferring the occupied one) before adjusting the count.
export async function setSpoolHolderCount(printerId, count) {
  // Serialize per printer: chain onto any in-flight call for the same printer.
  const prev = holderCountLocks.get(printerId) ?? Promise.resolve();
  const mine = prev
    .catch(() => {}) // a failed predecessor must not break the chain
    .then(() => _setSpoolHolderCountLocked(printerId, count));
  holderCountLocks.set(printerId, mine);
  try {
    return await mine;
  } finally {
    // Clean up only if no later call chained after us.
    if (holderCountLocks.get(printerId) === mine) {
      holderCountLocks.delete(printerId);
    }
  }
}

async function _setSpoolHolderCountLocked(printerId, count) {
  let existing = await prisma.spoolHolder.findMany({
    where: { attachedPrinterId: printerId, assignmentType: 'PRINTER' },
    orderBy: { slotIndex: 'asc' },
  });

  // Self-heal: collapse duplicate slotIndexes (keep the occupied one if any).
  const bySlot = new Map();
  const dupes = [];
  for (const h of existing) {
    const keep = bySlot.get(h.slotIndex);
    if (!keep) {
      bySlot.set(h.slotIndex, h);
    } else if (!keep.associatedSpoolId && h.associatedSpoolId) {
      // The newcomer is occupied; prefer it and drop the previous (empty) one.
      dupes.push(keep);
      bySlot.set(h.slotIndex, h);
    } else {
      dupes.push(h);
    }
  }
  for (const h of dupes) {
    await prisma.spoolHolder.delete({ where: { spoolHolderId: h.spoolHolderId } });
  }
  if (dupes.length > 0) {
    existing = [...bySlot.values()].sort((a, b) => (a.slotIndex ?? 0) - (b.slotIndex ?? 0));
  }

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

  // A Connect module has to put the spool on its tool too.
  notifyConnectSync();

  const updated = await getById(holder.attachedPrinterId);
  getIO()?.emit('printer:updated', updated);

  // If the spool moved from a different printer, notify that printer's clients too
  // so the frontend store removes it and doesn't show the spool on two printers.
  if (prev?.attachedPrinterId && prev.attachedPrinterId !== holder.attachedPrinterId) {
    const prevPrinter = await getById(prev.attachedPrinterId);
    if (prevPrinter) getIO()?.emit('printer:updated', prevPrinter);
  }

  // Push filament type to the printer (SET_SLOT_FILAMENT, non-fatal). SpoolSync
  // firmware (connect_server) always handles it; no feature flag needed.
  if (updated.connectMode === 'connect_server') {
    const spool = updated.spoolHolders.find(h => h.spoolHolderId === spoolHolderId);
    const toolIndex = spool?.slotIndex ?? -1;
    if (toolIndex >= 0 && spool?.associatedSpool?.filamentType) {
      await queueFilamentPush(
        updated.printerId,
        toolIndex,
        spool.associatedSpool.filamentType,
        spool.associatedSpool.spoolId,
      );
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

  // A Connect module has to take the spool off its tool too.
  notifyConnectSync();

  const printer = await getById(holder.attachedPrinterId);
  getIO()?.emit('printer:updated', printer);

  // Clear the slot's filament on the printer (Unload: tell it the filament was
  // removed, no eject motion). SET_SLOT_FILAMENT present=false, non-fatal.
  if (printer.connectMode === 'connect_server') {
    const toolIndex = holder.slotIndex ?? -1;
    if (toolIndex >= 0) {
      await queueFilamentPush(printer.printerId, toolIndex, null);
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
 * For printers with the filament_reload feature (connect_server), stages each
 * assignment and delegates to beginReload() which queues the G-code and reports
 * progress. For other integrations, commits the DB assignments only.
 */
export async function reloadFilaments(printerId, assignments) {
  const printer = await getById(printerId);

  if (printer.features?.includes('filament_reload')) {
    // Stage each assignment then let beginReload handle G-code queuing and progress.
    for (const { spoolHolderId, spoolId } of assignments) {
      await prisma.spoolHolder.update({
        where: { spoolHolderId },
        data: {
          stagedSpoolId: spoolId ?? null,
          stagedEmpty: spoolId == null,
        },
      });
    }
    return beginReload(printerId);
  }

  // Fallback for integrations without hardware reload support: commit DB only.
  for (const { spoolHolderId, spoolId } of assignments) {
    if (spoolId) {
      await assignSpoolToHolder(spoolHolderId, spoolId);
    } else {
      await removeSpoolFromHolder(spoolHolderId);
    }
  }
  const updated = await getById(printerId);
  getIO()?.emit('printer:updated', updated);
  return updated;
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
// Returns the printer immediately (reload runs in the background).
export async function beginReload(printerId) {
  const printer = await getById(printerId);
  if (!printer.features?.includes('filament_reload')) {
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
    for (const { holder, toolIndex } of queue) {
      const ft = holder.stagedSpool?.filamentType;
      const doneIndex = queue.findIndex(q => q.holder.spoolHolderId === holder.spoolHolderId);

      // Use the DB association state to decide replace vs load:
      // replace=true → M600 (slot had filament, do a full change)
      // replace=false → M701 (slot was empty, just load)
      const replace = !!holder.associatedSpoolId;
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
        await queueFilamentUnload(printerId, toolIndex);
      } else {
        // Commit: promote stagedSpoolId → associatedSpoolId.
        await assignSpoolToHolder(holder.spoolHolderId, holder.stagedSpoolId, true);

        // Clear the staged pointer now that we've committed.
        await prisma.spoolHolder.update({
          where: { spoolHolderId: holder.spoolHolderId },
          data: { stagedSpoolId: null },
        });

        // Queue the appropriate G-code via the Connect command queue.
        // replace=true → M600 (filament change, works with or without filament)
        // replace=false → M701 (load into empty slot)
        // Pass filament type so the firmware can pre-select material, preheat, and display what to load.
        if (replace) {
          await queueFilamentChange(printerId, toolIndex, ft ?? null);
        } else {
          await queueFilamentLoad(printerId, toolIndex, ft ?? null);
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
 * pushCatalog — no-op for connect_server (catalog browser not yet implemented in firmware).
 */
export async function pushCatalog(_printerId) {
  // Catalog LCD browser is not yet implemented in the connect_server firmware.
}
