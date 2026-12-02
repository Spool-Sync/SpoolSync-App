// Import of an inventory kept somewhere else: the mobile app's standalone mode
// keeps spools, filament types and storage locations on the phone, and "Move to
// server" pushes them here (POST /inventory/import).
//
// The push merges into what the server already holds instead of adding copies:
//
//   - a filament type matches by its OpenPrintTag material uuid, else by its id,
//     else by brand + name + material + colour (case ignored);
//   - a storage location matches by id, else by name; a zone by id, else by
//     name within its location;
//   - a spool matches by id (a second push of the same inventory), else by its
//     NFC tag, else by its OpenPrintTag instance uuid.
//
// For a record on both sides the more recently changed one wins (updatedAt):
// when the pushed one is newer its fields replace the server's, otherwise the
// server's are kept. A record only the push holds is created with its own id
// and dates. Weight readings are merged: a reading the server already holds
// (same id, or same time and weight) is not added twice.
//
// The whole push is one transaction: it lands entirely or not at all.
import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';
import { notifyConnectSync } from '../websocket/connectSyncHub.js';
import { resolveInstanceUuid, resolveTagFormat, normalizeUuid } from '../utils/openPrintTagUuid.js';

const prisma = new PrismaClient();

export const IMPORT_VERSION = 1;
// What one push may carry: a large home inventory is a few hundred spools.
export const MAX_SPOOLS = 5000;
export const MAX_FILAMENT_TYPES = 5000;
export const MAX_LOCATIONS = 500;
export const MAX_HISTORY_PER_SPOOL = 5000;

const SPOOL_STATUSES = ['ACTIVE', 'SPENT'];
const ORDER_STATUSES = ['IN_STOCK', 'REORDER_NEEDED', 'ORDERED', 'DELIVERED'];
const LOCATION_TYPES = ['DRYER', 'LONG_TERM_STORAGE', 'OPEN_SHELF', 'OTHER'];

export class ImportError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

// ── Pure helpers (unit-tested) ──────────────────────────────────────────────

/** The time of a date-ish value in ms, or null. */
export function timeOf(value) {
  if (value == null || value === '') return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * True when the pushed record changed after the server's. A pushed record
 * with no date never wins; a server record with no date always loses to a
 * dated one. Equal times keep the server's.
 */
export function pushedIsNewer(pushedUpdatedAt, serverUpdatedAt) {
  const p = timeOf(pushedUpdatedAt);
  if (p == null) return false;
  const s = timeOf(serverUpdatedAt);
  return s == null || p > s;
}

const fold = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : v == null ? '' : String(v));

/** The key brand + name + material + colour match on, case ignored. */
export function filamentTypeKey(ft) {
  return [ft.brand, ft.name, ft.material, ft.color].map(fold).join('\u0000');
}

/**
 * The server filament type a pushed one is the same as, or null.
 * `server` is { byOpt: Map, byId: Map, byKey: Map }.
 */
export function matchFilamentType(pushed, server) {
  const opt = normalizeUuid(pushed.optMaterialUuid);
  if (opt && server.byOpt.has(opt)) return server.byOpt.get(opt);
  if (pushed.filamentTypeId && server.byId.has(pushed.filamentTypeId)) return server.byId.get(pushed.filamentTypeId);
  return server.byKey.get(filamentTypeKey(pushed)) ?? null;
}

/**
 * The server spool a pushed one is the same as, or null, and what matched.
 * `server` is { byId: Map, byNfc: Map, byOpt: Map }; `taken` holds the server
 * spool ids an earlier pushed spool already matched.
 */
export function matchSpool(pushed, server, taken = new Set()) {
  const free = (s) => (s && !taken.has(s.spoolId) ? s : null);
  const byId = free(server.byId.get(pushed.spoolId));
  if (byId) return { spool: byId, by: 'id' };
  const nfc = pushed.nfcTagId ? pushed.nfcTagId.toLowerCase() : null;
  const byNfc = nfc ? free(server.byNfc.get(nfc)) : null;
  if (byNfc) return { spool: byNfc, by: 'nfc' };
  const opt = resolveInstanceUuid(pushed.optInstanceUuid, nfc);
  const byOpt = opt ? free(server.byOpt.get(opt)) : null;
  if (byOpt) return { spool: byOpt, by: 'opt' };
  return null;
}

/** Key for a weight reading: same time (to the ms) and same weight is the same reading. */
export function readingKey(r) {
  return `${timeOf(r.recordedAt)}|${Number(r.weight_g)}`;
}

/**
 * The pushed readings the server does not hold yet, by id or by time + weight.
 * Readings without a valid time or weight are dropped.
 */
export function newReadings(pushed, existing) {
  const ids = new Set(existing.map((r) => r.id));
  const keys = new Set(existing.map(readingKey));
  const out = [];
  for (const r of pushed ?? []) {
    if (timeOf(r.recordedAt) == null || r.weight_g == null || r.weight_g === '' || !Number.isFinite(Number(r.weight_g))) continue;
    const key = readingKey(r);
    if ((r.id && ids.has(r.id)) || keys.has(key)) continue;
    keys.add(key);
    if (r.id) ids.add(r.id);
    out.push(r);
  }
  return out;
}

// ── Validation ──────────────────────────────────────────────────────────────

const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const int = (v) => (num(v) == null ? null : Math.round(num(v)));
const str = (v, max = 500) => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null);
const date = (v) => (timeOf(v) == null ? null : new Date(timeOf(v)));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v) => (typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null);

/** Checks the shape of a push and returns it cleaned. Throws ImportError. */
export function validatePayload(body) {
  if (!body || typeof body !== 'object') throw new ImportError('The body must be a JSON object.');
  if (body.version !== IMPORT_VERSION) throw new ImportError(`Unsupported import version (expected ${IMPORT_VERSION}).`);
  const list = (k, max) => {
    const v = body[k] ?? [];
    if (!Array.isArray(v)) throw new ImportError(`${k} must be an array.`);
    if (v.length > max) throw new ImportError(`${k} holds more than ${max} entries.`);
    return v;
  };

  const filamentTypes = list('filamentTypes', MAX_FILAMENT_TYPES).map((f, i) => {
    const name = str(f?.name), brand = str(f?.brand), material = str(f?.material);
    if (!name || !brand || !material) throw new ImportError(`filamentTypes[${i}] needs name, brand and material.`);
    return {
      filamentTypeId: id(f.filamentTypeId),
      name, brand, material,
      color: str(f.color), colorHex: str(f.colorHex, 16),
      diameter_mm: num(f.diameter_mm) ?? 1.75,
      density_g_cm3: num(f.density_g_cm3),
      spoolWeight_g: num(f.spoolWeight_g) ?? 200,
      netWeight_g: num(f.netWeight_g),
      nozzleTempMin: int(f.nozzleTempMin), nozzleTempMax: int(f.nozzleTempMax),
      bedTempMin: int(f.bedTempMin), bedTempMax: int(f.bedTempMax),
      reorderThreshold_g: num(f.reorderThreshold_g),
      optMaterialUuid: normalizeUuid(f.optMaterialUuid),
      custom: f.custom === true,
      createdAt: date(f.createdAt), updatedAt: date(f.updatedAt),
    };
  });

  const storageLocations = list('storageLocations', MAX_LOCATIONS).map((l, i) => {
    const name = str(l?.name);
    if (!name) throw new ImportError(`storageLocations[${i}] needs a name.`);
    const zones = Array.isArray(l.zones) ? l.zones : [];
    return {
      storageLocationId: id(l.storageLocationId),
      name,
      type: LOCATION_TYPES.includes(l.type) ? l.type : 'OTHER',
      description: str(l.description, 2000),
      createdAt: date(l.createdAt), updatedAt: date(l.updatedAt),
      zones: zones.filter((z) => str(z?.name)).map((z) => ({
        zoneId: id(z.zoneId), name: str(z.name), description: str(z.description, 2000),
        createdAt: date(z.createdAt), updatedAt: date(z.updatedAt),
      })),
    };
  });

  const typeIds = new Set(filamentTypes.map((f) => f.filamentTypeId).filter(Boolean));
  const spools = list('spools', MAX_SPOOLS).map((s, i) => {
    const filamentTypeId = id(s?.filamentTypeId);
    if (!filamentTypeId || !typeIds.has(filamentTypeId)) {
      throw new ImportError(`spools[${i}] names a filament type the push does not carry.`);
    }
    const initial = num(s.initialWeight_g);
    if (initial == null) throw new ImportError(`spools[${i}] needs initialWeight_g.`);
    const history = Array.isArray(s.history) ? s.history.slice(-MAX_HISTORY_PER_SPOOL) : [];
    return {
      spoolId: id(s.spoolId),
      filamentTypeId,
      initialWeight_g: initial,
      currentWeight_g: num(s.currentWeight_g) ?? initial,
      coreWeight_g: num(s.coreWeight_g),
      dateAdded: date(s.dateAdded),
      nfcTagId: str(s.nfcTagId, 64)?.toLowerCase() ?? null,
      optInstanceUuid: normalizeUuid(s.optInstanceUuid),
      nfcTagFormat: str(s.nfcTagFormat, 16),
      orderStatus: ORDER_STATUSES.includes(s.orderStatus) ? s.orderStatus : 'IN_STOCK',
      status: SPOOL_STATUSES.includes(s.status) ? s.status : 'ACTIVE',
      notes: str(s.notes, 5000),
      archivedAt: date(s.archivedAt),
      archiveReason: str(s.archiveReason, 64),
      archiveNote: str(s.archiveNote, 2000),
      createdAt: date(s.createdAt), updatedAt: date(s.updatedAt),
      location: s.location && id(s.location.storageLocationId)
        ? { storageLocationId: id(s.location.storageLocationId), zoneId: id(s.location.zoneId) }
        : null,
      history: history.map((r) => ({
        id: id(r?.id), weight_g: num(r?.weight_g), source: str(r?.source, 32) ?? 'manual', recordedAt: date(r?.recordedAt),
      })),
    };
  });

  return { filamentTypes, storageLocations, spools };
}

// ── The import ──────────────────────────────────────────────────────────────

const FT_FIELDS = [
  'name', 'brand', 'material', 'color', 'colorHex', 'diameter_mm', 'density_g_cm3', 'spoolWeight_g',
  'netWeight_g', 'nozzleTempMin', 'nozzleTempMax', 'bedTempMin', 'bedTempMax', 'reorderThreshold_g',
];
// The shapes the spool and storage routes answer, for the events.
const SPOOL_INCLUDE = {
  filamentType: true,
  spoolHolder: {
    select: {
      spoolHolderId: true, name: true, currentWeight_g: true, attachedPrinterId: true,
      attachedPrinter: { select: { printerId: true, name: true, status: true } },
    },
  },
  storageLocations: { include: { storageLocation: true } },
};
const LOCATION_INCLUDE = {
  spools: { include: { spool: { include: { filamentType: true } }, zone: { select: { zoneId: true, name: true } } } },
  zones: { orderBy: { createdAt: 'asc' }, include: { spools: { include: { spool: { include: { filamentType: true } } } } } },
};

const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
const counts = () => ({ created: 0, updated: 0, kept: 0 });

/** Merge a validated push into the database. Returns what it did. */
export async function importInventory(payload) {
  const { filamentTypes, storageLocations, spools } = payload;
  const result = {
    filamentTypes: counts(), storageLocations: counts(), zones: counts(), spools: counts(),
    readingsAdded: 0, warnings: [],
  };
  const changed = { spools: [], spoolsCreated: [], locations: [], locationsCreated: [], types: [], typesCreated: [] };

  await prisma.$transaction(async (tx) => {
    // ── Filament types ──
    const serverTypes = await tx.filamentType.findMany();
    const ftIndex = { byOpt: new Map(), byId: new Map(), byKey: new Map() };
    const indexType = (t) => {
      if (t.optMaterialUuid) ftIndex.byOpt.set(t.optMaterialUuid, t);
      ftIndex.byId.set(t.filamentTypeId, t);
      if (!ftIndex.byKey.has(filamentTypeKey(t))) ftIndex.byKey.set(filamentTypeKey(t), t);
    };
    serverTypes.forEach(indexType);
    const typeIdMap = new Map();

    for (const ft of filamentTypes) {
      const match = matchFilamentType(ft, ftIndex);
      if (match) {
        typeIdMap.set(ft.filamentTypeId, match.filamentTypeId);
        if (pushedIsNewer(ft.updatedAt, match.updatedAt)) {
          const data = { ...pick(ft, FT_FIELDS), updatedAt: ft.updatedAt };
          if (!match.optMaterialUuid && ft.optMaterialUuid && !ftIndex.byOpt.has(ft.optMaterialUuid)) {
            data.optMaterialUuid = ft.optMaterialUuid;
          }
          const updated = await tx.filamentType.update({ where: { filamentTypeId: match.filamentTypeId }, data });
          indexType(updated);
          changed.types.push(updated.filamentTypeId);
          result.filamentTypes.updated++;
        } else {
          result.filamentTypes.kept++;
        }
      } else {
        const created = await tx.filamentType.create({
          data: {
            ...pick(ft, FT_FIELDS),
            ...(ft.filamentTypeId && { filamentTypeId: ft.filamentTypeId }),
            optMaterialUuid: ft.optMaterialUuid,
            custom: ft.custom,
            ...(ft.createdAt && { createdAt: ft.createdAt }),
            ...(ft.updatedAt && { updatedAt: ft.updatedAt }),
          },
        });
        indexType(created);
        typeIdMap.set(ft.filamentTypeId, created.filamentTypeId);
        changed.types.push(created.filamentTypeId);
        changed.typesCreated.push(created.filamentTypeId);
        result.filamentTypes.created++;
      }
    }

    // ── Storage locations and zones ──
    const serverLocations = await tx.storageLocation.findMany({ include: { zones: true } });
    const locById = new Map(serverLocations.map((l) => [l.storageLocationId, l]));
    const locByName = new Map();
    for (const l of serverLocations) if (!locByName.has(fold(l.name))) locByName.set(fold(l.name), l);
    const locIdMap = new Map();
    const zoneIdMap = new Map();

    for (const loc of storageLocations) {
      let target = (loc.storageLocationId && locById.get(loc.storageLocationId)) || locByName.get(fold(loc.name));
      if (target) {
        if (pushedIsNewer(loc.updatedAt, target.updatedAt)) {
          target = await tx.storageLocation.update({
            where: { storageLocationId: target.storageLocationId },
            data: { name: loc.name, type: loc.type, description: loc.description, updatedAt: loc.updatedAt },
            include: { zones: true },
          });
          result.storageLocations.updated++;
          changed.locations.push(target.storageLocationId);
        } else {
          result.storageLocations.kept++;
        }
      } else {
        target = await tx.storageLocation.create({
          data: {
            ...(loc.storageLocationId && { storageLocationId: loc.storageLocationId }),
            name: loc.name, type: loc.type, description: loc.description,
            ...(loc.createdAt && { createdAt: loc.createdAt }),
            ...(loc.updatedAt && { updatedAt: loc.updatedAt }),
          },
          include: { zones: true },
        });
        result.storageLocations.created++;
        changed.locations.push(target.storageLocationId);
        changed.locationsCreated.push(target.storageLocationId);
      }
      locById.set(target.storageLocationId, target);
      locByName.set(fold(target.name), target);
      if (loc.storageLocationId) locIdMap.set(loc.storageLocationId, target.storageLocationId);

      const zones = await tx.storageZone.findMany({ where: { storageLocationId: target.storageLocationId } });
      for (const z of loc.zones) {
        const zMatch = zones.find((sz) => z.zoneId && sz.zoneId === z.zoneId)
          ?? zones.find((sz) => fold(sz.name) === fold(z.name));
        if (zMatch) {
          if (pushedIsNewer(z.updatedAt, zMatch.updatedAt)) {
            await tx.storageZone.update({
              where: { zoneId: zMatch.zoneId },
              data: { name: z.name, description: z.description, updatedAt: z.updatedAt },
            });
            result.zones.updated++;
          } else {
            result.zones.kept++;
          }
          if (z.zoneId) zoneIdMap.set(z.zoneId, zMatch.zoneId);
        } else {
          // A zone id held by a zone of another location cannot be reused.
          const idFree = z.zoneId && !(await tx.storageZone.findUnique({ where: { zoneId: z.zoneId } }));
          const created = await tx.storageZone.create({
            data: {
              ...(idFree && { zoneId: z.zoneId }),
              storageLocationId: target.storageLocationId,
              name: z.name, description: z.description,
              ...(z.createdAt && { createdAt: z.createdAt }),
              ...(z.updatedAt && { updatedAt: z.updatedAt }),
            },
          });
          zones.push(created);
          if (z.zoneId) zoneIdMap.set(z.zoneId, created.zoneId);
          result.zones.created++;
        }
      }
    }

    // ── Spools ──
    const serverSpools = await tx.spool.findMany({
      select: { spoolId: true, nfcTagId: true, optInstanceUuid: true, updatedAt: true },
    });
    const spIndex = { byId: new Map(), byNfc: new Map(), byOpt: new Map() };
    const indexSpool = (s) => {
      spIndex.byId.set(s.spoolId, s);
      if (s.nfcTagId) spIndex.byNfc.set(s.nfcTagId, s);
      if (s.optInstanceUuid) spIndex.byOpt.set(s.optInstanceUuid, s);
    };
    serverSpools.forEach(indexSpool);
    const taken = new Set();

    for (const sp of spools) {
      const label = sp.nfcTagId ? `spool with tag ${sp.nfcTagId}` : `spool ${sp.spoolId ?? '(no id)'}`;
      const filamentTypeId = typeIdMap.get(sp.filamentTypeId);
      const match = matchSpool(sp, spIndex, taken);
      const tag = sp.nfcTagId;
      let optInstanceUuid = resolveInstanceUuid(sp.optInstanceUuid, tag);
      let nfcTagId = tag;
      let nfcTagFormat = resolveTagFormat(sp.nfcTagFormat, tag, sp.optInstanceUuid);
      // A tag another server spool holds stays with that spool.
      const otherHolds = (uid, opt) => {
        const self = match?.spool.spoolId;
        const a = uid ? spIndex.byNfc.get(uid) : null;
        const b = opt ? spIndex.byOpt.get(opt) : null;
        return (a && a.spoolId !== self) || (b && b.spoolId !== self);
      };
      if ((nfcTagId || optInstanceUuid) && otherHolds(nfcTagId, optInstanceUuid)) {
        result.warnings.push(`The tag of the ${label} is on another spool on the server; it was left there.`);
        nfcTagId = null;
        optInstanceUuid = null;
        nfcTagFormat = null;
      }

      const fields = {
        filamentTypeId,
        initialWeight_g: sp.initialWeight_g,
        currentWeight_g: sp.currentWeight_g,
        coreWeight_g: sp.coreWeight_g,
        orderStatus: sp.orderStatus,
        status: sp.status,
        notes: sp.notes,
        archivedAt: sp.archivedAt,
        archiveReason: sp.archivedAt ? sp.archiveReason : null,
        archiveNote: sp.archivedAt ? sp.archiveNote : null,
      };

      let serverId;
      let pushedWins;
      if (match) {
        serverId = match.spool.spoolId;
        taken.add(serverId);
        pushedWins = pushedIsNewer(sp.updatedAt, match.spool.updatedAt);
        if (pushedWins) {
          const data = { ...fields, updatedAt: sp.updatedAt };
          // A pushed spool without a tag does not take the server's away when
          // they matched by that tag; one with a tag sets it.
          if (nfcTagId || optInstanceUuid) Object.assign(data, { nfcTagId, optInstanceUuid, nfcTagFormat });
          const updated = await tx.spool.update({
            where: { spoolId: serverId },
            data,
            select: { spoolId: true, nfcTagId: true, optInstanceUuid: true, updatedAt: true },
          });
          indexSpool(updated);
          result.spools.updated++;
          changed.spools.push(serverId);
        } else {
          result.spools.kept++;
        }
      } else {
        const created = await tx.spool.create({
          data: {
            ...fields,
            ...(sp.spoolId && { spoolId: sp.spoolId }),
            nfcTagId, optInstanceUuid, nfcTagFormat,
            ...(sp.dateAdded && { dateAdded: sp.dateAdded }),
            ...(sp.createdAt && { createdAt: sp.createdAt }),
            ...(sp.updatedAt && { updatedAt: sp.updatedAt }),
          },
          select: { spoolId: true, nfcTagId: true, optInstanceUuid: true, updatedAt: true },
        });
        indexSpool(created);
        taken.add(created.spoolId);
        serverId = created.spoolId;
        pushedWins = true;
        result.spools.created++;
        changed.spoolsCreated.push(serverId);
      }

      // Where it is stored follows the side that won.
      if (pushedWins) {
        const locId = sp.location ? locIdMap.get(sp.location.storageLocationId) : null;
        const zoneId = sp.location?.zoneId ? zoneIdMap.get(sp.location.zoneId) ?? null : null;
        await tx.storageLocationSpool.deleteMany({ where: { spoolId: serverId } });
        if (locId) await tx.storageLocationSpool.create({ data: { storageLocationId: locId, spoolId: serverId, zoneId } });
      }

      // Weight readings are merged whichever side won.
      const existing = await tx.weightHistory.findMany({
        where: { spoolId: serverId },
        select: { id: true, weight_g: true, recordedAt: true },
      });
      const fresh = newReadings(sp.history, existing);
      if (fresh.length) {
        // An id held by another spool's reading is not reused.
        const ids = fresh.map((r) => r.id).filter(Boolean);
        const used = ids.length
          ? new Set((await tx.weightHistory.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((r) => r.id))
          : new Set();
        await tx.weightHistory.createMany({
          data: fresh.map((r) => ({
            ...(r.id && !used.has(r.id) && { id: r.id }),
            spoolId: serverId,
            weight_g: Number(r.weight_g),
            source: r.source,
            recordedAt: r.recordedAt,
          })),
        });
        result.readingsAdded += fresh.length;
      }
    }
  }, { timeout: 120_000, maxWait: 10_000 });

  // Tell the clients once the push has landed. They merge what an event
  // carries into their lists, so each event carries the whole record.
  const io = getIO();
  if (io) {
    const [types, locations, spoolsCreated, spoolsUpdated] = await Promise.all([
      prisma.filamentType.findMany({ where: { filamentTypeId: { in: changed.types } } }),
      prisma.storageLocation.findMany({ where: { storageLocationId: { in: changed.locations } }, include: LOCATION_INCLUDE }),
      prisma.spool.findMany({ where: { spoolId: { in: changed.spoolsCreated } }, include: SPOOL_INCLUDE }),
      prisma.spool.findMany({ where: { spoolId: { in: changed.spools } }, include: SPOOL_INCLUDE }),
    ]);
    const createdTypes = new Set(changed.typesCreated);
    const createdLocations = new Set(changed.locationsCreated);
    for (const t of types) io.emit(createdTypes.has(t.filamentTypeId) ? 'filamentType:created' : 'filamentType:updated', t);
    for (const l of locations) {
      io.emit(createdLocations.has(l.storageLocationId) ? 'storageLocation:created' : 'storageLocation:updated', l);
    }
    for (const s of spoolsCreated) io.emit('spool:created', s);
    for (const s of spoolsUpdated) io.emit('spool:updated', s);
  }
  if (changed.spools.length || changed.spoolsCreated.length) notifyConnectSync();

  return result;
}
