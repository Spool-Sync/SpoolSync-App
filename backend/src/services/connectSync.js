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
  if (!Array.isArray(p.slots) || p.slots.length > MAX_SLOTS) return `slots is a list of at most ${MAX_SLOTS}`;
  for (const s of p.slots) {
    if (!Number.isInteger(s?.index) || s.index < 0 || s.index >= MAX_SLOTS) return 'a slot index is 0 to 15';
    if (s.spoolId != null && !text(s.spoolId)) return 'a slot spoolId is text or null';
  }
  return null;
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
    select: { spoolHolderId: true, slotIndex: true, associatedSpoolId: true },
  });
  const bySlot = new Map(holders.map((h) => [h.slotIndex, h]));
  const wanted = p.slots
    .map((s) => ({ holder: bySlot.get(s.index), spoolId: text(s.spoolId) }))
    .filter((w) => w.holder && w.holder.associatedSpoolId !== w.spoolId);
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
  return printer.printerId;
}

/** Applies every reported printer; one that fails does not stop the others. */
export async function sync(printers) {
  const results = [];
  for (const p of printers) {
    try {
      const printerId = await syncOne(p);
      results.push({ connectId: p.connectId, printerId });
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
  return results;
}
