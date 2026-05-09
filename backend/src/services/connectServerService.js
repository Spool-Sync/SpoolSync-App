import { createHash, randomBytes } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';
import { setSpoolHolderCount } from './printerService.js';
import { cacheGet, cacheSet } from '../utils/cache.js';
import { parseToolsFromDisplayName } from './printerFileService.js';
import { saveLog } from './logService.js';

const prisma = new PrismaClient();

// In-memory store for pending registration codes: code → { fingerprint, expiresAt }
const pendingRegistrations = new Map();
const REGISTRATION_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Throttle holder-count sync to once per 10 minutes per printer
const holderSyncCache = new Map(); // printerId → timestamp
const HOLDER_SYNC_INTERVAL_MS = 10 * 60 * 1000;

// Per-printer queues for async file enrichment (drained one item per telemetry cycle)
const sizeQueue = new Map();      // printerId → [filename, ...]
const thumbnailQueue = new Map(); // printerId → [filename, ...]

function getNextEnrichmentCommand(printerId) {
  // Thumbnails first — visually important and users see them immediately
  const tq = thumbnailQueue.get(printerId);
  if (tq?.length) {
    const filename = tq.shift();
    if (tq.length === 0) thumbnailQueue.delete(printerId);
    return { command: 'FETCH_THUMBNAIL', kwargs: { path: filename } };
  }
  const sq = sizeQueue.get(printerId);
  if (sq?.length) {
    const filename = sq.shift();
    if (sq.length === 0) sizeQueue.delete(printerId);
    return { command: 'STAT_FILE', kwargs: { path: filename } };
  }
  return null;
}

// Normalize raw FILE_INFO children from firmware into the shape the frontend expects,
// matching the format produced by printerFileService.walkFiles for regular printers.
function normalizeFirmwareFiles(children) {
  return children
    .filter((f) => f.type === 'GCODE' || f.type === 'PRINT_FILE' || f.type === 'MACRO')
    .map((f) => {
      const displayName = f.display_name || f.name;
      return {
        name: f.name,
        path: `usb/${f.name}`,
        displayName,
        size: null,
        timestamp: f.m_timestamp ? new Date(f.m_timestamp * 1000).toISOString() : null,
        hasThumbnail: false,
        tools: parseToolsFromDisplayName(displayName),
      };
    });
}

// Map Connect protocol state strings to SpoolSync PrinterStatus enum
const STATE_MAP = {
  IDLE: 'OPERATIONAL',
  READY: 'OPERATIONAL',
  PRINTING: 'PRINTING',
  PAUSED: 'PAUSED',
  FINISHED: 'OPERATIONAL',
  STOPPED: 'OPERATIONAL',
  BUSY: 'OPERATIONAL',
  ATTENTION: 'ERROR',
  ERROR: 'ERROR',
};

export function mapConnectState(stateStr) {
  return STATE_MAP[stateStr?.toUpperCase()] ?? 'UNKNOWN';
}

// Generate a random 25-char alphanumeric registration code
export function generateRegistrationCode() {
  return randomBytes(16).toString('base64url').slice(0, 25);
}

// Hash a raw token for safe storage (same pattern as printerTokenHash)
export function hashToken(rawToken) {
  return createHash('sha256').update(rawToken).digest('hex');
}

// Store a registration code associated with a device fingerprint
export function storeRegistrationCode(code, fingerprint) {
  // Clean up expired codes
  const now = Date.now();
  for (const [k, v] of pendingRegistrations) {
    if (v.expiresAt < now) pendingRegistrations.delete(k);
  }
  pendingRegistrations.set(code, { fingerprint, expiresAt: now + REGISTRATION_CODE_TTL_MS });
}

// Resolve a code to its fingerprint (and consume it)
export function resolveRegistrationCode(code) {
  const entry = pendingRegistrations.get(code);
  if (!entry || entry.expiresAt < Date.now()) return null;
  pendingRegistrations.delete(code);
  return entry.fingerprint;
}

// Find a printer by fingerprint hash
export async function findPrinterByFingerprint(fingerprint) {
  if (!fingerprint) return null;
  return prisma.printer.findUnique({ where: { connectFingerprint: fingerprint } });
}

// Authenticate a Connect telemetry request.
// Returns { printer } on success, null on failure.
export async function authenticateConnectRequest(fingerprint, rawToken) {
  if (!fingerprint || !rawToken) return null;
  const printer = await findPrinterByFingerprint(fingerprint);
  if (!printer || !printer.printerTokenHash) return null;
  const tokenHash = hashToken(rawToken);
  if (tokenHash !== printer.printerTokenHash) return null;
  return { printer };
}

// Process incoming telemetry and update printer in DB.
// Returns the pending command (or null).
export async function processTelemetry(printer, body) {
  const connectState = body.state ?? 'IDLE';
  const newStatus = mapConnectState(connectState);
  const jobName = body.job_name || null; // empty string → null
  const jobId = body.job_id ?? null;

  const prevState = printer.currentJobDetails?.connectState;
  const prevJobId = printer.currentJobDetails?.jobId;
  const isPrinting = connectState === 'PRINTING';
  const wasPrinting = prevState === 'PRINTING';
  // A new print started if we just entered PRINTING, or if the job_id changed while printing
  const isNewPrint = isPrinting && (!wasPrinting || (jobId && prevJobId && jobId !== prevJobId));

  const currentJobDetails = {
    ...(printer.currentJobDetails ?? {}),
    connectState,
    jobId,
    fileName: jobName ?? printer.currentJobDetails?.fileName ?? null,
    progress: body.progress ?? null,
    timeRemaining: body.time_remaining ?? null,
    tempNozzle: body.temp_nozzle ?? null,
    tempBed: body.temp_bed ?? null,
    targetNozzle: body.target_nozzle ?? null,
    targetBed: body.target_bed ?? null,
    material: body.material ?? null,
    activeSlot: body.active_slot ?? 0,
    slotCount: body.slot_count ?? 1,
    // Per-tool temperatures [{slot, temp, material}, ...] — only sent by connect_server firmware
    toolTemps: Array.isArray(body.tools) ? body.tools : (printer.currentJobDetails?.toolTemps ?? null),
    // Whether a filament load/unload FSM is currently active on the printer
    filamentOpActive: body.filament_op_active ?? false,
    filamentOpPhase: body.filament_op_phase ?? null,
    filamentDialogId: body.filament_dialog_id ?? null,
    filamentOpButtons: Array.isArray(body.filament_op_buttons) ? body.filament_op_buttons : null,
    // preserve cached file list across telemetry cycles
    files: printer.currentJobDetails?.files ?? null,
    lastTelemetryAt: new Date().toISOString(),
  };

  // Auto-configure spool holders from slot_count (throttled)
  const slotCount = body.slot_count ?? null;
  if (slotCount != null) {
    const lastSync = holderSyncCache.get(printer.printerId) ?? 0;
    if (Date.now() - lastSync >= HOLDER_SYNC_INTERVAL_MS) {
      holderSyncCache.set(printer.printerId, Date.now());
      const currentHolderCount = await prisma.spoolHolder.count({
        where: { attachedPrinterId: printer.printerId, assignmentType: 'PRINTER' },
      });
      if (slotCount !== currentHolderCount) {
        await setSpoolHolderCount(printer.printerId, slotCount);
      }
    }
  }

  // Consume pending command atomically
  const pendingCommand = printer.pendingCommand ?? null;

  await prisma.printer.update({
    where: { printerId: printer.printerId },
    data: {
      status: newStatus,
      currentJobDetails,
      pendingCommand: null,
    },
  });

  // ── PrintJob lifecycle tracking via telemetry state transitions ──────────
  if (isNewPrint) {
    // If job_id changed mid-print, close the previous job first
    if (wasPrinting) {
      const prev = await prisma.printJob.findFirst({
        where: { printerId: printer.printerId, endedAt: null },
      });
      if (prev) {
        await prisma.printJob.update({
          where: { printJobId: prev.printJobId },
          data: { endedAt: new Date() },
        });
      }
    }
    // Open a new job (guard against duplicates from event-based creation)
    const existing = await prisma.printJob.findFirst({
      where: { printerId: printer.printerId, endedAt: null },
    });
    if (!existing) {
      await prisma.printJob.create({
        data: { printerId: printer.printerId, fileName: jobName, startedAt: new Date() },
      });
    } else if (jobName && !existing.fileName) {
      await prisma.printJob.update({
        where: { printJobId: existing.printJobId },
        data: { fileName: jobName },
      });
    }
  } else if (isPrinting && jobName) {
    // Ongoing print — backfill filename if the job record doesn't have one yet
    const open = await prisma.printJob.findFirst({
      where: { printerId: printer.printerId, endedAt: null },
    });
    if (open && !open.fileName) {
      await prisma.printJob.update({
        where: { printJobId: open.printJobId },
        data: { fileName: jobName },
      });
    }
  } else if (!isPrinting && wasPrinting) {
    // Print ended — close the open job (events may have already done this)
    const open = await prisma.printJob.findFirst({
      where: { printerId: printer.printerId, endedAt: null },
    });
    if (open) {
      await prisma.printJob.update({
        where: { printJobId: open.printJobId },
        data: { endedAt: new Date() },
      });
    }
  }

  getIO()?.emit('printer:status_update', {
    printerId: printer.printerId,
    status: newStatus,
    currentJobDetails,
  });

  // Reverse channel: sync spool selections made on the printer LCD back to the DB.
  // Firmware sends the full slot_spools array every 30 min and on any change.
  if (Array.isArray(body.slot_spools) && body.slot_spools.length > 0) {
    await _syncSlotSpools(printer.printerId, body.slot_spools);
  }

  // User-triggered commands (pause/resume/etc.) take priority;
  // otherwise drain one item from the async enrichment queues.
  return pendingCommand ?? getNextEnrichmentCommand(printer.printerId);
}

// Sync per-slot spool_id values reported by the firmware into the DB.
// Entries with no spool_id are ignored (slot untracked / physically unloaded).
async function _syncSlotSpools(printerId, slotSpools) {
  const holders = await prisma.spoolHolder.findMany({
    where: { attachedPrinterId: printerId, assignmentType: 'PRINTER' },
  });

  let changed = false;
  for (const { slot, spool_id: firmwareSpoolId } of slotSpools) {
    if (!firmwareSpoolId) continue;
    const holder = holders.find(h => h.slotIndex === slot);
    if (!holder || holder.associatedSpoolId === firmwareSpoolId) continue;

    const spool = await prisma.spool.findUnique({
      where: { spoolId: firmwareSpoolId },
      select: { spoolId: true },
    });
    if (!spool) continue;

    // Move spool off any other holder first
    await prisma.spoolHolder.updateMany({
      where: { associatedSpoolId: firmwareSpoolId, NOT: { spoolHolderId: holder.spoolHolderId } },
      data: { associatedSpoolId: null },
    });
    await prisma.spoolHolder.update({
      where: { spoolHolderId: holder.spoolHolderId },
      data: { associatedSpoolId: firmwareSpoolId },
    });
    changed = true;
  }

  if (changed) {
    const { getById } = await import('./printerService.js');
    getIO()?.emit('printer:updated', await getById(printerId));
  }
}

// Process an incoming event (INFO, JOB_INFO, FILE_INFO, FINISHED, etc.)
export async function processEvent(printer, body) {
  const eventType = body.event?.toUpperCase();

  if (eventType === 'LOG') {
    const { level = 'info', message = '' } = body.data ?? {};
    const validLevel = ['info', 'warn', 'error'].includes(level) ? level : 'info';
    saveLog({
      level: validLevel,
      message: String(message).slice(0, 500),
      platform: 'printer',
      meta: { printerId: printer.printerId, printerName: printer.name },
    })
      .then((log) => getIO()?.emit('log:new', log))
      .catch(() => {});
    return;
  }

  if (eventType === 'FILE_INFO') {
    // Normalize raw firmware file entries into the frontend's expected shape
    const children = normalizeFirmwareFiles(body.data?.children ?? []);
    const existingDetails = printer.currentJobDetails ?? {};
    await Promise.all([
      prisma.printer.update({
        where: { printerId: printer.printerId },
        data: { currentJobDetails: { ...existingDetails, files: children } },
      }),
      cacheSet(`printer:files:${printer.printerId}`, children),
    ]);
    getIO()?.emit('printer:files_updated', {
      printerId: printer.printerId,
      files: children,
    });
    // Queue async enrichment — sizes first, then thumbnails, one per telemetry cycle
    const filenames = children.map((f) => f.name);
    sizeQueue.set(printer.printerId, [...filenames]);
    thumbnailQueue.set(printer.printerId, [...filenames]);
    return;
  }

  if (eventType === 'FILE_STAT') {
    const { name, size } = body.data ?? {};
    if (!name || size == null) return;
    const cached = await cacheGet(`printer:files:${printer.printerId}`);
    if (cached) {
      const updated = cached.map((f) => f.name === name ? { ...f, size } : f);
      await cacheSet(`printer:files:${printer.printerId}`, updated);
      getIO()?.emit('printer:files_updated', { printerId: printer.printerId, files: updated });
    }
    return;
  }

  if (eventType === 'FILE_THUMBNAIL') {
    const { name, data } = body.data ?? {};
    if (!name || !data) return;
    await cacheSet(`printer:thumbnail:${printer.printerId}:${name}`, data, 3600);
    const cached = await cacheGet(`printer:files:${printer.printerId}`);
    if (cached) {
      const updated = cached.map((f) => f.name === name ? { ...f, hasThumbnail: true } : f);
      await cacheSet(`printer:files:${printer.printerId}`, updated);
      getIO()?.emit('printer:files_updated', { printerId: printer.printerId, files: updated });
    }
    return;
  }

  if (eventType === 'INFO') {
    // tool_count is sent directly by SpoolSync firmware; fall back to tools[] array length
    // for compatibility with real Prusa Connect event format.
    const tools = body.data?.tools ?? [];
    const extruderCount = body.data?.tool_count ?? (tools.length || 1);
    const firmwareVersion = body.data?.firmware ?? null;
    const serialNumber = body.data?.serial_number ?? null;
    const printerModel = body.data?.printer_model ?? null;

    const existingDetails = printer.connectionDetails ?? {};
    const updatedDetails = {
      ...existingDetails,
      extruderCount,
      ...(firmwareVersion !== null ? { firmwareVersion } : {}),
      ...(serialNumber !== null ? { serialNumber } : {}),
      ...(printerModel !== null ? { printerModel } : {}),
    };

    await prisma.printer.update({
      where: { printerId: printer.printerId },
      data: { connectionDetails: updatedDetails },
    });

    // Auto-configure spool holders to match the reported tool/slot count
    const currentHolderCount = await prisma.spoolHolder.count({
      where: { attachedPrinterId: printer.printerId, assignmentType: 'PRINTER' },
    });
    if (extruderCount !== currentHolderCount) {
      await setSpoolHolderCount(printer.printerId, extruderCount);
    }

    getIO()?.emit('printer:info_updated', {
      printerId: printer.printerId,
      printerModel,
      toolCount: extruderCount,
    });
  } else if (eventType === 'JOB_INFO') {
    const jobData = body.data ?? {};
    const fileName = jobData.display_name ?? jobData.path ?? null;
    // Update currentJobDetails.fileName so the UI shows the correct name
    if (fileName) {
      const existingDetails = printer.currentJobDetails ?? {};
      await prisma.printer.update({
        where: { printerId: printer.printerId },
        data: { currentJobDetails: { ...existingDetails, fileName } },
      });
      getIO()?.emit('printer:status_update', {
        printerId: printer.printerId,
        status: printer.status,
        currentJobDetails: { ...existingDetails, fileName },
      });
    }
    // Create a print job record if none is open for this printer
    const existing = await prisma.printJob.findFirst({
      where: { printerId: printer.printerId, endedAt: null },
    });
    if (!existing) {
      await prisma.printJob.create({
        data: {
          printerId: printer.printerId,
          fileName,
          startedAt: new Date(),
        },
      });
    } else if (fileName && !existing.fileName) {
      await prisma.printJob.update({
        where: { printJobId: existing.printJobId },
        data: { fileName },
      });
    }
  } else if (eventType === 'FINISHED' || eventType === 'FAILED') {
    // Close the open print job for this printer
    const open = await prisma.printJob.findFirst({
      where: { printerId: printer.printerId, endedAt: null },
    });
    if (open) {
      await prisma.printJob.update({
        where: { printJobId: open.printJobId },
        data: { endedAt: new Date() },
      });
    }
    await prisma.printer.update({
      where: { printerId: printer.printerId },
      data: { status: eventType === 'FINISHED' ? 'OPERATIONAL' : 'ERROR' },
    });
  }
}

// Queue a JSON command to be returned on next telemetry poll
export async function queueCommand(printerId, command) {
  await prisma.printer.update({
    where: { printerId },
    data: { pendingCommand: command },
  });
}

// Queue a G-code string using the Connect JSON command format.
// Firmware dispatcher handles {"command":"Gcode","kwargs":{"gcode":"..."}}
export async function queueGcode(printerId, gcode) {
  await queueCommand(printerId, { command: 'Gcode', kwargs: { gcode } });
}

// Convert "#RRGGBB" hex color string to RGB integer for M701 O / M600 C params.
function hexColorToRgbInt(hex) {
  if (!hex) return null;
  const clean = hex.replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return parseInt(clean, 16);
}

// Push filament type metadata to a specific tool slot on a connect_server printer.
// The firmware stores this so the load dialog can display brand/type/color info.
// String values are capped to match firmware fixed-size buffers (XL OOM guard).
export async function queueFilamentPush(printerId, toolIndex, filamentType, spoolId = null) {
  const kwargs = { tool: toolIndex };
  if (filamentType) {
    kwargs.material = (filamentType.material ?? '').slice(0, 16);
    kwargs.color = (filamentType.colorHex ?? '').slice(0, 8);
    if (filamentType.brand) kwargs.brand = filamentType.brand.slice(0, 32);
    if (filamentType.color) kwargs.color_name = filamentType.color.slice(0, 32);
    const nozzleTemp = filamentType.nozzleTempMax ?? filamentType.nozzleTempMin;
    const bedTemp = filamentType.bedTempMax ?? filamentType.bedTempMin;
    if (nozzleTemp != null) kwargs.nozzle_temp = nozzleTemp;
    if (bedTemp != null) kwargs.bed_temp = bedTemp;
    if (filamentType.nozzleTempMin != null) kwargs.preheat_temp = filamentType.nozzleTempMin;
  }
  if (spoolId) kwargs.spool_id = spoolId.slice(0, 32);
  return queueCommand(printerId, { command: 'SET_FILAMENT', kwargs });
}

// Filament operations — GCode commands queued for connect-mode printers.
// When filamentType is provided, the gcode includes S"<material>" so the firmware
// can pre-select the type, auto-preheat, and display what to load in the dialog.
export async function queueFilamentLoad(printerId, slot = 0, filamentType = null) {
  // W1 = preheat with cancel option; S = pre-select material; O = color as RGB int
  let gcode = `M701 T${slot} W1`;
  if (filamentType?.material) {
    gcode += ` S"${filamentType.material}"`;
  }
  if (filamentType?.colorHex) {
    const rgb = hexColorToRgbInt(filamentType.colorHex);
    if (rgb != null) gcode += ` O${rgb}`;
  }
  return queueGcode(printerId, gcode);
}
export async function queueFilamentUnload(printerId, slot = 0) {
  return queueGcode(printerId, `M702 T${slot}`);
}
export async function queueFilamentChange(printerId, slot = 0, filamentType = null) {
  // S = pre-select material type; C = color as RGB int
  let gcode = `M600 T${slot}`;
  if (filamentType?.material) {
    gcode += ` S"${filamentType.material}"`;
  }
  if (filamentType?.colorHex) {
    const rgb = hexColorToRgbInt(filamentType.colorHex);
    if (rgb != null) gcode += ` C${rgb}`;
  }
  return queueGcode(printerId, gcode);
}

// Print control — Connect protocol command names
export async function queuePause(printerId) {
  return queueCommand(printerId, { command: 'PAUSE_PRINT', kwargs: {} });
}
export async function queueResume(printerId) {
  return queueCommand(printerId, { command: 'RESUME_PRINT', kwargs: {} });
}
export async function queueCancel(printerId) {
  return queueCommand(printerId, { command: 'STOP_PRINT', kwargs: {} });
}

// Request file listing — firmware responds with FILE_INFO event within one poll cycle
export async function queueSendFileInfo(printerId, path = '/usb') {
  return queueCommand(printerId, { command: 'SEND_FILE_INFO', kwargs: { path } });
}

// Reconcile spool holders for all connect_server printers that have a known
// extruderCount in connectionDetails but the wrong number of holders.
// Called on WebSocket client connect so the UI is always up-to-date.
export async function reconcileAllConnectServerHolders() {
  const printers = await prisma.printer.findMany({
    where: { connectMode: 'connect_server' },
    include: {
      spoolHolders: { where: { assignmentType: 'PRINTER' } },
    },
  });

  for (const printer of printers) {
    const extruderCount = printer.connectionDetails?.extruderCount;
    if (!extruderCount) continue;
    const currentCount = printer.spoolHolders.length;
    if (extruderCount !== currentCount) {
      await setSpoolHolderCount(printer.printerId, extruderCount);
    }
  }
}
