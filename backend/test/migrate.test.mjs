import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { listMigrations, planMigration } from '../src/cli/migrate.js';

const MIGRATIONS = fileURLToPath(new URL('../prisma/migrations', import.meta.url));

test('empty database: plain migrate deploy', () => {
  assert.equal(planMigration({ hasHistory: false, appliedCount: 0, tableCount: 0 }), 'deploy');
});

test('database with migration history: plain migrate deploy', () => {
  assert.equal(planMigration({ hasHistory: true, appliedCount: 25, tableCount: 20 }), 'deploy');
});

test('tables without _prisma_migrations (db push): baseline first', () => {
  assert.equal(planMigration({ hasHistory: false, appliedCount: 0, tableCount: 20 }), 'baseline');
});

test('empty _prisma_migrations next to existing tables: baseline first', () => {
  assert.equal(planMigration({ hasHistory: true, appliedCount: 0, tableCount: 20 }), 'baseline');
});

test('migrations are listed in apply order, starting with the baseline', () => {
  const names = listMigrations(MIGRATIONS);
  assert.equal(names[0], '0_init');
  assert.deepEqual(names, [...names].sort());
  assert.ok(!names.includes('migration_lock.toml'));
  for (const name of names) assert.ok(existsSync(join(MIGRATIONS, name, 'migration.sql')));
});

test('migration_lock.toml is committed (needed by prisma migrate diff)', () => {
  assert.ok(existsSync(join(MIGRATIONS, 'migration_lock.toml')));
});
