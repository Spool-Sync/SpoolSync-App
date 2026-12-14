import prisma from '../db.js';
import { getIO } from '../websocket/index.js';
import { notifyConnectSync } from '../websocket/connectSyncHub.js';
import { notifyCatalogChanged } from './connectServerService.js';
import { resolveInstanceUuid, resolveTagFormat, normalizeUuid, deriveInstanceUuid } from '../utils/openPrintTagUuid.js';
import logger from '../middleware/logger.js';

// Fire-and-forget nudge to connected printers that the catalog structure changed
// so they refresh their on-USB cache. The firmware's version check gates any
// actual re-download, so over-calling is harmless.
function pingCatalog() {
  notifyCatalogChanged().catch(() => {});
}

const spoolInclude = {
  filamentType: true,
  spoolHolder: {
    select: {
      spoolHolderId: true,
      name: true,
      currentWeight_g: true,
      attachedPrinterId: true,
      attachedPrinter: { select: { printerId: true, name: true, status: true } },
    },
  },
  storageLocations: { include: { storageLocation: true } },
};

export async function create(data) {
  // Strip form-only fields that don't belong on the Spool model
  const { filamentTypeData, reorderThreshold, storageLocationId, filamentTypeSpoolWeight_g, filamentTypeReorderThreshold_g, ...spoolData } = data;

  let { filamentTypeId } = spoolData;

  // If no DB record yet (OFDB live data), find or create the filament type
  if (!filamentTypeId && filamentTypeData) {
    const existing = await prisma.filamentType.findFirst({
      where: {
        brand: filamentTypeData.brand,
        name: filamentTypeData.name,
        material: filamentTypeData.material,
        color: filamentTypeData.color ?? null,
      },
    });
    if (existing) {
      filamentTypeId = existing.filamentTypeId;
      const ftUpdates = {};
      if (filamentTypeData.spoolWeight_g !== undefined) ftUpdates.spoolWeight_g = filamentTypeData.spoolWeight_g;
      if (filamentTypeReorderThreshold_g !== undefined) ftUpdates.reorderThreshold_g = filamentTypeReorderThreshold_g;
      if (Object.keys(ftUpdates).length) {
        await prisma.filamentType.update({ where: { filamentTypeId }, data: ftUpdates });
      }
    } else {
      filamentTypeId = (
        await prisma.filamentType.create({
          data: {
            brand: filamentTypeData.brand,
            name: filamentTypeData.name,
            material: filamentTypeData.material,
            color: filamentTypeData.color ?? null,
            colorHex: filamentTypeData.colorHex ?? null,
            diameter_mm: filamentTypeData.diameter_mm ?? 1.75,
            density_g_cm3: filamentTypeData.density_g_cm3 ?? null,
            spoolWeight_g: filamentTypeData.spoolWeight_g ?? 200,
            reorderThreshold_g: filamentTypeReorderThreshold_g ?? null,
            custom: filamentTypeData.custom ?? false,
          },
        })
      ).filamentTypeId;
    }
  }

  // Neither a filament type nor the data to make one: say so, instead of
  // failing on the foreign key.
  if (!filamentTypeId) {
    const err = new Error('A spool needs a filament type: send filamentTypeId or filamentTypeData');
    err.status = 400;
    throw err;
  }

  const spool = await prisma.spool.create({
    data: {
      ...spoolData,
      filamentTypeId,
      nfcTagId: spoolData.nfcTagId?.toLowerCase() || null,
      optInstanceUuid: resolveInstanceUuid(spoolData.optInstanceUuid, spoolData.nfcTagId),
      nfcTagFormat: resolveTagFormat(spoolData.nfcTagFormat, spoolData.nfcTagId, spoolData.optInstanceUuid),
      currentWeight_g: spoolData.currentWeight_g ?? spoolData.initialWeight_g,
    },
    include: spoolInclude,
  });

  // Log initial weight to history
  await prisma.weightHistory.create({
    data: { spoolId: spool.spoolId, weight_g: spool.currentWeight_g, source: 'manual' },
  });

  pingCatalog(); // new spool → catalog grew

  if (storageLocationId) {
    await prisma.storageLocationSpool.create({
      data: { storageLocationId, spoolId: spool.spoolId },
    });
    const full = await getById(spool.spoolId);
    getIO()?.emit('spool:created', full);
    return full;
  }
  getIO()?.emit('spool:created', spool);
  return spool;
}

function hexToHue(hex) {
  if (!hex || hex.length < 7) return 361;
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  if (d < 0.001) return 361; // achromatic — sort to end
  let h;
  if (max === r) h = ((g - b) / d % 6) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return h < 0 ? h + 360 : h;
}

export async function list({ locationId, printerId, orderStatus, search, material, color, includeSpent, archived, filamentTypeId, page, pageSize, sortBy, sortOrder, groupBy } = {}) {
  const pg = parseInt(page) || 1;
  const ps = Math.min(parseInt(pageSize) || 25, 200);

  const orderByDir = sortOrder === 'asc' ? 'asc' : 'desc';

  const filamentTypeFilter = {
    ...(material && { material }),
    ...(color && { color }),
  };

  const where = {
    ...(printerId && { spoolHolder: { attachedPrinterId: printerId } }),
    ...(includeSpent !== 'true' && includeSpent !== true && { status: { not: 'SPENT' } }),
    ...(orderStatus && { orderStatus }),
    // archived: 'true' lists only archived spools, 'false' leaves them out,
    // absent lists both (what callers got before archiving existed).
    ...((archived === 'true' || archived === true) && { archivedAt: { not: null } }),
    ...((archived === 'false' || archived === false) && { archivedAt: null }),
    ...(filamentTypeId && { filamentTypeId }),
    ...(locationId && { storageLocations: { some: { storageLocationId: locationId } } }),
    ...(Object.keys(filamentTypeFilter).length && { filamentType: filamentTypeFilter }),
    ...(search && {
      OR: [
        { filamentType: { brand: { contains: search, mode: 'insensitive' } } },
        { filamentType: { name: { contains: search, mode: 'insensitive' } } },
        { filamentType: { material: { contains: search, mode: 'insensitive' } } },
        { filamentType: { color: { contains: search, mode: 'insensitive' } } },
        { nfcTagId: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
      ],
    }),
  };

  // Hue sort: compute hue from colorHex in application layer
  if (sortBy === 'hue') {
    const allItems = await prisma.spool.findMany({ where, include: spoolInclude });
    allItems.sort((a, b) => {
      if (groupBy === 'material') {
        const mc = (a.filamentType?.material ?? '').localeCompare(b.filamentType?.material ?? '');
        if (mc !== 0) return mc;
      }
      if (groupBy === 'brand') {
        const bc = (a.filamentType?.brand ?? '').localeCompare(b.filamentType?.brand ?? '');
        if (bc !== 0) return bc;
      }
      const hA = hexToHue(a.filamentType?.colorHex);
      const hB = hexToHue(b.filamentType?.colorHex);
      return orderByDir === 'asc' ? hA - hB : hB - hA;
    });
    return { items: allItems.slice((pg - 1) * ps, pg * ps), total: allItems.length, page: pg, pageSize: ps };
  }

  // Prisma-based sorts
  // Each sort is a list of keys; spoolId at the end keeps paging stable when
  // many rows tie (same material, same order status, no NFC tag…).
  const prismaSort = {
    weight:      [{ currentWeight_g: orderByDir }],
    createdAt:   [{ createdAt: orderByDir }],
    brand:       [{ filamentType: { brand: orderByDir } }, { filamentType: { name: orderByDir } }],
    material:    [{ filamentType: { material: orderByDir } }],
    orderStatus: [{ orderStatus: orderByDir }],
    // The NFC column shows the tag format, so sort by it; untagged spools last.
    nfcTagId:    [{ nfcTagFormat: { sort: orderByDir, nulls: 'last' } }, { nfcTagId: { sort: orderByDir, nulls: 'last' } }],
  };
  const primaryOrder = prismaSort[sortBy] ?? prismaSort.createdAt;
  const groupPrimarySort =
    groupBy === 'material' && sortBy !== 'material' ? { filamentType: { material: 'asc' } } :
    groupBy === 'brand'    && sortBy !== 'brand'    ? { filamentType: { brand: 'asc' } } :
    null;
  const orderBy = [...(groupPrimarySort ? [groupPrimarySort] : []), ...primaryOrder, { spoolId: 'asc' }];

  const [items, total] = await Promise.all([
    prisma.spool.findMany({ where, include: spoolInclude, orderBy, skip: (pg - 1) * ps, take: ps }),
    prisma.spool.count({ where }),
  ]);

  return { items, total, page: pg, pageSize: ps };
}

export async function listFilters({ material, color, locationId, includeSpent } = {}) {
  const spentFilter = (includeSpent === 'true' || includeSpent === true) ? {} : { status: { not: 'SPENT' } };

  // For each dimension, query what's available given the OTHER two active filters.
  const spoolsForMaterials = {
    ...spentFilter,
    ...(color && { filamentType: { color } }),
    ...(locationId && { storageLocations: { some: { storageLocationId: locationId } } }),
  };
  const spoolsForColors = {
    ...spentFilter,
    ...(material && { filamentType: { material } }),
    ...(locationId && { storageLocations: { some: { storageLocationId: locationId } } }),
  };
  const spoolsForLocations = {
    ...spentFilter,
    ...((material || color) && { filamentType: { ...(material && { material }), ...(color && { color }) } }),
  };

  const [materialRows, colorRows, locations] = await Promise.all([
    prisma.filamentType.findMany({
      where: { spools: { some: spoolsForMaterials } },
      select: { material: true },
      orderBy: { material: 'asc' },
    }),
    prisma.filamentType.findMany({
      where: { color: { not: null }, spools: { some: spoolsForColors } },
      select: { color: true, colorHex: true },
      orderBy: [{ color: 'asc' }, { colorHex: 'asc' }],
    }),
    prisma.storageLocation.findMany({
      where: { spools: { some: { spool: spoolsForLocations } } },
      select: { storageLocationId: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);

  // Deduplicate in JS — Prisma 5.22 rejects distinct+select without the primary key
  const seenMaterials = new Set();
  const materials = materialRows
    .filter(r => !seenMaterials.has(r.material) && seenMaterials.add(r.material))
    .map(r => r.material);

  const seenColors = new Set();
  const colors = colorRows.filter(c => !seenColors.has(c.color) && seenColors.add(c.color));

  return {
    materials,
    colors,
    locations: locations.map(l => ({ storageLocationId: l.storageLocationId, name: l.name })),
  };
}

export async function getById(spoolId) {
  return prisma.spool.findUniqueOrThrow({ where: { spoolId }, include: spoolInclude });
}

export async function findByNfcTag(nfcTagId) {
  return prisma.spool.findUnique({ where: { nfcTagId }, include: spoolInclude });
}

/** The spool with this OpenPrintTag instance_uuid, as a Prusa printer reports it, or null. */
export async function findByOptInstanceUuid(uuid) {
  const optInstanceUuid = normalizeUuid(uuid);
  if (!optInstanceUuid) return null;
  return prisma.spool.findUnique({ where: { optInstanceUuid }, include: spoolInclude });
}

/**
 * Fill optInstanceUuid for spools that have a chip UID but no instance_uuid
 * yet, such as those added before the column existed. A tag that carries an
 * explicit instance_uuid gets it only on its next ingest or link.
 */
export async function backfillOptInstanceUuids() {
  const spools = await prisma.spool.findMany({
    where: { optInstanceUuid: null, nfcTagId: { not: null } },
    select: { spoolId: true, nfcTagId: true },
  });
  let filled = 0;
  for (const { spoolId, nfcTagId } of spools) {
    const optInstanceUuid = resolveInstanceUuid(null, nfcTagId);
    if (!optInstanceUuid) continue;
    try {
      await prisma.spool.update({ where: { spoolId }, data: { optInstanceUuid } });
      filled++;
    } catch (err) {
      // P2002: another spool already holds it (an explicit uuid that collides).
      logger.warn(`[spools] instance_uuid backfill skipped spool ${spoolId}: ${err.code ?? err.message}`);
    }
  }
  if (filled) logger.info(`[spools] backfilled the OpenPrintTag instance_uuid of ${filled} spool(s)`);

  // A tag whose instance_uuid is not the one derived from its UID carried its
  // own, so it holds OpenPrintTag data. Others stay unknown until rescanned.
  const unknown = await prisma.spool.findMany({
    where: { nfcTagFormat: null, nfcTagId: { not: null }, optInstanceUuid: { not: null } },
    select: { spoolId: true, nfcTagId: true, optInstanceUuid: true },
  });
  const optIds = unknown.filter((s) => s.optInstanceUuid !== deriveInstanceUuid(s.nfcTagId)).map((s) => s.spoolId);
  if (optIds.length) {
    await prisma.spool.updateMany({ where: { spoolId: { in: optIds } }, data: { nfcTagFormat: 'OPENPRINTTAG' } });
    logger.info(`[spools] marked ${optIds.length} spool tag(s) as OpenPrintTag`);
  }
  return filled;
}

export async function update(spoolId, data) {
  const {
    storageLocationId,
    filamentTypeData,
    reorderThreshold,
    filamentTypeSpoolWeight_g,
    filamentTypeReorderThreshold_g,
    ...spoolData
  } = data;

  // Track weight change before applying update
  const prevWeight = spoolData.currentWeight_g !== undefined
    ? (await prisma.spool.findUnique({ where: { spoolId }, select: { currentWeight_g: true } }))?.currentWeight_g
    : undefined;

  if ('nfcTagId' in spoolData) spoolData.nfcTagId = spoolData.nfcTagId?.toLowerCase() || null;
  // A new tag replaces the instance_uuid; an explicit one falls back to the UID.
  // The format follows the same rule, except that re-saving the same tag
  // (the edit form sends nfcTagId back unchanged) keeps the recorded format.
  if ('optInstanceUuid' in spoolData || 'nfcTagId' in spoolData || 'nfcTagFormat' in spoolData) {
    const current = await prisma.spool.findUnique({ where: { spoolId }, select: { nfcTagId: true, optInstanceUuid: true, nfcTagFormat: true } });
    const nfcTagId = 'nfcTagId' in spoolData ? spoolData.nfcTagId : current?.nfcTagId;
    const sameTag = nfcTagId && nfcTagId === current?.nfcTagId;
    const sentInstanceUuid = spoolData.optInstanceUuid; // as the client sent it
    if ('optInstanceUuid' in spoolData || 'nfcTagId' in spoolData) {
      spoolData.optInstanceUuid = sameTag && !normalizeUuid(spoolData.optInstanceUuid)
        ? current.optInstanceUuid
        : resolveInstanceUuid(spoolData.optInstanceUuid, nfcTagId);
    }
    spoolData.nfcTagFormat =
      resolveTagFormat(spoolData.nfcTagFormat, nfcTagId, sentInstanceUuid)
      ?? (sameTag ? current.nfcTagFormat : null);
  }
  // Unarchiving (archivedAt: null) clears the reason and the note with it.
  if ('archivedAt' in spoolData && !spoolData.archivedAt) {
    spoolData.archivedAt = null;
    spoolData.archiveReason = null;
    spoolData.archiveNote = null;
  }
  await prisma.spool.update({ where: { spoolId }, data: spoolData });

  // storageLocationId === undefined means "not touched"; null means "clear"
  if (storageLocationId !== undefined) {
    await prisma.storageLocationSpool.deleteMany({ where: { spoolId } });
    if (storageLocationId) {
      await prisma.storageLocationSpool.create({ data: { storageLocationId, spoolId } });
    }
  }

  // Persist filament-type-level fields if provided
  if (filamentTypeSpoolWeight_g !== undefined || filamentTypeReorderThreshold_g !== undefined) {
    const current = await prisma.spool.findUnique({ where: { spoolId }, select: { filamentTypeId: true } });
    if (current?.filamentTypeId) {
      await prisma.filamentType.update({
        where: { filamentTypeId: current.filamentTypeId },
        data: {
          ...(filamentTypeSpoolWeight_g !== undefined && { spoolWeight_g: filamentTypeSpoolWeight_g }),
          ...(filamentTypeReorderThreshold_g !== undefined && { reorderThreshold_g: filamentTypeReorderThreshold_g }),
        },
      });
    }
  }

  // Log manual weight change to history
  if (spoolData.currentWeight_g !== undefined && spoolData.currentWeight_g !== prevWeight) {
    await prisma.weightHistory.create({
      data: { spoolId, weight_g: spoolData.currentWeight_g, source: 'manual' },
    });
  }

  // Emit once after all DB changes so WS carries the complete, up-to-date record
  const final = await getById(spoolId);
  getIO()?.emit('spool:update', final);
  notifyConnectSync(); // its weight, status or archive state may be on a Connect tool
  pingCatalog(); // type/color/brand may have changed
  return final;
}

export async function remove(spoolId) {
  // Use a transaction to ensure both deletes happen or neither do.
  await prisma.$transaction([
    // First, delete all links in the join table for this spool
    prisma.storageLocationSpool.deleteMany({ where: { spoolId } }),
    // Then, delete the spool itself
    prisma.spool.delete({ where: { spoolId } }),
  ]);
  getIO()?.emit('spool:deleted', { spoolId });
  notifyConnectSync(); // a module tool that held it has to let go
  pingCatalog(); // spool removed → catalog shrank
}

export async function associateLocation(spoolId, { storageLocationId, spoolHolderId, type }) {
  // type: 'storage' | 'holder'
  if (type === 'storage' && storageLocationId) {
    await prisma.storageLocationSpool.upsert({
      where: { storageLocationId_spoolId: { storageLocationId, spoolId } },
      update: {},
      create: { storageLocationId, spoolId },
    });
  }
  const spool = await getById(spoolId);
  getIO()?.emit('spool:updated', spool);
  return spool;
}

export async function updateWeight(spoolId, weight_g, source = 'scale') {
  const spool = await prisma.spool.update({
    where: { spoolId },
    data: { currentWeight_g: weight_g },
    include: spoolInclude,
  });

  // Log to weight history
  await prisma.weightHistory.create({ data: { spoolId, weight_g, source } });

  getIO()?.emit('spool:update', { spoolId, currentWeight_g: weight_g });
  // A weight the module itself wrote is no news to it; only a reading from
  // elsewhere (a scale, the UI) has to reach the printer's tool.
  if (source !== 'prusa-connect') notifyConnectSync();

  // Check reorder threshold (now on filamentType)
  const threshold = spool.filamentType?.reorderThreshold_g;
  if (threshold && weight_g <= threshold && spool.orderStatus === 'IN_STOCK') {
    await prisma.spool.update({ where: { spoolId }, data: { orderStatus: 'REORDER_NEEDED' } });
    getIO()?.emit('inventory:low_stock_alert', { spoolId, currentWeight_g: weight_g });
  }

  // Auto-mark as SPENT when filament is exhausted (weight ≤ spool shell weight)
  const spoolWeight = spool.filamentType?.spoolWeight_g ?? 200;
  const filamentRemaining = weight_g - spoolWeight;
  if (filamentRemaining <= 0 && spool.status === 'ACTIVE') {
    const spentSpool = await prisma.spool.update({
      where: { spoolId },
      data: { status: 'SPENT' },
      include: spoolInclude,
    });
    getIO()?.emit('spool:updated', spentSpool);
    if (source !== 'prusa-connect') notifyConnectSync();
    return spentSpool;
  }

  return spool;
}

/** Manually mark a spool as spent or active. */
export async function markSpent(spoolId, spent = true) {
  const spool = await prisma.spool.update({
    where: { spoolId },
    data: { status: spent ? 'SPENT' : 'ACTIVE' },
    include: spoolInclude,
  });
  getIO()?.emit('spool:updated', spool);
  notifyConnectSync();
  return spool;
}

/** Refill a spent spool: reset weight to full and reactivate. */
export async function refill(spoolId, { filamentTypeId, initialWeight_g } = {}) {
  const existing = await prisma.spool.findUniqueOrThrow({ where: { spoolId }, include: { filamentType: true } });
  const newFilamentTypeId = filamentTypeId ?? existing.filamentTypeId;
  const newInitialWeight = initialWeight_g ?? existing.initialWeight_g;

  const spool = await prisma.spool.update({
    where: { spoolId },
    data: {
      status: 'ACTIVE',
      filamentTypeId: newFilamentTypeId,
      initialWeight_g: newInitialWeight,
      currentWeight_g: newInitialWeight,
      printStartWeight_g: null,
    },
    include: spoolInclude,
  });

  await prisma.weightHistory.create({ data: { spoolId, weight_g: newInitialWeight, source: 'refill' } });
  getIO()?.emit('spool:updated', spool);
  notifyConnectSync();
  return spool;
}

export async function updateStatus(spoolId, orderStatus) {
  return update(spoolId, { orderStatus });
}

export async function setInitialWeight(spoolId, weight_g) {
  const spool = await prisma.spool.update({
    where: { spoolId },
    data: { initialWeight_g: weight_g, currentWeight_g: weight_g },
    include: spoolInclude,
  });
  await prisma.weightHistory.create({ data: { spoolId, weight_g, source: 'ingest' } });
  getIO()?.emit('spool:update', { spoolId, currentWeight_g: weight_g });
  notifyConnectSync();
  return spool;
}

export async function getHistory(spoolId, days = 90) {
  const since = new Date();
  since.setDate(since.getDate() - days);
  return prisma.weightHistory.findMany({
    where: { spoolId, recordedAt: { gte: since } },
    orderBy: { recordedAt: 'asc' },
    select: { id: true, weight_g: true, source: true, recordedAt: true },
  });
}

// Returns daily total filament remaining (sum across all spools) for the last N days.
// Uses the latest WeightHistory reading per spool per day, then sums.
export async function getUsageTrend(days = 30) {
  const since = new Date();
  since.setDate(since.getDate() - days);

  // Get all history records within the window plus spool core weights
  const rows = await prisma.$queryRaw`
    SELECT
      DATE_TRUNC('day', wh."recordedAt") AS day,
      SUM(GREATEST(0, wh.weight_g - COALESCE(ft."spoolWeight_g", 200))) AS total_filament_g
    FROM weight_history wh
    JOIN spools s ON s."spoolId" = wh."spoolId"
    JOIN filament_types ft ON ft."filamentTypeId" = s."filamentTypeId"
    WHERE wh."recordedAt" >= ${since}
    GROUP BY DATE_TRUNC('day', wh."recordedAt")
    ORDER BY day ASC
  `;

  return rows.map(r => ({
    date: r.day.toISOString().slice(0, 10),
    total_g: Math.round(Number(r.total_filament_g)),
  }));
}

// Returns daily filament remaining per filament type for the last N days.
// Each entry has a label, colorHex, and a data array of { date, total_g }.
//
// A spool is weighed many times a day (a printer writes about once a gram), so
// each spool counts its last reading of the day only, and the type's point is
// the sum of those. Summing every reading counted one spool once per reading.
export async function getUsageTrendByType(days = 30) {
  const since = new Date();
  since.setDate(since.getDate() - days);

  const rows = await prisma.$queryRaw`
    WITH last_of_day AS (
      SELECT DISTINCT ON (wh."spoolId", DATE_TRUNC('day', wh."recordedAt"))
        wh."spoolId",
        DATE_TRUNC('day', wh."recordedAt") AS day,
        wh.weight_g
      FROM weight_history wh
      WHERE wh."recordedAt" >= ${since}
      ORDER BY wh."spoolId", DATE_TRUNC('day', wh."recordedAt"), wh."recordedAt" DESC
    )
    SELECT
      l.day,
      ft."filamentTypeId",
      ft.brand,
      ft.name,
      ft."colorHex",
      ft.color,
      SUM(GREATEST(0, l.weight_g - COALESCE(s."coreWeight_g", ft."spoolWeight_g", 200))) AS total_filament_g
    FROM last_of_day l
    JOIN spools s ON s."spoolId" = l."spoolId"
    JOIN filament_types ft ON ft."filamentTypeId" = s."filamentTypeId"
    GROUP BY l.day, ft."filamentTypeId", ft.brand, ft.name, ft."colorHex", ft.color
    ORDER BY ft."filamentTypeId", l.day ASC
  `;

  // Group flat rows into per-type series
  const seriesMap = {};
  for (const r of rows) {
    const id = r.filamentTypeId;
    if (!seriesMap[id]) {
      seriesMap[id] = {
        filamentTypeId: id,
        label: `${r.brand} ${r.name}${r.color ? ` (${r.color})` : ''}`,
        colorHex: r.colorHex || null,
        data: [],
      };
    }
    seriesMap[id].data.push({
      date: r.day.toISOString().slice(0, 10),
      total_g: Math.round(Number(r.total_filament_g)),
    });
  }

  return Object.values(seriesMap);
}

export async function linkNfcTag(spoolId, nfcTagId, optInstanceUuid = null, nfcTagFormat = null) {
  const tag = nfcTagId?.toLowerCase() || null;
  // Re-linking the same tag (e.g. after writing OpenPrintTag data onto it)
  // keeps its instance_uuid and, unless told otherwise, its format.
  const current = await prisma.spool.findUnique({ where: { spoolId }, select: { nfcTagId: true, optInstanceUuid: true, nfcTagFormat: true } });
  const sameTag = tag && tag === current?.nfcTagId;
  const spool = await prisma.spool.update({
    where: { spoolId },
    data: {
      nfcTagId: tag,
      optInstanceUuid: sameTag && !normalizeUuid(optInstanceUuid)
        ? current.optInstanceUuid
        : resolveInstanceUuid(optInstanceUuid, tag),
      nfcTagFormat: resolveTagFormat(nfcTagFormat, tag, optInstanceUuid) ?? (sameTag ? current.nfcTagFormat : null),
    },
    include: spoolInclude,
  });
  getIO()?.emit('spool:updated', spool);
  return spool;
}
