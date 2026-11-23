import { test } from 'node:test';
import assert from 'node:assert/strict';

import { pageQuery, MAX_LIMIT } from '../src/services/filamentTypeQuery.js';

test('no filters: every type, by name, 50 from the start', () => {
  const q = pageQuery({});
  assert.deepEqual(q.where, {});
  assert.deepEqual(q.orderBy, [{ name: 'asc' }, { brand: 'asc' }]);
  assert.equal(q.skip, 0);
  assert.equal(q.take, 50);
});

test('search, brand, material and source combine', () => {
  const q = pageQuery({ search: ' galaxy ', brand: 'Prusament', material: 'pla', source: 'openprinttag' });
  assert.equal(q.where.AND.length, 5);
  assert.deepEqual(q.where.AND[0].OR[0], { name: { contains: 'galaxy', mode: 'insensitive' } });
  assert.deepEqual(q.where.AND[1], { brand: { equals: 'Prusament', mode: 'insensitive' } });
  assert.deepEqual(q.where.AND[3], { optMaterialUuid: { not: null } });
  assert.deepEqual(q.where.AND[4], { custom: false }, 'a custom stand-in that names a tag is not the catalogue');
});

test('ids and exclude take comma lists', () => {
  const q = pageQuery({ ids: 'a, b', exclude: 'c' });
  assert.deepEqual(q.where.AND, [{ filamentTypeId: { in: ['a', 'b'] } }, { filamentTypeId: { notIn: ['c'] } }]);
});

test('limit is bounded, offset is never negative, order falls back to name', () => {
  assert.equal(pageQuery({ limit: '5000' }).take, MAX_LIMIT);
  assert.equal(pageQuery({ limit: '0' }).take, 50);
  assert.equal(pageQuery({ offset: '-3' }).skip, 0);
  assert.deepEqual(pageQuery({ orderBy: 'brand', desc: 'true' }).orderBy, [{ brand: 'desc' }, { name: 'desc' }]);
  assert.deepEqual(pageQuery({ orderBy: 'evil' }).orderBy, [{ name: 'asc' }, { brand: 'asc' }]);
});
