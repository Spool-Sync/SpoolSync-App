// Seeds a demo inventory for the App Review instance (appreview.spool-sync.com).
//
// Not part of the normal seed: `npm run db:seed` only creates the system roles
// and the first administrator. This script adds a realistic inventory on top —
// filament types, spools with weight history, storage locations and zones,
// orders — so an App Store reviewer sees a populated app instead of an empty
// one.
//
// Safe to re-run: every row has a fixed id and is upserted, and the reviewer
// account is looked up by email.
//
//   DATABASE_URL=postgresql://... node prisma/seed-demo.js
//
// In the cluster (see docs or the deploys notes):
//
//   kubectl -n spoolsync-appreview cp prisma/seed-demo.js \
//     deploy/spoolsync-appreview-backend:/app/prisma/seed-demo.js
//   kubectl -n spoolsync-appreview exec deploy/spoolsync-appreview-backend \
//     -- node prisma/seed-demo.js

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/** A valid v4-shaped uuid, so the ids are stable across runs. */
const id = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
const daysAhead = (n) => new Date(Date.now() + n * 24 * 60 * 60 * 1000);

const locations = [
  { storageLocationId: id(1), name: 'Dry cabinet', type: 'DRYER', description: 'Sealed cabinet with silica, ~20 % RH' },
  { storageLocationId: id(2), name: 'Workshop shelf', type: 'OPEN_SHELF', description: 'Next to the printers' },
  { storageLocationId: id(3), name: 'Long-term storage', type: 'LONG_TERM_STORAGE', description: 'Vacuum bags in the loft' },
];

const zones = [
  { zoneId: id(11), storageLocationId: id(1), name: 'Shelf 1' },
  { zoneId: id(12), storageLocationId: id(1), name: 'Shelf 2' },
  { zoneId: id(13), storageLocationId: id(2), name: 'Top shelf' },
];

const filamentTypes = [
  {
    filamentTypeId: id(21), brand: 'Prusament', name: 'PETG Jet Black', material: 'PETG',
    color: 'Jet Black', colorHex: '#000000', density_g_cm3: 1.27, spoolWeight_g: 200,
    netWeight_g: 1000, nozzleTempMin: 230, nozzleTempMax: 240, bedTempMin: 80, bedTempMax: 90,
    reorderThreshold_g: 250,
  },
  {
    filamentTypeId: id(22), brand: 'Prusament', name: 'PLA Galaxy Silver', material: 'PLA',
    color: 'Galaxy Silver', colorHex: '#b8b8b8', density_g_cm3: 1.24, spoolWeight_g: 200,
    netWeight_g: 1000, nozzleTempMin: 215, nozzleTempMax: 230, bedTempMin: 60, bedTempMax: 60,
    reorderThreshold_g: 200,
  },
  {
    filamentTypeId: id(23), brand: 'Polymaker', name: 'PolyTerra PLA', material: 'PLA',
    color: 'Cotton White', colorHex: '#f2f0e6', density_g_cm3: 1.24, spoolWeight_g: 200,
    netWeight_g: 1000, nozzleTempMin: 190, nozzleTempMax: 230, bedTempMin: 60, bedTempMax: 60,
    reorderThreshold_g: 200,
  },
  {
    filamentTypeId: id(24), brand: 'eSUN', name: 'ABS+', material: 'ABS',
    color: 'Natural', colorHex: '#efe9d8', density_g_cm3: 1.05, spoolWeight_g: 250,
    netWeight_g: 1000, nozzleTempMin: 230, nozzleTempMax: 250, bedTempMin: 90, bedTempMax: 100,
    reorderThreshold_g: 200,
  },
  {
    filamentTypeId: id(25), brand: 'Overture', name: 'TPU', material: 'TPU',
    color: 'Blue', colorHex: '#1f5fbf', density_g_cm3: 1.21, spoolWeight_g: 200,
    netWeight_g: 800, nozzleTempMin: 210, nozzleTempMax: 230, bedTempMin: 30, bedTempMax: 40,
  },
  {
    filamentTypeId: id(26), brand: 'Prusament', name: 'ASA Prusa Orange', material: 'ASA',
    color: 'Prusa Orange', colorHex: '#ff6600', density_g_cm3: 1.07, spoolWeight_g: 200,
    netWeight_g: 1000, nozzleTempMin: 240, nozzleTempMax: 260, bedTempMin: 95, bedTempMax: 105,
  },
  {
    filamentTypeId: id(27), brand: 'Fillamentum', name: 'Nylon FX256', material: 'PA',
    color: 'Grey', colorHex: '#9aa0a6', density_g_cm3: 1.14, spoolWeight_g: 250,
    netWeight_g: 750, nozzleTempMin: 250, nozzleTempMax: 270, bedTempMin: 70, bedTempMax: 80,
  },
];

// currentWeight_g is filament + core; a roll at its core weight is spent.
const spools = [
  { spoolId: id(31), filamentTypeId: id(21), initialWeight_g: 1200, currentWeight_g: 840, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'IN_STOCK', nfcTagId: '04:a3:2f:8b', nfcTagFormat: 'NFC',
    notes: 'Opened for the enclosure build.', dateAdded: daysAgo(48) },
  { spoolId: id(32), filamentTypeId: id(21), initialWeight_g: 1200, currentWeight_g: 320, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'REORDER_NEEDED', dateAdded: daysAgo(90) },
  { spoolId: id(33), filamentTypeId: id(22), initialWeight_g: 1200, currentWeight_g: 1020, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'IN_STOCK', dateAdded: daysAgo(21) },
  { spoolId: id(34), filamentTypeId: id(23), initialWeight_g: 1200, currentWeight_g: 260, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'REORDER_NEEDED', dateAdded: daysAgo(120) },
  { spoolId: id(35), filamentTypeId: id(24), initialWeight_g: 1250, currentWeight_g: 250, coreWeight_g: 250,
    status: 'SPENT', orderStatus: 'IN_STOCK', dateAdded: daysAgo(160), notes: 'Used up on the ABS+ test prints.' },
  { spoolId: id(36), filamentTypeId: id(25), initialWeight_g: 1000, currentWeight_g: 580, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'IN_STOCK', dateAdded: daysAgo(35) },
  { spoolId: id(37), filamentTypeId: id(26), initialWeight_g: 1200, currentWeight_g: 1110, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'IN_STOCK', dateAdded: daysAgo(12) },
  { spoolId: id(38), filamentTypeId: id(27), initialWeight_g: 1000, currentWeight_g: 700, coreWeight_g: 250,
    status: 'ACTIVE', orderStatus: 'IN_STOCK', dateAdded: daysAgo(60) },
  { spoolId: id(39), filamentTypeId: id(21), initialWeight_g: 1200, currentWeight_g: 1200, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'IN_STOCK', nfcTagId: 'e0:04:01:5b:2c:7d:91', nfcTagFormat: 'NFC',
    notes: 'Still sealed.', dateAdded: daysAgo(3) },
  { spoolId: id(40), filamentTypeId: id(23), initialWeight_g: 1200, currentWeight_g: 600, coreWeight_g: 200,
    status: 'ACTIVE', orderStatus: 'IN_STOCK', dateAdded: daysAgo(75) },
];

/** [spoolId, locationId, zoneId?] */
const placements = [
  [id(31), id(1), id(11)],
  [id(32), id(1), id(11)],
  [id(33), id(1), id(12)],
  [id(34), id(1), id(12)],
  [id(35), id(2), id(13)],
  [id(36), id(2), id(13)],
  [id(37), id(3), null],
  [id(38), id(3), null],
  [id(39), id(1), id(11)],
  [id(40), id(1), id(12)],
];

/** Descending readings so the usage chart has something to draw. */
const readings = [
  [id(31), 12, 1200], [id(31), 9, 1040], [id(31), 6, 960], [id(31), 2, 840],
  [id(32), 30, 1200], [id(32), 22, 780], [id(32), 14, 520], [id(32), 5, 320],
  [id(33), 18, 1200], [id(33), 10, 1120], [id(33), 4, 1020],
  [id(34), 25, 1200], [id(34), 15, 700], [id(34), 6, 380], [id(34), 1, 260],
  [id(36), 20, 1000], [id(36), 11, 760], [id(36), 3, 580],
  [id(37), 10, 1200], [id(37), 2, 1110],
  [id(38), 40, 1000], [id(38), 20, 820], [id(38), 5, 700],
  [id(39), 3, 1200],
  [id(40), 50, 1200], [id(40), 30, 820], [id(40), 8, 600],
];

const orders = [
  { orderId: id(51), filamentTypeId: id(21), quantity: 2, unit: 'spools', status: 'ORDERED',
    orderDate: daysAgo(2), estimatedDeliveryDate: daysAhead(4), retailer: 'Prusa Research',
    orderUrl: 'https://www.prusa3d.com/', notes: 'Two spools of Jet Black for the enclosure jobs.' },
  { orderId: id(52), filamentTypeId: id(23), quantity: 1, unit: 'spools', status: 'REORDER_NEEDED',
    orderDate: daysAgo(1), retailer: 'Amazon', notes: 'Cotton White for the lamp shades.' },
  { orderId: id(53), filamentTypeId: id(24), quantity: 1, unit: 'spools', status: 'DELIVERED',
    orderDate: daysAgo(30), estimatedDeliveryDate: daysAgo(25), retailer: 'eSUN' },
];

async function main() {
  for (const row of locations) {
    await prisma.storageLocation.upsert({
      where: { storageLocationId: row.storageLocationId },
      update: row,
      create: row,
    });
  }

  for (const row of zones) {
    await prisma.storageZone.upsert({
      where: { zoneId: row.zoneId },
      update: row,
      create: row,
    });
  }

  for (const row of filamentTypes) {
    await prisma.filamentType.upsert({
      where: { filamentTypeId: row.filamentTypeId },
      update: row,
      create: { ...row, diameter_mm: 1.75, custom: true },
    });
  }

  for (const row of spools) {
    await prisma.spool.upsert({
      where: { spoolId: row.spoolId },
      update: row,
      create: row,
    });
  }

  for (const [spoolId, storageLocationId, zoneId] of placements) {
    await prisma.storageLocationSpool.upsert({
      where: { storageLocationId_spoolId: { storageLocationId, spoolId } },
      update: { zoneId },
      create: { spoolId, storageLocationId, zoneId },
    });
  }

  let reading = 0;
  for (const [spoolId, ago, weight_g] of readings) {
    reading += 1;
    await prisma.weightHistory.create({
      data: { id: id(100 + reading), spoolId, weight_g, source: 'manual', recordedAt: daysAgo(ago) },
    }).catch((err) => {
      // A re-run hits the primary key; the reading is already there.
      if (err.code !== 'P2002') throw err;
    });
  }

  for (const row of orders) {
    await prisma.order.upsert({
      where: { orderId: row.orderId },
      update: row,
      create: row,
    });
  }

  console.log(
    `Demo inventory ready: ${locations.length} locations, ${zones.length} zones, ` +
    `${filamentTypes.length} filament types, ${spools.length} spools, ` +
    `${readings.length} weight readings, ${orders.length} orders.`
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
