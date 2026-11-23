// Paged and keyed reads of filament types, for callers that cannot take the
// whole table: after an OpenPrintTag catalogue import it holds ~16,500 rows.
// GET /filament-types (every row, unpaged) is kept as it was for the web app.

import { PrismaClient } from '@prisma/client';

import { normalizeUuid } from '../utils/openPrintTagUuid.js';

const prisma = new PrismaClient();

export const MAX_LIMIT = 200;
const ORDERS = { name: 'name', brand: 'brand', material: 'material' };

const ids = (v) => (typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 500) : []);

/**
 * The Prisma query for one page. Pure, so the tests can hold it.
 *
 * search   name, brand or material contain it (case-insensitive)
 * brand    the brand is it (case-insensitive)
 * material the material is it (case-insensitive)
 * source   openprinttag (imported from the OpenPrintTag database: has an
 *          optMaterialUuid and is not custom; a custom type can carry the
 *          uuid of a tag the database does not hold yet) | custom |
 *          catalogue (not custom)
 * ids      only these filamentTypeIds (comma-separated)
 * exclude  not these filamentTypeIds (comma-separated)
 * orderBy  name | brand | material, then name; desc=true reverses
 * offset, limit (1..200, default 50)
 */
export function pageQuery(q = {}) {
  const and = [];
  const search = typeof q.search === 'string' ? q.search.trim() : '';
  if (search) {
    and.push({
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
        { material: { contains: search, mode: 'insensitive' } },
      ],
    });
  }
  if (q.brand) and.push({ brand: { equals: String(q.brand), mode: 'insensitive' } });
  if (q.material) and.push({ material: { equals: String(q.material), mode: 'insensitive' } });
  if (q.source === 'openprinttag') and.push({ optMaterialUuid: { not: null } }, { custom: false });
  if (q.source === 'custom') and.push({ custom: true });
  if (q.source === 'catalogue') and.push({ custom: false });
  const only = ids(q.ids);
  if (only.length) and.push({ filamentTypeId: { in: only } });
  const not = ids(q.exclude);
  if (not.length) and.push({ filamentTypeId: { notIn: not } });

  const dir = q.desc === 'true' || q.desc === true ? 'desc' : 'asc';
  const key = ORDERS[q.orderBy] ?? 'name';
  const orderBy = key === 'name' ? [{ name: dir }, { brand: dir }] : [{ [key]: dir }, { name: dir }];

  const limit = Math.min(Math.max(parseInt(q.limit, 10) || 50, 1), MAX_LIMIT);
  const offset = Math.max(parseInt(q.offset, 10) || 0, 0);

  return { where: and.length ? { AND: and } : {}, orderBy, skip: offset, take: limit, offset, limit };
}

/** One page: { items, total, offset, limit }. */
export async function page(q, db = prisma) {
  const { where, orderBy, skip, take, offset, limit } = pageQuery(q);
  const [items, total] = await Promise.all([
    db.filamentType.findMany({ where, orderBy, skip, take }),
    db.filamentType.count({ where }),
  ]);
  return { items, total, offset, limit };
}

/** The filament type with this OpenPrintTag material uuid, or null. */
export async function byOptMaterialUuid(uuid, db = prisma) {
  const id = normalizeUuid(uuid);
  if (!id) return null;
  return db.filamentType.findUnique({ where: { optMaterialUuid: id } });
}

/** Every distinct material (PLA, PETG, ...), sorted. */
export async function kinds(db = prisma) {
  const rows = await db.filamentType.findMany({ distinct: ['material'], select: { material: true }, orderBy: { material: 'asc' } });
  return rows.map((r) => r.material).filter(Boolean);
}
