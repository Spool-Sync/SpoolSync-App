#!/usr/bin/env node
// Brings the database schema up to date on startup, through committed
// migrations only (`prisma migrate deploy`). Runs before the server:
//
//   node src/cli/migrate.js && node src/index.js
//
// Older installs were set up with `prisma db push`, which leaves no
// _prisma_migrations history; `migrate deploy` refuses such a database (P3005).
// For those this script baselines first, but only when it is safe:
//
//   1. The schema has tables but no recorded migrations.
//   2. The database already matches prisma/schema.prisma exactly
//      (`prisma migrate diff --from-url ... --exit-code`). The migrations produce
//      exactly that schema (checked in CI), so every migration is marked as
//      applied (`prisma migrate resolve --applied`), without running any SQL.
//
// If the database does not match (it was pushed from an older schema), nothing
// is changed: the script prints the difference and exits with an error, so an
// operator can decide which migrations the database already has.
//
// After `migrate deploy` it compares the database with schema.prisma again and
// logs a warning if they differ (drift from manual changes). That check never
// blocks startup.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCHEMA = join(ROOT, 'prisma', 'schema.prisma');
const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');

const log = (msg) => process.stdout.write(`[migrate] ${msg}\n`);
const warn = (msg) => process.stderr.write(`[migrate] ${msg}\n`);

// What to do for a database in this state.
//   'deploy'   — empty database or one with migration history: just migrate deploy
//   'baseline' — tables but no recorded migrations (created by `db push`)
export function planMigration({ hasHistory, appliedCount, tableCount }) {
  if (tableCount > 0 && (!hasHistory || appliedCount === 0)) return 'baseline';
  return 'deploy';
}

// Migration directory names in the order Prisma applies them.
export function listMigrations(dir = MIGRATIONS_DIR) {
  return readdirSync(dir)
    .filter((name) => statSync(join(dir, name)).isDirectory() && existsSync(join(dir, name, 'migration.sql')))
    .sort();
}

function prismaBin() {
  const local = join(ROOT, 'node_modules', '.bin', 'prisma');
  return existsSync(local) ? [local] : ['npx', 'prisma'];
}

function prisma(args, { capture = false } = {}) {
  const [cmd, ...pre] = prismaBin();
  const res = spawnSync(cmd, [...pre, ...args], {
    cwd: ROOT,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
  });
  if (res.error) throw res.error;
  return res;
}

// 0 = no difference, 2 = difference, anything else = error.
function diffAgainstSchema({ script = false } = {}) {
  const args = ['migrate', 'diff', '--from-url', process.env.DATABASE_URL, '--to-schema-datamodel', SCHEMA, '--exit-code'];
  if (script) args.push('--script');
  return prisma(args, { capture: true });
}

async function readState() {
  const { PrismaClient } = await import('@prisma/client');
  const client = new PrismaClient();
  try {
    const [row] = await client.$queryRawUnsafe(`
      SELECT to_regclass('_prisma_migrations') IS NOT NULL AS "hasHistory",
             (SELECT count(*)::int FROM information_schema.tables
               WHERE table_schema = current_schema()
                 AND table_type = 'BASE TABLE'
                 AND table_name <> '_prisma_migrations') AS "tableCount"`);
    let appliedCount = 0;
    if (row.hasHistory) {
      const [{ n }] = await client.$queryRawUnsafe('SELECT count(*)::int AS n FROM "_prisma_migrations"');
      appliedCount = n;
    }
    return { hasHistory: row.hasHistory, appliedCount, tableCount: row.tableCount };
  } finally {
    await client.$disconnect();
  }
}

function baseline() {
  log('Database has tables but no migration history (created by `prisma db push`). Checking it matches schema.prisma.');
  const diff = diffAgainstSchema({ script: true });
  if (diff.status === 2) {
    warn('The database does not match prisma/schema.prisma, so it cannot be baselined automatically.');
    warn('SQL that would bring it to the current schema:');
    process.stderr.write(diff.stdout);
    warn('Mark the migrations the database already contains with');
    warn('  npx prisma migrate resolve --applied <migration_name>');
    warn('then start again. See the header of backend/src/cli/migrate.js.');
    return false;
  }
  if (diff.status !== 0) {
    warn(`prisma migrate diff failed:\n${diff.stderr || diff.stdout}`);
    return false;
  }
  const names = listMigrations();
  log(`Schema matches. Marking ${names.length} migrations as applied (no SQL is run).`);
  for (const name of names) {
    const res = prisma(['migrate', 'resolve', '--applied', name], { capture: true });
    if (res.status !== 0) {
      warn(`prisma migrate resolve --applied ${name} failed:\n${res.stderr || res.stdout}`);
      return false;
    }
  }
  return true;
}

export async function main() {
  if (!process.env.DATABASE_URL) {
    warn('DATABASE_URL is not set.');
    return 1;
  }

  const state = await readState();
  if (planMigration(state) === 'baseline' && !baseline()) return 1;

  const deploy = prisma(['migrate', 'deploy']);
  if (deploy.status !== 0) return deploy.status || 1;

  const drift = diffAgainstSchema({ script: true });
  if (drift.status === 2) {
    warn('WARNING: after migrate deploy the database still differs from schema.prisma:');
    process.stderr.write(drift.stdout);
  } else if (drift.status !== 0) {
    warn(`Could not check for schema drift: ${(drift.stderr || drift.stdout).trim()}`);
  }
  return 0;
}

// Run only when executed directly, so tests can import the helpers.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      warn(`Migration failed: ${err.message}`);
      process.exit(1);
    }
  );
}
