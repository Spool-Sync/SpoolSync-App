// The Prusa Connect Local integration (integrations/printers/
// prusa_connect_local.json): the printers a self-hosted Prusa Connect follows,
// as its SpoolSync extension pushes them. Each is a printer of its own here,
// of type prusa_connect_local, made on its first push and matched by its
// Connect device id after that. No other printer is touched.
//
// Connect is where these printers are talked to. connectMode "prusa_connect"
// keeps SpoolSync from polling them, queueing commands for them, or working
// out filament from their status: the extension writes each spool's weight
// itself. The slots are written directly, without the side effects of
// assigning a spool by hand.

import { PrismaClient } from '@prisma/client';

import { getIO } from '../websocket/index.js';
import { notifyConnectSync } from '../websocket/connectSyncHub.js';
import { setSpoolHolderCount } from './printerService.js';

const prisma = new PrismaClient();

export const TYPE = 'prusa_connect_local';
export const MODE = 'prusa_connect';
const STATUSES = new Set(['OPERATIONAL', 'PRINTING', 'PAUSED', 'ERROR', 'OFFLINE', 'UNKNOWN']);
const MAX_SLOTS = 16;

const text = (v, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Checks one reported printer; answers an error sentence or null. */
export function invalid(p) {
  if (!p || typeof p !== 'object') return 'a printer is an object';
  if (!text(p.connectId)) return 'a printer needs its connectId';
  if (!STATUSES.has(p.status)) return `status is one of ${[...STATUSES].join(', ')}`;
  if (p.activeTool != null && !Number.isInteger(p.activeTool)) return 'activeTool is a whole number or null';
  // reportedAt is the instant of the state on which this report is based, not
  // when it was sent: a slot changed here after it is newer than the report.
  if (p.reportedAt != null && (typeof p.reportedAt !== 'string' || Number.isNaN(Date.parse(p.reportedAt)))) {
    return 'reportedAt is an ISO-8601 time or null';
  }
  if (!Array.isArray(p.slots) || p.slots.length > MAX_SLOTS) return `slots is a list of at most ${MAX_SLOTS}`;
  for (const s of p.slots) {
    if (!Number.isInteger(s?.index) || s.index < 0 || s.index >= MAX_SLOTS) return 'a slot index is 0 to 15';
    if (s.spoolId != null && !text(s.spoolId)) return 'a slot spoolId is text or null';
  }
  return null;
}

/**
 * True when a slot changed in SpoolSync after the instant a module's report is
 * based on. Such a slot is newer than the report and the report must not undo
 * it; the module learns about it on the feed and its next report carries it.
 */
export function changedAfter(updatedAt, reportedAt) {
  return reportedAt != null && updatedAt.getTime() > Date.parse(reportedAt);
}

/** The Prusa Connect Local printer of a Connect device, by its device id, or null. */
export async function findPrinter(p, db = prisma) {
  const ours = await db.printer.findMany({
    where: { type: TYPE },
    select: { printerId: true, name: true, connectionDetails: true },
  });
  return ours.find((x) => (x.connectionDetails ?? {}).connectDeviceId === p.connectId) ?? null;
}

async function syncOne(p) {
  let printer = await findPrinter(p);
  const created = !printer;
  const details = {
    ...(printer?.connectionDetails ?? {}),
    connectDeviceId: p.connectId,
    ...(text(p.serial) && { serialNumber: text(p.serial) }),
    ...(text(p.model) && { printerModel: text(p.model) }),
  };
  if (!printer) {
    printer = await prisma.printer.create({
      data: { name: text(p.name) ?? text(p.serial) ?? p.connectId, type: TYPE, connectionDetails: details, connectMode: MODE },
    });
  }

  const before = await prisma.printer.findUnique({ where: { printerId: printer.printerId }, select: { status: true } });
  const job = p.job && typeof p.job === 'object'
    ? { fileName: text(p.job.name, 500), progress: Number.isFinite(p.job.progress) ? p.job.progress : null,
        timeRemaining: Number.isFinite(p.job.timeRemaining) ? p.job.timeRemaining : null }
    : null;
  await prisma.printer.update({
    where: { printerId: printer.printerId },
    data: {
      connectMode: MODE,
      connectionDetails: details,
      ...(text(p.name) && { name: text(p.name) }),
      status: p.status,
      activeTool: p.activeTool ?? null,
      currentJobDetails: { ...(job ?? {}), source: MODE, reportedAt: new Date().toISOString() },
      ...(p.status === 'PRINTING' && before?.status !== 'PRINTING' && { printingStartedAt: new Date() }),
      ...(p.status !== 'PRINTING' && p.status !== 'PAUSED' && { printingStartedAt: null }),
    },
  });

  // Enough slots for the highest one reported; none is taken away.
  const held = await prisma.spoolHolder.count({ where: { attachedPrinterId: printer.printerId, assignmentType: 'PRINTER' } });
  const needed = Math.max(0, ...p.slots.map((s) => s.index + 1));
  if (needed > held) await setSpoolHolderCount(printer.printerId, needed);

  const holders = await prisma.spoolHolder.findMany({
    where: { attachedPrinterId: printer.printerId, assignmentType: 'PRINTER' },
    select: { spoolHolderId: true, slotIndex: true, associatedSpoolId: true, updatedAt: true },
  });
  const bySlot = new Map(holders.map((h) => [h.slotIndex, h]));
  // A report is based on the state the module last adopted. A slot changed in
  // SpoolSync after that instant is newer than the report and is left alone:
  // the change goes to the module on the feed, and its next report carries it.
  const wanted = p.slots
    .map((s) => ({ holder: bySlot.get(s.index), spoolId: text(s.spoolId) }))
    .filter((w) => w.holder && w.holder.associatedSpoolId !== w.spoolId)
    .filter((w) => !changedAfter(w.holder.updatedAt, p.reportedAt));
  if (wanted.length) {
    const known = new Set((await prisma.spool.findMany({
      where: { spoolId: { in: wanted.map((w) => w.spoolId).filter(Boolean) } }, select: { spoolId: true },
    })).map((s) => s.spoolId));
    await prisma.$transaction(async (tx) => {
      // Empty the changed slots, and any slot the incoming spools sit in now
      // (a spool is in one holder at most), then fill them.
      await tx.spoolHolder.updateMany({
        where: { OR: [{ spoolHolderId: { in: wanted.map((w) => w.holder.spoolHolderId) } },
          { associatedSpoolId: { in: [...known] } }] },
        data: { associatedSpoolId: null },
      });
      for (const w of wanted) {
        if (w.spoolId && known.has(w.spoolId)) {
          await tx.spoolHolder.update({ where: { spoolHolderId: w.holder.spoolHolderId }, data: { associatedSpoolId: w.spoolId } });
        }
      }
    });
  }
  return { printerId: printer.printerId, changed: created || needed > held || wanted.length > 0 };
}

/**
 * The spools on the tools of the printers Prusa Connect follows, for the module
 * to adopt: which spool is in each slot, and the load state of that spool.
 *
 * This is the reverse of sync(): a person may change a slot or a spool's weight
 * here, and the module is the one that has to follow. `updatedAt` on a slot is
 * when the change was made, so the module can tell a newer change here from an
 * older slot in its own report. Generated once per message, so every slot in a
 * snapshot is read at the same moment.
 */
export async function state(db = prisma) {
  const printers = await db.printer.findMany({
    where: { type: TYPE },
    select: {
      printerId: true,
      name: true,
      connectionDetails: true,
      spoolHolders: {
        where: { assignmentType: 'PRINTER', slotIndex: { not: null } },
        select: { slotIndex: true, associatedSpoolId: true, updatedAt: true },
        orderBy: { slotIndex: 'asc' },
      },
    },
    orderBy: { name: 'asc' },
  });

  const slotPrinters = printers
    .map((p) => ({ p, connectId: text((p.connectionDetails ?? {}).connectDeviceId) }))
    .filter(({ connectId }) => connectId);
  const spoolIds = [
    ...new Set(slotPrinters.flatMap(({ p }) => p.spoolHolders.map((h) => h.associatedSpoolId)).filter(Boolean)),
  ];

  const spools = spoolIds.length
    ? await db.spool.findMany({
        where: { spoolId: { in: spoolIds } },
        select: {
          spoolId: true, filamentTypeId: true, currentWeight_g: true,
          status: true, archivedAt: true, updatedAt: true,
        },
      })
    : [];

  return {
    generatedAt: new Date().toISOString(),
    printers: slotPrinters.map(({ p, connectId }) => ({
      connectId,
      printerId: p.printerId,
      name: p.name,
      slots: p.spoolHolders.map((h) => ({
        index: h.slotIndex,
        spoolId: h.associatedSpoolId ?? null,
        updatedAt: h.updatedAt.toISOString(),
      })),
    })),
    spools: spools.map((s) => ({
      spoolId: s.spoolId,
      filamentTypeId: s.filamentTypeId,
      currentWeight_g: s.currentWeight_g,
      status: s.status,
      archivedAt: s.archivedAt ? s.archivedAt.toISOString() : null,
      updatedAt: s.updatedAt.toISOString(),
    })),
  };
}

/** Applies every reported printer; one that fails does not stop the others. */
export async function sync(printers) {
  const results = [];
  let changed = false;
  for (const p of printers) {
    try {
      const one = await syncOne(p);
      changed ||= one.changed;
      results.push({ connectId: p.connectId, printerId: one.printerId });
    } catch (err) {
      results.push({ connectId: p.connectId, error: err.message });
    }
  }
  const io = getIO();
  if (io) {
    for (const r of results) {
      if (r.printerId) {
        const printer = await prisma.printer.findUnique({ where: { printerId: r.printerId }, include: {
          spoolHolders: { include: { associatedSpool: { include: { filamentType: true } } }, orderBy: { slotIndex: 'asc' } } } });
        io.emit('printer:updated', printer);
      }
    }
  }
  // What the module reported is now the state here too. Tell it only when a
  // slot moved, so a steady report does not echo a snapshot back every time.
  if (changed) notifyConnectSync();
  return results;
}
