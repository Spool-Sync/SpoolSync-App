import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

import {
  createAdmin,
  credentialsNotice,
  ensureInitialAdmin,
  ensureSystemRoles,
  generatePassword,
} from '../src/services/bootstrapService.js';
import { parseArgs } from '../src/cli/create-admin.js';

// In-memory stand-in for the parts of PrismaClient the bootstrap uses.
function fakePrisma({ users = [], roles = [] } = {}) {
  const db = { users: [...users], roles: [...roles] };
  return {
    db,
    user: {
      count: async () => db.users.length,
      findFirst: async ({ where }) =>
        db.users.find((u) => where.OR.some((c) => Object.entries(c).every(([k, v]) => u[k] === v))) ?? null,
      create: async ({ data }) => {
        const user = { userId: `u${db.users.length + 1}`, ...data };
        db.users.push(user);
        return { userId: user.userId, username: user.username, email: user.email };
      },
    },
    customRole: {
      upsert: async ({ where, update, create }) => {
        const existing = db.roles.find((r) => r.name === where.name);
        if (existing) return Object.assign(existing, update);
        const role = { id: `r-${create.name}`, ...create };
        db.roles.push(role);
        return role;
      },
    },
  };
}

const sink = () => {
  let text = '';
  return { write: (s) => { text += s; }, get text() { return text; } };
};

test('generated passwords are long, URL-safe and different each time', () => {
  const a = generatePassword();
  const b = generatePassword();
  assert.equal(a.length, 24);
  assert.match(a, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(a, b);
});

test('first run with no users creates an administrator and prints the password once', async () => {
  const prisma = fakePrisma();
  const out = sink();
  const user = await ensureInitialAdmin(prisma, { env: {}, out });

  assert.equal(user.email, 'admin@spoolsync.local');
  const saved = prisma.db.users[0];
  assert.equal(saved.isSuperAdmin, true);
  assert.deepEqual(saved.customRoles, { connect: [{ id: 'r-Administrator' }] });
  assert.deepEqual(prisma.db.roles.map((r) => r.name), ['Administrator', 'Editor', 'Viewer']);

  const printed = /Password: (\S+)/.exec(out.text)[1];
  assert.equal(await bcrypt.compare(printed, saved.passwordHash), true);
  assert.equal(out.text.split(printed).length - 1, 1, 'password is printed exactly once');
});

test('does nothing when any user exists', async () => {
  const prisma = fakePrisma({ users: [{ userId: 'x', username: 'someone', email: 'a@b.c' }] });
  const out = sink();
  assert.equal(await ensureInitialAdmin(prisma, { env: {}, out }), null);
  assert.equal(prisma.db.users.length, 1);
  assert.equal(out.text, '');
});

test('INITIAL_ADMIN_* settings are used, and a configured password is never printed', async () => {
  const prisma = fakePrisma();
  const out = sink();
  const env = { INITIAL_ADMIN_USERNAME: 'domi', INITIAL_ADMIN_EMAIL: 'me@example.com', INITIAL_ADMIN_PASSWORD: 'correct horse battery' };
  await ensureInitialAdmin(prisma, { env, out });

  assert.equal(prisma.db.users[0].username, 'domi');
  assert.equal(prisma.db.users[0].email, 'me@example.com');
  assert.equal(await bcrypt.compare('correct horse battery', prisma.db.users[0].passwordHash), true);
  assert.ok(!out.text.includes('correct horse battery'));
});

test('createAdmin refuses a username or email that is taken', async () => {
  const prisma = fakePrisma({ users: [{ userId: 'x', username: 'admin', email: 'admin@spoolsync.local' }] });
  await assert.rejects(createAdmin(prisma, { username: 'other', email: 'admin@spoolsync.local', password: 'p' }), /email/);
  await assert.rejects(createAdmin(prisma, { username: 'admin', email: 'new@example.com', password: 'p' }), /username/);
});

test('startup leaves edited role permissions alone; the seed resets them', async () => {
  const prisma = fakePrisma({ roles: [{ id: 'r-Editor', name: 'Editor', permissions: ['spools:view'] }] });
  await ensureSystemRoles(prisma);
  assert.deepEqual(prisma.db.roles.find((r) => r.name === 'Editor').permissions, ['spools:view']);
  await ensureSystemRoles(prisma, { refresh: true });
  assert.ok(prisma.db.roles.find((r) => r.name === 'Editor').permissions.length > 1);
});

test('the console notice shows the credentials', () => {
  const text = credentialsNotice({ username: 'admin', email: 'a@b.c', password: 'pw123' }, { firstRun: true });
  assert.match(text, /no users found/);
  assert.match(text, /Username: admin/);
  assert.match(text, /Password: pw123/);
});

test('create-admin arguments', () => {
  assert.deepEqual(parseArgs(['--email', 'me@example.com']), { email: 'me@example.com', username: 'me' });
  assert.deepEqual(parseArgs(['--email=me@example.com', '--username', 'boss', '--password', 'pw']), {
    email: 'me@example.com', username: 'boss', password: 'pw',
  });
  assert.deepEqual(parseArgs(['--help']), { help: true });
  assert.throws(() => parseArgs([]), /--email is required/);
  assert.throws(() => parseArgs(['--email', 'nope']), /Not an email/);
  assert.throws(() => parseArgs(['--email']), /needs a value/);
  assert.throws(() => parseArgs(['--email', 'a@b.c', '--admin']), /Unknown option/);
});
