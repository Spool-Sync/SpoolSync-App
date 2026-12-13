import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { datasourceUrl } from '../src/db.js';

const BASE = 'postgresql://u:p%40ss@db:5432/spoolsync';

test('no DB_CONNECTION_LIMIT leaves DATABASE_URL alone', () => {
  assert.equal(datasourceUrl({ DATABASE_URL: `${BASE}?schema=public` }), undefined);
  assert.equal(datasourceUrl({ DATABASE_URL: BASE, DB_CONNECTION_LIMIT: ' ' }), undefined);
});

test('DB_CONNECTION_LIMIT is added to DATABASE_URL, keeping the rest as written', () => {
  assert.equal(
    datasourceUrl({ DATABASE_URL: `${BASE}?schema=public`, DB_CONNECTION_LIMIT: '4' }),
    `${BASE}?schema=public&connection_limit=4`,
  );
  assert.equal(datasourceUrl({ DATABASE_URL: BASE, DB_CONNECTION_LIMIT: '4' }), `${BASE}?connection_limit=4`);
});

test('DB_CONNECTION_LIMIT overrides a connection_limit in DATABASE_URL', () => {
  assert.equal(
    datasourceUrl({ DATABASE_URL: `${BASE}?connection_limit=30&schema=public`, DB_CONNECTION_LIMIT: '4' }),
    `${BASE}?schema=public&connection_limit=4`,
  );
});

test('a DB_CONNECTION_LIMIT that is not a positive whole number is refused', () => {
  for (const bad of ['0', '-1', '4.5', 'four']) {
    assert.throws(() => datasourceUrl({ DATABASE_URL: BASE, DB_CONNECTION_LIMIT: bad }), /DB_CONNECTION_LIMIT/);
  }
});

test('src/db.js is the only place that creates a PrismaClient', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '../src');
  const creators = readdirSync(src, { recursive: true })
    .filter((f) => f.endsWith('.js') && /new PrismaClient\(/.test(readFileSync(join(src, f), 'utf8')));
  assert.deepEqual(creators, ['db.js']);
});
