import { createHash, randomBytes } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';
import { setSpoolHolderCount } from './printerService.js';
import { cacheGet, cacheSet } from '../utils/cache.js';
import { parseToolsFromDisplayName } from './printerFileService.js';
import { saveLog } from './logService.js';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();

// In-memory store for pending registration codes: code → { fingerprint, expiresAt }
const pendingRegistrations = new Map();
const REGISTRATION_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Throttle holder-count sync to once per 10 minutes per printer
const holderSyncCache = new Map(); // printerId → timestamp
const HOLDER_SYNC_INTERVAL_MS = 10 * 60 * 1000;

// True if the printer's PRINTER holders don't match `desiredCount`, OR if there
// are duplicate slotIndexes (which a plain count check would miss — e.g. a race
// that created "Slot 1, Slot 1, Slot 2, Slot 2, Slot 2": count==5 but only 2
// distinct slots). setSpoolHolderCount() dedupes, so this just decides when to call it.
async function holdersNeedSync(printerId, desiredCount) {
  const holders = await prisma.spoolHolder.findMany({
    where: { attachedPrinterId: printerId, assignmentType: 'PRINTER' },
    select: { slotIndex: true },
  });
  if (holders.length !== desiredCount) return true;
  const distinct = new Set(holders.map((h) => h.slotIndex));
  return distinct.size !== holders.length;
}

// Per-printer queue of file paths awaiting enrichment, drained one per telemetry
// cycle. A single per-file SEND_FILE_INFO returns BOTH the file size and the
// embedded base64 PNG thumbnail ("preview"), so one command enriches each file.
// (The firmware does NOT implement FETCH_THUMBNAIL / STAT_FILE — those just got
// REJECTED; the directory listing carries no per-file size/preview.)
const enrichQueue = new Map(); // printerId → [ '/usb/<name>', ... ]

function enqueueEnrichment(printerId, paths) {
  if (!paths.length) return;
  const q = enrichQueue.get(printerId) ?? [];
  for (const p of paths) {
    if (!q.includes(p)) q.push(p);
  }
  enrichQueue.set(printerId, q);
}

function getNextEnrichmentCommand(printerId) {
  const q = enrichQueue.get(printerId);
  if (q?.length) {
    const path = q.shift();
    if (q.length === 0) enrichQueue.delete(printerId);
    return { command: 'SEND_FILE_INFO', kwargs: { path } };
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

// Parse the telemetry `slot` object ({"1":{present,color,material,...}, "2":{...},
// "active":N, "state":N, "command":"x"}) into a 0-indexed map the UI can join to
// holders by slotIndex. Non-numeric keys (active/state/command) are skipped.
function parseSlotFilament(slot) {
  if (!slot || typeof slot !== 'object') return null;
  const out = {};
  for (const [key, v] of Object.entries(slot)) {
    const n = parseInt(key, 10); // firmware emits 1-based slot numbers
    if (Number.isNaN(n) || !v || typeof v !== 'object') continue;
    const material = v.material || null;
    out[n - 1] = {
      // "present" = filament physically in this slot. The firmware's per-slot
      // `present` is SpoolSync's own tracking flag; ALSO treat a printer-reported
      // material as present, so filament the printer loaded but SpoolSync doesn't
      // know about surfaces as loaded-but-unlinked ("Unknown") rather than Empty.
      present: !!v.present || !!material,
      color: v.color ?? null, // "#RRGGBB" or absent when unknown
      material,
    };
  }
  return Object.keys(out).length ? out : null;
}

// Resolve per-slot filament for this telemetry tick. Single-tool printers (e.g. a
// CoreOne/MK4 with no MMU) don't emit a per-slot `slot` object, so derive slot 0
// from the top-level `material` the printer reports — that way filament loaded on
// the tool but not linked in SpoolSync still shows as "Unknown" instead of "Empty".
// For single-tool the state is definitive each tick (present iff material). For
// multi-tool with no slot data this tick, keep the last known map.
function computeSlotFilament(body, prev) {
  const perSlot = parseSlotFilament(body.slot);
  if (perSlot) return perSlot;
  if ((body.slot_count ?? 1) <= 1) {
    const material = body.material && String(body.material).length ? body.material : null;
    return { 0: { present: !!material, color: null, material } };
  }
  return prev ?? null; // multi-tool, no slot info this tick — preserve last known
}

// ── Catalog-over-WebSocket (Type → Brand → Color), paginated ─────────────────
// The printer can't open a 3rd concurrent TLS connection reliably, so the on-
// printer catalog wizard requests pages via a telemetry field `catalog_req` and
// we answer with a CATALOG_RESP command. A single command is ~512B, so lists are
// paged. Levels: 'type' (all materials), 'brand' (brands for a type), 'color'
// (spools for type+brand).
// 'dump' pages are small: each item also carries type+brand+id, and a command
// frame is ~512B on the firmware side, so keep dump pages tiny.
const CATALOG_PAGE = { type: 20, brand: 20, color: 6, dump: 3 };

// A cheap, weight-insensitive catalog "version". It must change when the catalog
// STRUCTURE changes (spool added/removed, type/brand/color edited) but NOT when
// a spool's live weight changes (the scale bumps spool.updatedAt constantly —
// that would trigger endless re-downloads). So: active-spool count + the newest
// filamentType.updatedAt.
export async function computeCatalogVersion() {
  try {
    const [spoolAgg, ftAgg] = await Promise.all([
      prisma.spool.aggregate({ _count: { _all: true }, where: { status: 'ACTIVE' } }),
      prisma.filamentType.aggregate({ _max: { updatedAt: true } }),
    ]);
    const count = spoolAgg._count?._all ?? 0;
    const ftMs = ftAgg._max?.updatedAt ? new Date(ftAgg._max.updatedAt).getTime() : 0;
    return `${count}-${ftMs}`;
  } catch (e) {
    logger.warn(`[catalog] version compute failed: ${e.message}`);
    return '0-0';
  }
}

// Spools per dump page (kept tiny: a command frame is ~512B on the firmware).
export const CATALOG_DUMP_PAGE_SIZE = CATALOG_PAGE.dump;

// The whole catalog as a flat, firmware-ready list: every ACTIVE spool with its
// type/brand/color/weight/id, plus the current version. Sorted so the firmware
// cache groups cleanly (type→brand→color, heaviest spool first within a color).
// Queried once; the caller pages it (single-page pull) or streams it (WS push).
export async function buildFullCatalogDump() {
  const [spools, version] = await Promise.all([
    prisma.spool.findMany({
      where: { status: 'ACTIVE' },
      select: {
        spoolId: true, currentWeight_g: true,
        filamentType: { select: { material: true, brand: true, colorHex: true, color: true } },
      },
      orderBy: [
        { filamentType: { material: 'asc' } },
        { filamentType: { brand: 'asc' } },
        { filamentType: { colorHex: 'asc' } },
        { currentWeight_g: 'desc' },
      ],
    }),
    computeCatalogVersion(),
  ]);
  const items = spools
    .filter((s) => s.filamentType?.material && s.filamentType?.brand)
    .map((s) => ({
      t: s.filamentType.material,
      b: s.filamentType.brand,
      c: s.filamentType.colorHex ?? null,
      cn: s.filamentType.color ?? null,
      w: Math.round(s.currentWeight_g ?? 0),
      i: s.spoolId,
    }));
  return { version, items };
}

async function buildCatalogResponse(req) {
  const level = req.level;
  const page = Math.max(0, parseInt(req.page ?? 0, 10) || 0);
  let items = [];

  if (level === 'dump') {
    const { version, items } = await buildFullCatalogDump();
    const size = CATALOG_PAGE.dump;
    const start = page * size;
    const slice = items.slice(start, start + size);
    const more = start + size < items.length;
    return { command: 'CATALOG_RESP', kwargs: { level: 'dump', page, more, version, items: slice } };
  }

  if (level === 'type') {
    const rows = await prisma.filamentType.findMany({
      where: { spools: { some: { status: 'ACTIVE' } } },
      select: { material: true }, distinct: ['material'], orderBy: { material: 'asc' },
    });
    items = rows.map((r) => r.material).filter(Boolean);
  } else if (level === 'brand') {
    const rows = await prisma.filamentType.findMany({
      where: { material: String(req.type ?? ''), spools: { some: { status: 'ACTIVE' } } },
      select: { brand: true }, distinct: ['brand'], orderBy: { brand: 'asc' },
    });
    items = rows.map((r) => r.brand).filter(Boolean);
  } else if (level === 'color') {
    const spools = await prisma.spool.findMany({
      where: { status: 'ACTIVE', filamentType: { material: String(req.type ?? ''), brand: String(req.brand ?? '') } },
      select: { spoolId: true, currentWeight_g: true, filamentType: { select: { name: true, colorHex: true, color: true } } },
      orderBy: [{ filamentType: { colorHex: 'asc' } }, { currentWeight_g: 'desc' }],
    });
    items = spools.map((s) => ({
      id: s.spoolId,
      n: s.filamentType.name,
      c: s.filamentType.colorHex ?? null,
      cn: s.filamentType.color ?? null,
      w: Math.round(s.currentWeight_g ?? 0),
    }));
  } else {
    return null;
  }

  const size = CATALOG_PAGE[level] ?? 10;
  const start = page * size;
  const slice = items.slice(start, start + size);
  const more = start + size < items.length;
  return { command: 'CATALOG_RESP', kwargs: { level, page, more, items: slice } };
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

// Find a printer by fingerprint.
//
// Standard Prusa firmware sends the FULL fingerprint in the /p/register body
// but only the first 16 chars in the telemetry/events auth header (the upstream
// FINGERPRINT_HDR_SIZE). So registration stores the full value while telemetry
// authenticates with a 16-char prefix. We match exact first, then by prefix, so
// the SAME standard firmware works with both SpoolSync and real Prusa Connect
// (no firmware deviation needed).
export async function findPrinterByFingerprint(fingerprint) {
  if (!fingerprint) return null;
  const exact = await prisma.printer.findUnique({ where: { connectFingerprint: fingerprint } });
  if (exact) return exact;
  // Header is a prefix of the stored full fingerprint (or vice-versa for older
  // records). Guard against trivially short values to avoid broad matches.
  if (fingerprint.length < 8) return null;
  return prisma.printer.findFirst({ where: { connectFingerprint: { startsWith: fingerprint } } });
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
    // Per-slot filament the PRINTER reports (present/color/material), keyed by
    // 0-based slotIndex. Used to show the loaded-but-unlinked state in the UI.
    slotFilament: computeSlotFilament(body, printer.currentJobDetails?.slotFilament),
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
      if (await holdersNeedSync(printer.printerId, slotCount)) {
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
  // The firmware reports the chosen spool either as an explicit slot_spools array
  // or, more commonly (on-printer wizard), as a spool_id embedded in each slot of
  // the telemetry `slot` object (1-based keys → 0-based slotIndex).
  let slotSpools = Array.isArray(body.slot_spools) ? body.slot_spools : [];
  if (slotSpools.length === 0 && body.slot && typeof body.slot === 'object') {
    slotSpools = Object.entries(body.slot)
      .map(([key, v]) => ({ slot: parseInt(key, 10) - 1, spool_id: v?.spool_id }))
      .filter((e) => !Number.isNaN(e.slot) && e.slot >= 0 && e.spool_id);
  }
  if (slotSpools.length > 0) {
    await _syncSlotSpools(printer.printerId, slotSpools);
  }

  // Catalog wizard pages take priority (interactive), then user-triggered
  // commands, then async enrichment.
  if (body.catalog_req && body.catalog_req.level) {
    const resp = await buildCatalogResponse(body.catalog_req).catch((e) => {
      logger.warn(`[catalog] response build failed: ${e.message}`);
      return null;
    });
    if (resp) {
      return resp;
    }
  }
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
    const data = body.data ?? {};

    // A directory listing carries `children`; a single-file FILE_INFO (our
    // per-file enrichment response) does not — it carries `preview` and `size`.
    if (Array.isArray(data.children)) {
      const children = normalizeFirmwareFiles(data.children);
      // Preserve size/hasThumbnail learned from prior per-file enrichment so a
      // periodic directory re-list doesn't wipe them.
      const prev = (await cacheGet(`printer:files:${printer.printerId}`)) ?? [];
      const prevByName = new Map(prev.map((f) => [f.name, f]));
      const merged = children.map((f) => {
        const old = prevByName.get(f.name);
        return old
          ? { ...f, size: f.size ?? old.size, hasThumbnail: f.hasThumbnail || !!old.hasThumbnail }
          : f;
      });
      const existingDetails = printer.currentJobDetails ?? {};
      await Promise.all([
        prisma.printer.update({
          where: { printerId: printer.printerId },
          data: { currentJobDetails: { ...existingDetails, files: merged } },
        }),
        cacheSet(`printer:files:${printer.printerId}`, merged),
      ]);
      getIO()?.emit('printer:files_updated', { printerId: printer.printerId, files: merged });

      // Queue files that still lack a cached thumbnail for per-file enrichment
      // (one SEND_FILE_INFO each, drained one per telemetry cycle).
      const toEnrich = [];
      for (const f of merged) {
        if (f.hasThumbnail) continue;
        const has = await cacheGet(`printer:thumbnail:${printer.printerId}:${f.name}`);
        if (!has) toEnrich.push(`/usb/${f.name}`);
      }
      enqueueEnrichment(printer.printerId, toEnrich);
      return;
    }

    // Single-file FILE_INFO = enrichment response. Cache the thumbnail + size and
    // merge into the cached file list. Key by the short name from the echoed path
    // (matches the `name`/`path` the frontend uses for the thumbnail proxy).
    const name = data.path ? data.path.split('/').pop() : (data.display_name ?? null);
    if (!name) return;
    const updates = {};
    if (data.preview) {
      await cacheSet(`printer:thumbnail:${printer.printerId}:${name}`, data.preview, 3600);
      updates.hasThumbnail = true;
    }
    if (data.size != null) updates.size = data.size;
    if (Object.keys(updates).length > 0) {
      const cached = await cacheGet(`printer:files:${printer.printerId}`);
      if (cached) {
        const updated = cached.map((f) => (f.name === name ? { ...f, ...updates } : f));
        await cacheSet(`printer:files:${printer.printerId}`, updated);
        getIO()?.emit('printer:files_updated', { printerId: printer.printerId, files: updated });
      }
    }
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
    // Explicit runtime MMU flag (true only when a real MMU is attached+enabled).
    // Distinguishes an MMU from a toolchanger (XL: tool_count>1 but mmu=false).
    const mmu = typeof body.data?.mmu === 'boolean' ? body.data.mmu : null;

    const existingDetails = printer.connectionDetails ?? {};
    const updatedDetails = {
      ...existingDetails,
      extruderCount,
      ...(firmwareVersion !== null ? { firmwareVersion } : {}),
      ...(serialNumber !== null ? { serialNumber } : {}),
      ...(printerModel !== null ? { printerModel } : {}),
      ...(mmu !== null ? { mmu } : {}),
    };

    await prisma.printer.update({
      where: { printerId: printer.printerId },
      data: { connectionDetails: updatedDetails },
    });

    // Single-connection mode: the printer forwards its EXISTING Prusa Connect
    // token so the backend proxies Prusa transparently (same device + fingerprint,
    // no re-registration / re-linking). Store it and (re)activate the upstream
    // proxy when it first arrives or changes. (The /p/register brokering route is
    // only a fallback for printers never registered to Prusa Connect.)
    const fwdToken = body.data?.spoolsync_prusa_token ?? null;
    if (fwdToken && fwdToken !== printer.prusaConnectToken) {
      await prisma.printer.update({
        where: { printerId: printer.printerId },
        data: { prusaConnectToken: fwdToken },
      });
      logger.info(`[connect] printer ${printer.printerId} forwarded its Prusa Connect token (transparent proxy active)`);
      try { upstreamActivator?.(printer.printerId); } catch { /* non-fatal */ }
    }

    // Auto-configure spool holders to match the reported tool/slot count
    // (also collapses any duplicate slotIndexes from earlier races).
    if (await holdersNeedSync(printer.printerId, extruderCount)) {
      await setSpoolHolderCount(printer.printerId, extruderCount);
    }

    // Re-sync per-slot filament to the printer: the firmware tracks this in RAM
    // and loses it on reboot, and INFO arrives on (re)connect. Push each assigned
    // slot's spool; clear the rest. Non-fatal.
    try {
      const holders = await prisma.spoolHolder.findMany({
        where: { attachedPrinterId: printer.printerId, assignmentType: 'PRINTER' },
        include: { associatedSpool: { include: { filamentType: true } } },
      });
      for (const h of holders) {
        const slot = h.slotIndex ?? -1;
        if (slot < 0) continue;
        if (h.associatedSpool?.filamentType) {
          await queueFilamentPush(printer.printerId, slot, h.associatedSpool.filamentType, h.associatedSpool.spoolId);
        } else {
          await queueFilamentPush(printer.printerId, slot, null);
        }
      }
    } catch (e) {
      logger.warn(`[connect] per-slot filament re-sync failed: ${e.message}`);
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

// ─── Command delivery (shared by HTTP-polling and WebSocket transports) ───────
// Monotonic uint32 command id for the Command-Id header / WS frame. The firmware
// only acts on a command when it has an id, and dedups by id. Seeded from epoch
// seconds so it keeps climbing across restarts.
let commandIdSeq = Math.floor(Date.now() / 1000);
export function nextCommandId() {
  commandIdSeq = (commandIdSeq + 1) % 0xffffffff;
  return commandIdSeq;
}

// The WebSocket layer registers a sender here so queued commands can be pushed
// to a connected printer instantly instead of waiting for the next HTTP poll.
let wsCommandSender = null;
export function registerWsCommandSender(fn) {
  wsCommandSender = fn;
}

// The WS layer also registers a broadcaster so we can push a command to ALL
// connected printers at once (used for catalog-change notifications).
let wsBroadcaster = null;
export function registerWsBroadcaster(fn) {
  wsBroadcaster = fn;
}

// The WS layer registers an "upstream activator" so that when a printer forwards
// its Prusa Connect token (in INFO), we can immediately (re)start proxying Prusa
// for it. Registered as a callback to avoid a connectWs <-> this-module import cycle.
let upstreamActivator = null;
export function registerUpstreamActivator(fn) {
  upstreamActivator = fn;
}

// Build the CATALOG_CHANGED push (current catalog version). The firmware compares
// it against its on-USB cache and re-downloads in the background if it differs /
// is stale. Sent to a printer right after it connects so it can catch up on any
// changes made while it was offline.
export async function catalogChangedCommand() {
  return { command: 'CATALOG_CHANGED', kwargs: { version: await computeCatalogVersion() } };
}

// Proactively tell every connected printer the catalog changed. Cheap nudge —
// the firmware's version check decides whether an actual re-download happens, so
// it is safe to over-call this.
export async function notifyCatalogChanged() {
  if (!wsBroadcaster) {
    return;
  }
  try {
    wsBroadcaster(await catalogChangedCommand());
  } catch (e) {
    logger.warn(`[catalog] change broadcast failed: ${e.message}`);
  }
}

// Push the current OpenTelemetry enable flags to every connected printer. Called
// when the fleet OtelConfig changes so printers start/stop emitting immediately.
// The command is idempotent, so over-calling is safe. Imported lazily to avoid a
// module init cycle with otelConfigService.
export async function broadcastOtelConfig() {
  if (!wsBroadcaster) {
    return;
  }
  const { currentOtelCommand } = await import('./otelConfigService.js');
  wsBroadcaster(await currentOtelCommand());
}

export async function getConnectPrinter(printerId) {
  return prisma.printer.findUnique({ where: { printerId } });
}

// Queue a command for a connect_server printer. If the printer has a live
// WebSocket, push it instantly; otherwise store it for the next HTTP telemetry
// poll (the legacy transport / fallback).
export async function queueCommand(printerId, command) {
  if (wsCommandSender && wsCommandSender(printerId, command)) {
    return;
  }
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
// Push per-slot filament state to the printer via the SET_SLOT_FILAMENT Connect
// command (handled by the SpoolSync firmware, RAM-only per-MMU-slot store).
// filamentType null → clear the slot (Unload: tell the printer it's empty, no motion).
export async function queueFilamentPush(printerId, toolIndex, filamentType, spoolId = null) {
  const kwargs = { slot: toolIndex };
  if (filamentType) {
    kwargs.present = true;
    if (filamentType.material) kwargs.material = String(filamentType.material).slice(0, 15);
    if (filamentType.colorHex) {
      const n = parseInt(String(filamentType.colorHex).replace(/^#/, ''), 16);
      if (!Number.isNaN(n)) kwargs.color = n & 0xffffff;
    }
  } else {
    kwargs.present = false;
  }
  return queueCommand(printerId, { command: 'SET_SLOT_FILAMENT', kwargs });
}

// Mark a connect_server printer OFFLINE, driven by the WS socket lifecycle (see
// connectWs's 5s grace timer) rather than the slow telemetry-staleness poll.
// Idempotent: only writes + emits when the status actually changes.
export async function markPrinterOffline(printerId) {
  const res = await prisma.printer.updateMany({
    where: { printerId, status: { not: 'OFFLINE' } },
    data: { status: 'OFFLINE' },
  });
  if (res.count > 0) {
    getIO()?.emit('printer:status_update', { printerId, status: 'OFFLINE' });
    logger.info(`[connect-ws] printer ${printerId} marked OFFLINE (socket gone > grace)`);
  }
}

// True only for a real MMU (multiple logical slots; eject/M704/M705). Prefer the
// explicit runtime `mmu` flag the firmware reports in INFO; fall back to the
// tool_count heuristic for old firmware that didn't send it. Note the fallback
// wrongly counts a toolchanger (XL) as MMU — the explicit flag fixes that.
export function printerIsMmu(printer) {
  const d = printer?.connectionDetails ?? {};
  if (typeof d.mmu === 'boolean') return d.mmu;
  return (d.extruderCount ?? 1) > 1;
}

// Filament operations — GCode commands queued for connect-mode printers.
// When filamentType is provided, the gcode includes S"<material>" so the firmware
// can pre-select the type, auto-preheat, and display what to load in the dialog.
export async function queueFilamentLoad(printerId, slot = 0, filamentType = null) {
  // On an MMU, "load" means preload the slot INTO the MMU (to FINDA) — M704 —
  // not push filament all the way to the nozzle (M701). slot/P is 0-based.
  const printer = await getConnectPrinter(printerId);
  const isMmu = printerIsMmu(printer);
  if (isMmu) {
    await queueGcode(printerId, `M704 P${slot}`);
    // Track the chosen material for this slot (color unknown — no spool linked).
    if (filamentType?.material) {
      await queueFilamentPush(printerId, slot, { material: filamentType.material });
    }
    return;
  }
  // Single-tool: load to the nozzle.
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
  // MMU: eject the slot from the MMU (mirror of M704 preload). Single-tool:
  // unload from the nozzle (M702).
  const printer = await getConnectPrinter(printerId);
  const isMmu = printerIsMmu(printer);
  if (isMmu) {
    return queueGcode(printerId, `M705 P${slot}`);
  }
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

// ── Manual motion control (jog / home / toolchange) ──────────────────
// Per-axis feedrates (mm/min) for relative jog moves. Z is deliberately slow,
// E slower still so a stray click can't slam the carriage or grind filament.
const MOVE_FEEDRATE = { X: 3000, Y: 3000, Z: 600, E: 300 };

// Relative jog: wrap a single G0 in G91/G90 so we never disturb absolute
// positioning. distance may be negative (retract / move toward origin).
export async function queueMove(printerId, axis, distance) {
  const ax = String(axis).toUpperCase();
  const feed = MOVE_FEEDRATE[ax] ?? 600;
  const dist = Number(distance);
  const gcode = `G91\nG0 ${ax}${dist} F${feed}\nG90`;
  return queueGcode(printerId, gcode);
}

// Absolute positioning move (manual-control XY pad / Z height slider). Requires
// the printer to be homed. Coordinates are in mm; omit an axis to leave it as-is.
export async function queueMoveTo(printerId, { x, y, z } = {}, feedrate) {
  const parts = [];
  if (Number.isFinite(x)) parts.push(`X${x}`);
  if (Number.isFinite(y)) parts.push(`Y${y}`);
  if (Number.isFinite(z)) parts.push(`Z${z}`);
  if (!parts.length) return;
  const zOnly = parts.length === 1 && parts[0].startsWith('Z');
  const feed = Number.isFinite(feedrate) ? feedrate : (zOnly ? MOVE_FEEDRATE.Z : 6000);
  return queueGcode(printerId, `G90\nG0 ${parts.join(' ')} F${feed}`);
}

// Home all axes (G28) or a specific subset, e.g. queueHome(id, 'Z') → "G28 Z".
export async function queueHome(printerId, axes = null) {
  const suffix = axes ? ` ${String(axes).toUpperCase().replace(/[^XYZ]/g, '')}` : '';
  return queueGcode(printerId, `G28${suffix}`);
}

// Toolchanger tool select: T<n> picks up tool n. Park/drop-off uses T-1, the
// Prusa XL / Buddy convention for "no tool / park current head in the dock".
export async function queueSelectTool(printerId, tool) {
  return queueGcode(printerId, `T${Number(tool)}`);
}
export async function queueParkTool(printerId, parkIndex) {
  // On the Prusa XL the no-tool / "park all tools" index is the tool count
  // (EXTRUDERS-1): tools are T0..T(n-1) and T<n> parks them all. (T-1 is invalid —
  // it parses to 255 and trips the tool-mapping redscreen.)
  const idx = Number.isInteger(parkIndex) && parkIndex > 0 ? parkIndex : 5;
  return queueGcode(printerId, `T${idx}`);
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
