import { test } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';

import { readCatalogue, upsertMaterials, hexOf } from '../src/services/openPrintTagCatalogue.js';
import { uuid5 } from '../src/utils/openPrintTagUuid.js';

// A GitHub-style archive: one top directory holding data/.
function catalogue(files) {
  const zip = new AdmZip();
  zip.addFile('openprinttag-database-main/data/manifest.yaml', Buffer.from('data_hash: abc\n'));
  for (const [name, body] of Object.entries(files)) {
    zip.addFile(`openprinttag-database-main/data/${name}`, Buffer.from(body));
  }
  return zip.toBuffer();
}

const files = {
  'brands/prusament.yaml': 'uuid: ae5ff34e-298e-50c9-8f77-92a97fb30b09\nslug: prusament\nname: Prusament\n',
  'brands/nouuid.yaml': 'slug: acme\nname: Acme\n',
  'materials/prusament/pla-galaxy-black.yaml': [
    'uuid: 9cdbd0c5-9e5b-5a3f-8a41-3c5d0e28c3a1',
    'slug: prusament-pla-galaxy-black',
    'brand: { slug: prusament }',
    'name: PLA Galaxy Black',
    'type: PLA',
    'abbreviation: PLA',
    'primary_color: { color_rgba: "#3d3e3dff" }',
    'properties: { density: 1.24, min_print_temperature: 205, max_print_temperature: 225, min_bed_temperature: 50, max_bed_temperature: 60 }',
  ].join('\n'),
  'materials/acme/petg.yaml': 'slug: acme-petg\nbrand: { slug: acme }\nname: PETG Blue\ntype: PETG\n',
  'materials/broken.yaml': 'name: [unclosed\n',
  'material-packages/prusament/galaxy-1kg.yaml': 'material: { slug: prusament-pla-galaxy-black }\ncontainer: { slug: prusament-spool }\nnominal_netto_full_weight: 1000\nfilament_diameter: 1750\n',
  'material-containers/prusament-spool.yaml': 'slug: prusament-spool\nempty_weight: 193\n',
  'README.yaml': 'ignored: true\n',
};

test('reads materials with their brand, colour, temperatures, package and spool', async () => {
  const { materials, skipped } = await readCatalogue(catalogue(files));
  const galaxy = materials.find((m) => m.name === 'PLA Galaxy Black');
  assert.deepEqual(galaxy, {
    optMaterialUuid: '9cdbd0c5-9e5b-5a3f-8a41-3c5d0e28c3a1',
    brand: 'Prusament', name: 'PLA Galaxy Black', material: 'PLA', colorHex: '#3d3e3d',
    density_g_cm3: 1.24, diameter_mm: 1.75, spoolWeight_g: 193, netWeight_g: 1000,
    nozzleTempMin: 205, nozzleTempMax: 225, bedTempMin: 50, bedTempMax: 60,
  });
  assert.equal(skipped, 1, 'the YAML that does not parse is skipped');
});

test('derives a missing material uuid from its brand uuid and name, as the spec says', async () => {
  const { materials } = await readCatalogue(catalogue(files));
  const brandUuid = uuid5('5269dfb7-1559-440a-85be-aba5f3eff2d2', Buffer.from('Acme'));
  const want = uuid5('616fc86d-7d99-4953-96c7-46d2836b9be9',
    Buffer.concat([Buffer.from(brandUuid.replace(/-/g, ''), 'hex'), Buffer.from('PETG Blue')]));
  const petg = materials.find((m) => m.name === 'PETG Blue');
  assert.equal(petg.optMaterialUuid, want);
  assert.equal(petg.brand, 'Acme');
  assert.equal(petg.diameter_mm, 1.75);
  assert.equal(petg.spoolWeight_g, null);
});

test('refuses a ZIP that is not the OpenPrintTag database', async () => {
  const zip = new AdmZip();
  zip.addFile('something/else.txt', Buffer.from('hi'));
  await assert.rejects(readCatalogue(zip.toBuffer()), /data\/manifest\.yaml/);
});

test('colour: #rrggbbaa and #rrggbb become #rrggbb, anything else none', () => {
  assert.equal(hexOf('#AABBCCDD'), '#aabbcc');
  assert.equal(hexOf('#aabbcc'), '#aabbcc');
  assert.equal(hexOf('red'), null);
  assert.equal(hexOf(undefined), null);
});

test('a second import updates the type it made, by its material uuid', async () => {
  const rows = new Map();
  const db = {
    filamentType: {
      findMany: async () => [...rows.keys()].map((optMaterialUuid) => ({ optMaterialUuid })),
      createMany: async ({ data }) => data.forEach((d) => rows.set(d.optMaterialUuid, d)),
      update: async ({ where, data }) => rows.set(where.optMaterialUuid, { ...rows.get(where.optMaterialUuid), ...data }),
    },
    $transaction: async (ops) => Promise.all(ops),
  };
  // A type made from a tag before the catalogue held it becomes the real one.
  rows.set('9cdbd0c5-9e5b-5a3f-8a41-3c5d0e28c3a1', { name: 'PLA', brand: '', custom: true });
  const { materials } = await readCatalogue(catalogue(files));
  assert.deepEqual(await upsertMaterials(materials, db), { imported: 1, updated: 1 });
  assert.deepEqual(await upsertMaterials(materials, db), { imported: 0, updated: 2 });
  const stored = rows.get('9cdbd0c5-9e5b-5a3f-8a41-3c5d0e28c3a1');
  assert.equal(stored.custom, false);
  assert.equal(stored.spoolWeight_g, 193);
  assert.equal(stored.netWeight_g, 1000, 'the package nominal net weight is kept');
});

test('resin (class SLA) is left out, FFF and unclassed kept', async () => {
  const { materials } = await readCatalogue(catalogue({
    ...files,
    'materials/prusament/resin.yaml': 'uuid: 11111111-2222-5333-8444-555555555555\nslug: r\nbrand: { slug: prusament }\nname: Resin Black\nclass: SLA\n',
    'materials/prusament/fff.yaml': 'uuid: 11111111-2222-5333-8444-666666666666\nslug: f\nbrand: { slug: prusament }\nname: PETG Orange\nclass: FFF\ntype: PETG\n',
  }));
  assert.equal(materials.some((m) => m.name === 'Resin Black'), false);
  assert.equal(materials.some((m) => m.name === 'PETG Orange'), true);
});
