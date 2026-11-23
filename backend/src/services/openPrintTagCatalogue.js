// Imports the OpenPrintTag material database into filament types.
//
// The database is a git repository of YAML files
// (https://github.com/OpenPrintTag/openprinttag-database, MIT). Its ZIP holds
// data/brands, data/materials, data/material-packages and
// data/material-containers. Each material becomes one filament type, keyed by
// its OpenPrintTag material uuid (optMaterialUuid), so a second import updates
// what the first made and never touches a custom type.
//
// The reading mirrors the Prusa Connect Materials extension
// (extensions/materials/internal/opt), uuids derived as the OpenPrintTag
// spec's section 3.2.1 says.

import AdmZip from 'adm-zip';
import { parse as parseYaml } from 'yaml';
import { PrismaClient } from '@prisma/client';

import logger from '../middleware/logger.js';
import { uuid5, normalizeUuid } from '../utils/openPrintTagUuid.js';

export const DEFAULT_URL =
  'https://github.com/OpenPrintTag/openprinttag-database/archive/refs/heads/main.zip';

// Bounds on what is read of somebody else's file.
const MAX_ZIP_BYTES = 64 << 20;
const MAX_ENTRIES = 50_000;
const MAX_FILE_BYTES = 1 << 20;
const MAX_TOTAL_BYTES = 64 << 20;

const prisma = new PrismaClient();

const BRAND_NS = '5269dfb7-1559-440a-85be-aba5f3eff2d2';
const MATERIAL_NS = '616fc86d-7d99-4953-96c7-46d2836b9be9';

const FOLDERS = new Set(['brands', 'materials', 'material-packages', 'material-containers']);

/** The top directory of a GitHub archive: the one holding data/manifest.yaml. */
function topOf(names) {
  for (const n of names) {
    const m = /^([^/]+\/)data\/manifest\.yaml$/.exec(n);
    if (m) return m[1];
  }
  for (const n of names) if (n === 'data/manifest.yaml') return '';
  return null;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v) => (Number.isInteger(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** #rrggbb from an OpenPrintTag color_rgba (#rrggbbaa or #rrggbb), or null. */
export function hexOf(rgba) {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(str(rgba));
  return m ? `#${m[1].toLowerCase()}` : null;
}

/**
 * Reads the database ZIP into plain rows. Pure: no database, no network.
 * @param {Buffer} zipBytes
 * @returns {{ brands: object[], materials: object[], skipped: number }}
 */
/** Files parsed between two yields to the event loop. */
const YIELD_EVERY = 200;

export async function readCatalogue(zipBytes) {
  if (zipBytes.length > MAX_ZIP_BYTES) throw new Error('the catalogue is larger than 64 MiB');
  const zip = new AdmZip(zipBytes);
  const entries = zip.getEntries();
  if (entries.length > MAX_ENTRIES) throw new Error('the catalogue holds too many files');

  const top = topOf(entries.map((e) => e.entryName));
  if (top === null) throw new Error('the ZIP has no data/manifest.yaml: not the OpenPrintTag database');

  const brands = [];
  const materials = [];
  const packages = [];
  const containers = [];
  let skipped = 0;
  let total = 0;

  let seen = 0;
  for (const e of entries) {
    // 16 000 YAML files parsed in one go held every request for seconds, so
    // a request in the meantime timed out. Each batch lets them through.
    if (++seen % YIELD_EVERY === 0) await new Promise((resolve) => setImmediate(resolve));
    if (e.isDirectory || !e.entryName.startsWith(`${top}data/`) || !e.entryName.endsWith('.yaml')) continue;
    const rest = e.entryName.slice(`${top}data/`.length);
    const folder = rest.split('/')[0];
    if (!FOLDERS.has(folder)) continue;
    if (e.header.size > MAX_FILE_BYTES) { skipped++; continue; }
    total += e.header.size;
    if (total > MAX_TOTAL_BYTES) throw new Error('the catalogue unpacks to more than 64 MiB');

    let y;
    try {
      y = parseYaml(e.getData().toString('utf8'));
    } catch {
      skipped++;
      continue;
    }
    if (!y || typeof y !== 'object') { skipped++; continue; }

    if (folder === 'brands') {
      brands.push({ uuid: str(y.uuid), slug: str(y.slug), name: str(y.name) });
    } else if (folder === 'materials') {
      const p = y.properties ?? {};
      // Resin (class SLA) is no filament: SpoolSync holds spools.
      if (str(y.class) && str(y.class) !== 'FFF') continue;
      materials.push({
        uuid: str(y.uuid), slug: str(y.slug), brandSlug: str(y.brand?.slug), name: str(y.name),
        type: str(y.type), abbreviation: str(y.abbreviation), color: hexOf(y.primary_color?.color_rgba),
        density: num(p.density),
        minPrintTemp: int(p.min_print_temperature), maxPrintTemp: int(p.max_print_temperature),
        minBedTemp: int(p.min_bed_temperature), maxBedTemp: int(p.max_bed_temperature),
      });
    } else if (folder === 'material-packages') {
      packages.push({
        materialSlug: str(y.material?.slug), containerSlug: str(y.container?.slug),
        netWeight: num(y.nominal_netto_full_weight), diameterUm: int(y.filament_diameter),
      });
    } else {
      containers.push({ slug: str(y.slug), emptyWeight: num(y.empty_weight) });
    }
  }

  // Brand uuid: the file's own, else derived from its name.
  const brandBySlug = new Map();
  for (const b of brands) {
    const id = normalizeUuid(b.uuid) ?? (b.name ? uuid5(BRAND_NS, Buffer.from(b.name, 'utf8')) : null);
    if (!id) { skipped++; continue; }
    b.uuid = id;
    brandBySlug.set(b.slug, b);
  }

  const containerBySlug = new Map(containers.map((c) => [c.slug, c]));
  const packageByMaterial = new Map();
  for (const p of packages) if (p.materialSlug && !packageByMaterial.has(p.materialSlug)) packageByMaterial.set(p.materialSlug, p);

  const out = [];
  for (const m of materials) {
    const brand = brandBySlug.get(m.brandSlug);
    let id = normalizeUuid(m.uuid);
    if (!id && brand && m.name) {
      id = uuid5(MATERIAL_NS, Buffer.concat([uuidBytes(brand.uuid), Buffer.from(m.name, 'utf8')]));
    }
    if (!id || !m.name) { skipped++; continue; }
    const pkg = packageByMaterial.get(m.slug);
    const container = pkg ? containerBySlug.get(pkg.containerSlug) : undefined;
    out.push({
      optMaterialUuid: id,
      brand: brand?.name || m.brandSlug || 'Unknown',
      name: m.name,
      material: m.abbreviation || m.type || 'Other',
      colorHex: m.color,
      density_g_cm3: m.density,
      diameter_mm: pkg?.diameterUm ? pkg.diameterUm / 1000 : 1.75,
      spoolWeight_g: container?.emptyWeight ?? null,
      netWeight_g: pkg?.netWeight ?? null,
      nozzleTempMin: m.minPrintTemp, nozzleTempMax: m.maxPrintTemp,
      bedTempMin: m.minBedTemp, bedTempMax: m.maxBedTemp,
    });
  }

  if (!brandBySlug.size || !out.length) throw new Error('the catalogue holds no brands or materials');
  return { materials: out, skipped };
}

function uuidBytes(u) {
  return Buffer.from(u.replace(/-/g, ''), 'hex');
}

// The last run, for GET. One run at a time per process.
let state = { state: 'idle', started_at: null, finished_at: null, imported: 0, updated: 0, skipped: 0, error: null };

export function status() {
  return { ...state };
}

/** Rows written per batch: one createMany, or one transaction of updates. */
const BATCH = 500;

/**
 * Upserts the rows by optMaterialUuid. Exported for the tests' fake prisma.
 *
 * The uuids SpoolSync holds are read once; new rows go in with createMany and
 * the rest are updated in transactions of BATCH. Row by row it took two round
 * trips per material, about 35 minutes for the catalogue against a remote
 * database. A type made from a tag before the catalogue held its material
 * carries the uuid already, so it is updated into the real one here.
 */
export async function upsertMaterials(rows, db = prisma) {
  const held = new Set(
    (await db.filamentType.findMany({ where: { optMaterialUuid: { not: null } }, select: { optMaterialUuid: true } }))
      .map((r) => r.optMaterialUuid),
  );
  const fresh = [];
  const known = [];
  for (const r of rows) {
    const { spoolWeight_g, ...fields } = r;
    const data = { ...fields, ...(spoolWeight_g != null && { spoolWeight_g }), custom: false };
    (held.has(r.optMaterialUuid) ? known : fresh).push(data);
    held.add(r.optMaterialUuid);
  }
  for (let i = 0; i < fresh.length; i += BATCH) {
    await db.filamentType.createMany({ data: fresh.slice(i, i + BATCH), skipDuplicates: true });
  }
  for (let i = 0; i < known.length; i += BATCH) {
    await db.$transaction(known.slice(i, i + BATCH).map((data) =>
      db.filamentType.update({ where: { optMaterialUuid: data.optMaterialUuid }, data })));
  }
  return { imported: fresh.length, updated: known.length };
}

/**
 * Starts an import in the background and answers at once with the running
 * state. A second call while one runs answers the running one.
 */
export function start({ url = process.env.OPT_CATALOGUE_URL || DEFAULT_URL, fetchImpl = fetch } = {}) {
  if (state.state === 'running') return status();
  state = { state: 'running', started_at: new Date().toISOString(), finished_at: null, imported: 0, updated: 0, skipped: 0, error: null };

  (async () => {
    try {
      if (!/^https:\/\//.test(url)) throw new Error('the catalogue address must be https');
      const res = await fetchImpl(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`the catalogue download answered ${res.status}`);
      const declared = Number(res.headers.get('content-length') || 0);
      if (declared > MAX_ZIP_BYTES) throw new Error('the catalogue is larger than 64 MiB');
      // The bytes and the unpacked ZIP go out of scope before the writes, so
      // they can be collected while the 16 000 rows are upserted.
      const { materials, skipped } = await readCatalogue(Buffer.from(await res.arrayBuffer()));
      const { imported, updated } = await upsertMaterials(materials);
      state = { ...state, state: 'idle', finished_at: new Date().toISOString(), imported, updated, skipped };
      logger.info(`[openprinttag] catalogue imported: ${imported} new, ${updated} updated, ${skipped} skipped`);
    } catch (err) {
      state = { ...state, state: 'failed', finished_at: new Date().toISOString(), error: err.message };
      logger.warn(`[openprinttag] catalogue import failed: ${err.message}`);
    }
  })();

  return status();
}
