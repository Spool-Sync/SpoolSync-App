import { test } from 'node:test';
import assert from 'node:assert/strict';

import { customVariantWhere, mergeVariants } from '../src/services/filamentTypeVariants.js';

test('custom types are matched exactly, ignoring case', () => {
  assert.deepEqual(customVariantWhere({ brand: 'Prusament', material: 'PLA', name: 'Ultraglow PLA' }), {
    custom: true,
    brand: { equals: 'Prusament', mode: 'insensitive' },
    material: { equals: 'PLA', mode: 'insensitive' },
    name: { equals: 'Ultraglow PLA', mode: 'insensitive' },
  });
  assert.equal('name' in customVariantWhere({ brand: 'a', material: 'b' }), false);
});

test('a custom type of a brand the Open Filament Database lacks is offered', () => {
  const custom = { filamentTypeId: 'ft-1', name: 'Silk', brand: 'Winkle', material: 'PLA', color: 'Gold', custom: true };
  assert.deepEqual(mergeVariants([], [custom]), [custom]);
});

test('custom types follow the Open Filament Database variants', () => {
  const ofdb = [{ name: 'PLA', color: 'Prusa Orange', custom: false }];
  const custom = [{ filamentTypeId: 'ft-1', name: 'PLA', color: 'Ultraglow Orange', custom: true }];
  assert.deepEqual(mergeVariants(ofdb, custom), [...ofdb, ...custom]);
});

test('a custom type replaces the variant of the same name and colour', () => {
  const ofdb = [{ name: 'PLA', color: 'Jet Black' }, { name: 'PLA', color: 'Azure Blue' }];
  const custom = [{ filamentTypeId: 'ft-1', name: 'pla', color: 'jet black' }];
  assert.deepEqual(mergeVariants(ofdb, custom), [ofdb[1], custom[0]]);
});

test('colourless variants are told apart by name', () => {
  const ofdb = [{ name: 'PLA', color: null }];
  const custom = [{ filamentTypeId: 'ft-1', name: 'PLA+', color: null }];
  assert.equal(mergeVariants(ofdb, custom).length, 2);
});
