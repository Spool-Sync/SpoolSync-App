import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

import {
  createUser,
  deleteUser,
  updateOwnProfile,
  updateUser,
} from '../src/services/userService.js';
import { createRole, updateRole } from '../src/services/rolesService.js';
import { updateMe } from '../src/controllers/userController.js';
import { ALL_PERMISSIONS } from '../src/utils/permissions.js';

// GHSA-w5g9-2pxc-9x22: PUT /users/me spread the request body into the user
// update, so anyone could set isSuperAdmin or roleIds on their own account.

const ADMIN_ROLE = { id: 'r-admin', name: 'Admin', permissions: [...ALL_PERMISSIONS] };
const USER_MANAGER = { id: 'r-usermgr', name: 'User manager', permissions: ['users:view', 'users:edit', 'users:create', 'roles:edit', 'roles:create'] };
const VIEWER = { id: 'r-viewer', name: 'Viewer', permissions: ['spools:view'] };

// In-memory stand-in for the parts of PrismaClient the user and role services use.
function fakeDb() {
  const roles = [ADMIN_ROLE, USER_MANAGER, VIEWER].map((r) => ({ ...r, permissions: [...r.permissions] }));
  const users = [
    { userId: 'u-alice', username: 'alice', email: 'alice@example.com', passwordHash: bcrypt.hashSync('alice-pw', 4), isSuperAdmin: false, roleIds: [] },
    { userId: 'u-mgr', username: 'mgr', email: 'mgr@example.com', passwordHash: bcrypt.hashSync('mgr-pw', 4), isSuperAdmin: false, roleIds: ['r-usermgr'] },
    { userId: 'u-root', username: 'root', email: 'root@example.com', passwordHash: bcrypt.hashSync('root-pw', 4), isSuperAdmin: true, roleIds: [] },
    { userId: 'u-sso', username: 'sso', email: 'sso@example.com', passwordHash: null, isSuperAdmin: false, provider: 'idp', roleIds: [] },
  ];
  const view = (u) => {
    const { roleIds, ...rest } = u;
    return { ...rest, customRoles: roleIds.map((id) => roles.find((r) => r.id === id)) };
  };
  const findUser = (userId) => {
    const u = users.find((x) => x.userId === userId);
    if (!u) throw Object.assign(new Error('not found'), { code: 'P2025' });
    return u;
  };
  const findRole = (id) => {
    const r = roles.find((x) => x.id === id);
    if (!r) throw Object.assign(new Error('not found'), { code: 'P2025' });
    return r;
  };
  return {
    users,
    roles,
    // A session principal as authenticate() builds it.
    principal: (userId) => ({ type: 'user', ...view(findUser(userId)) }),
    get: (userId) => view(findUser(userId)),
    user: {
      findUniqueOrThrow: async ({ where }) => view(findUser(where.userId)),
      update: async ({ where, data }) => {
        const u = findUser(where.userId);
        const { customRoles, ...fields } = data;
        Object.assign(u, fields);
        if (customRoles?.set) u.roleIds = customRoles.set.map((r) => r.id);
        return view(u);
      },
      create: async ({ data }) => {
        const { customRoles, ...fields } = data;
        const u = { userId: `u${users.length + 1}`, isSuperAdmin: false, ...fields, roleIds: customRoles?.connect?.map((r) => r.id) ?? [] };
        users.push(u);
        return view(u);
      },
      delete: async ({ where }) => {
        users.splice(users.indexOf(findUser(where.userId)), 1);
      },
    },
    customRole: {
      findMany: async ({ where }) => roles.filter((r) => where.id.in.includes(r.id)),
      findUniqueOrThrow: async ({ where }) => findRole(where.id),
      update: async ({ where, data }) => Object.assign(findRole(where.id), data),
      create: async ({ data }) => {
        const r = { id: `r${roles.length + 1}`, ...data };
        roles.push(r);
        return r;
      },
    },
  };
}

const status = (expected) => (err) => {
  assert.equal(err.status, expected, err.message);
  return true;
};

// --- PUT /users/me ---------------------------------------------------------

test('a user cannot make themselves super-admin through their own profile', async () => {
  const db = fakeDb();
  await assert.rejects(updateOwnProfile('u-alice', { isSuperAdmin: true }, db), status(400));
  assert.equal(db.get('u-alice').isSuperAdmin, false);
});

test('a user cannot give themselves roles through their own profile', async () => {
  const db = fakeDb();
  await assert.rejects(updateOwnProfile('u-alice', { roleIds: ['r-admin'] }, db), status(400));
  await assert.rejects(
    updateOwnProfile('u-alice', { customRoles: { set: [{ id: 'r-admin' }] } }, db),
    status(400)
  );
  assert.deepEqual(db.get('u-alice').customRoles, []);
});

test('a forbidden field refuses the whole update, allowed fields included', async () => {
  const db = fakeDb();
  await assert.rejects(
    updateOwnProfile('u-alice', { username: 'alice2', isSuperAdmin: true }, db),
    status(400)
  );
  assert.equal(db.get('u-alice').username, 'alice');
});

test('identity and credential fields cannot be set through the profile', async () => {
  const db = fakeDb();
  for (const body of [
    { userId: 'u-root' },
    { passwordHash: 'x' },
    { provider: 'evil' },
    { providerId: 'x' },
    { createdAt: '2020-01-01' },
  ]) {
    await assert.rejects(updateOwnProfile('u-alice', body, db), status(400), JSON.stringify(body));
  }
  assert.equal(db.users.length, 4);
});

test('the profile still updates username and email (what the web settings page sends)', async () => {
  const db = fakeDb();
  const user = await updateOwnProfile('u-alice', { username: 'alice2', email: 'a2@example.com' }, db);
  assert.equal(user.username, 'alice2');
  assert.equal(user.email, 'a2@example.com');
  assert.equal(user.passwordHash, undefined);
  assert.equal(user.isSuperAdmin, false);
});

test('a password change needs the right current password', async () => {
  const db = fakeDb();
  const before = db.users[0].passwordHash;
  await assert.rejects(updateOwnProfile('u-alice', { password: 'new-pw' }, db), status(400));
  await assert.rejects(
    updateOwnProfile('u-alice', { password: 'new-pw', currentPassword: 'wrong' }, db),
    status(400)
  );
  assert.equal(db.users[0].passwordHash, before);

  await updateOwnProfile('u-alice', { password: 'new-pw', currentPassword: 'alice-pw' }, db);
  assert.equal(await bcrypt.compare('new-pw', db.users[0].passwordHash), true);
});

test('an account without a password (SSO) can set one without a current password', async () => {
  const db = fakeDb();
  await updateOwnProfile('u-sso', { password: 'first-pw' }, db);
  assert.equal(await bcrypt.compare('first-pw', db.users[3].passwordHash), true);
});

test('fields must have the right types', async () => {
  const db = fakeDb();
  await assert.rejects(updateOwnProfile('u-alice', { email: null }, db), status(400));
  await assert.rejects(updateOwnProfile('u-alice', { username: '' }, db), status(400));
  await assert.rejects(updateOwnProfile('u-alice', ['isSuperAdmin'], db), status(400));
});

test('PUT /users/me refuses escalation fields before touching the database', async () => {
  const req = { user: { type: 'user', userId: 'u-alice', isSuperAdmin: false, customRoles: [] }, body: { isSuperAdmin: true } };
  let error;
  await updateMe(req, { json: () => assert.fail('must not respond with a user') }, (err) => { error = err; });
  assert.equal(error?.status, 400);
});

test('PUT /users/me is refused for API tokens', async () => {
  const req = { user: { type: 'api_token', userId: 'u-alice', permissions: [] }, body: { password: 'x' } };
  let code;
  const res = { status: (c) => { code = c; return res; }, json: () => res };
  await updateMe(req, res, (err) => assert.fail(err));
  assert.equal(code, 403);
});

// --- PUT /users/:userId, POST /users, DELETE /users/:userId ---------------

test('a user admin cannot set isSuperAdmin on anyone', async () => {
  const db = fakeDb();
  const mgr = db.principal('u-mgr');
  await assert.rejects(updateUser('u-mgr', { isSuperAdmin: true }, mgr, db), status(400));
  await assert.rejects(updateUser('u-alice', { isSuperAdmin: true }, mgr, db), status(400));
  assert.equal(db.get('u-mgr').isSuperAdmin, false);
  assert.equal(db.get('u-alice').isSuperAdmin, false);
});

test('a user admin cannot assign a role stronger than their own, to themselves or others', async () => {
  const db = fakeDb();
  const mgr = db.principal('u-mgr');
  await assert.rejects(updateUser('u-mgr', { roleIds: ['r-usermgr', 'r-admin'] }, mgr, db), status(403));
  await assert.rejects(updateUser('u-alice', { roleIds: ['r-admin'] }, mgr, db), status(403));
  await assert.rejects(createUser({ username: 'x', email: 'x@example.com', password: 'pw', roleIds: ['r-admin'] }, mgr, db), status(403));
  assert.deepEqual(db.get('u-mgr').customRoles.map((r) => r.id), ['r-usermgr']);
  assert.deepEqual(db.get('u-alice').customRoles, []);
  assert.equal(db.users.length, 4);
});

test('a user admin cannot remove a role stronger than their own', async () => {
  const db = fakeDb();
  db.users[0].roleIds = ['r-admin'];
  const mgr = db.principal('u-mgr');
  await assert.rejects(updateUser('u-alice', { roleIds: [] }, mgr, db), status(403));
  // Leaving that role in place while editing other fields is fine.
  const user = await updateUser('u-alice', { username: 'alice2', roleIds: ['r-admin'] }, mgr, db);
  assert.equal(user.username, 'alice2');
});

test('a user admin can assign roles within their own permissions (what the user form sends)', async () => {
  const db = fakeDb();
  db.roles.push({ id: 'r-small', name: 'Small', permissions: ['users:view'] });
  const mgr = db.principal('u-mgr');
  const user = await updateUser(
    'u-alice',
    { username: 'alice', email: 'alice@example.com', roleIds: ['r-small'], password: 'reset-pw' },
    mgr,
    db
  );
  assert.deepEqual(user.customRoles.map((r) => r.id), ['r-small']);
  assert.equal(await bcrypt.compare('reset-pw', db.users[0].passwordHash), true);
});

test('unknown role IDs are refused', async () => {
  const db = fakeDb();
  await assert.rejects(updateUser('u-alice', { roleIds: ['nope'] }, db.principal('u-root'), db), status(400));
});

test('only a super-admin can change or delete a super-admin account', async () => {
  const db = fakeDb();
  const mgr = db.principal('u-mgr');
  await assert.rejects(updateUser('u-root', { password: 'taken-over' }, mgr, db), status(403));
  await assert.rejects(deleteUser('u-root', mgr, db), status(403));
  assert.equal(await bcrypt.compare('root-pw', db.users[2].passwordHash), true);
  assert.equal(db.users.length, 4);
});

test('a super-admin can assign any role', async () => {
  const db = fakeDb();
  const user = await updateUser('u-alice', { roleIds: ['r-admin'] }, db.principal('u-root'), db);
  assert.deepEqual(user.customRoles.map((r) => r.id), ['r-admin']);
});

test('an API token with users:edit is held to its own permissions', async () => {
  const db = fakeDb();
  const token = { type: 'api_token', userId: 'u-mgr', permissions: ['users:edit'] };
  await assert.rejects(updateUser('u-alice', { roleIds: ['r-viewer'] }, token, db), status(403));
});

// --- Roles -----------------------------------------------------------------

test('a role editor cannot add permissions they do not hold to a role', async () => {
  const db = fakeDb();
  const mgr = db.principal('u-mgr');
  await assert.rejects(
    updateRole('r-usermgr', { permissions: [...USER_MANAGER.permissions, 'users:delete'] }, mgr, db),
    status(403)
  );
  assert.deepEqual(db.roles.find((r) => r.id === 'r-usermgr').permissions, USER_MANAGER.permissions);
  await assert.rejects(createRole({ name: 'Mine', permissions: ['settings:edit'] }, mgr, db), status(403));
});

test('a role editor cannot edit a role stronger than their own', async () => {
  const db = fakeDb();
  await assert.rejects(updateRole('r-admin', { name: 'Renamed' }, db.principal('u-mgr'), db), status(403));
  assert.equal(db.roles.find((r) => r.id === 'r-admin').name, 'Admin');
});

test('a role editor can define roles within their own permissions', async () => {
  const db = fakeDb();
  const role = await createRole({ name: 'Viewer2', permissions: ['users:view'] }, db.principal('u-mgr'), db);
  assert.deepEqual(role.permissions, ['users:view']);
});
