// First-run setup: system roles and the first administrator.
//
// On startup, if the database has no users at all, SpoolSync creates one
// administrator with a random password and prints the password once to the
// console. The `create-admin` CLI (src/cli/create-admin.js) uses the same code to
// add another administrator later.
//
// The password is written straight to stdout, never through the app logger: the
// logger also stores entries in the database, where they can be read from the
// Logs page.

import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { ALL_PERMISSIONS, PERMISSION_GROUPS } from '../utils/permissions.js';

// Logs can hold other users' activity and printer data, so only the
// Administrator role reads or clears them.
const ADMIN_ONLY = ['logs:'];
const isAdminOnly = (p) => ADMIN_ONLY.some((prefix) => p.startsWith(prefix));
const VIEW_PERMISSIONS = PERMISSION_GROUPS.flatMap((g) =>
  g.permissions.filter((p) => p.endsWith(':view') && !isAdminOnly(p))
);
const EDITOR_EXCLUDED = ['users:', 'roles:', 'settings:', ...ADMIN_ONLY];
const EDITOR_PERMISSIONS = ALL_PERMISSIONS.filter(
  (p) => !EDITOR_EXCLUDED.some((prefix) => p.startsWith(prefix))
);

export const SYSTEM_ROLES = [
  {
    name: 'Administrator',
    description: 'Full access to all resources',
    permissions: ALL_PERMISSIONS,
    isSystem: true,
  },
  {
    name: 'Editor',
    description: 'Can create and edit most resources; no user/role/settings management or logs',
    permissions: EDITOR_PERMISSIONS,
  },
  {
    name: 'Viewer',
    description: 'Read-only access to all resources except logs',
    permissions: VIEW_PERMISSIONS,
  },
];

export const DEFAULT_ADMIN = { username: 'admin', email: 'admin@spoolsync.local' };

/** A random password: 24 URL-safe characters (144 bits). */
export function generatePassword() {
  return randomBytes(18).toString('base64url');
}

/**
 * Makes sure the system roles exist and returns the Administrator role.
 * With `refresh`, existing roles get their permissions reset to the defaults
 * (what the seed script does). Without it, roles an admin has edited are left alone.
 */
export async function ensureSystemRoles(prisma, { refresh = false } = {}) {
  let adminRole;
  for (const role of SYSTEM_ROLES) {
    const update = refresh ? { permissions: role.permissions, ...(role.isSystem ? { isSystem: true } : {}) } : {};
    const saved = await prisma.customRole.upsert({
      where: { name: role.name },
      update,
      create: role,
    });
    if (role.name === 'Administrator') adminRole = saved;
  }
  return adminRole;
}

/**
 * Creates an administrator: super-admin, with the Administrator role.
 * Throws a readable error when the username or email is taken.
 */
export async function createAdmin(prisma, { username, email, password }) {
  if (!username || !email || !password) throw new Error('username, email and password are required');

  const taken = await prisma.user.findFirst({
    where: { OR: [{ username }, { email }] },
    select: { username: true, email: true },
  });
  if (taken) {
    const field = taken.email === email ? `email ${email}` : `username ${username}`;
    throw new Error(`A user with the ${field} already exists`);
  }

  const adminRole = await ensureSystemRoles(prisma);
  const passwordHash = await bcrypt.hash(password, 10);
  return prisma.user.create({
    data: {
      username,
      email,
      passwordHash,
      isSuperAdmin: true,
      customRoles: { connect: [{ id: adminRole.id }] },
    },
    select: { userId: true, username: true, email: true },
  });
}

/** The console notice printed when an administrator gets a generated password. */
export function credentialsNotice({ username, email, password }, { firstRun = false } = {}) {
  const lines = [
    firstRun ? 'SpoolSync: no users found, so an administrator account was created.' : 'SpoolSync: administrator account created.',
    '',
    `  Username: ${username}`,
    `  Email:    ${email}`,
    `  Password: ${password}`,
    '',
    'Sign in with the email and password, then change it under Settings > Change Password.',
    'This password is shown only once.',
  ];
  const width = Math.max(...lines.map((l) => l.length));
  const bar = '='.repeat(width);
  return `\n${bar}\n${lines.join('\n')}\n${bar}\n\n`;
}

/**
 * First-run bootstrap. When the database has no users, creates the system roles
 * and one administrator. Returns the created user, or null when users exist.
 *
 * Settings (environment):
 *   INITIAL_ADMIN_USERNAME  default "admin"
 *   INITIAL_ADMIN_EMAIL     default "admin@spoolsync.local"
 *   INITIAL_ADMIN_PASSWORD  default: random, printed once to the console.
 *                           When set, it is used and not printed.
 */
export async function ensureInitialAdmin(prisma, { env = process.env, out = process.stdout } = {}) {
  if ((await prisma.user.count()) > 0) return null;

  const username = env.INITIAL_ADMIN_USERNAME || DEFAULT_ADMIN.username;
  const email = env.INITIAL_ADMIN_EMAIL || DEFAULT_ADMIN.email;
  const generated = !env.INITIAL_ADMIN_PASSWORD;
  const password = env.INITIAL_ADMIN_PASSWORD || generatePassword();

  let user;
  try {
    user = await createAdmin(prisma, { username, email, password });
  } catch (err) {
    // Another instance created the first user at the same moment.
    if ((await prisma.user.count()) > 0) return null;
    throw err;
  }

  if (generated) {
    out.write(credentialsNotice({ username, email, password }, { firstRun: true }));
  } else {
    out.write(`SpoolSync: no users found, so administrator ${email} was created with INITIAL_ADMIN_PASSWORD.\n`);
  }
  return user;
}
