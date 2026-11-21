import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkRequested, grantable } from '../src/utils/tokenPermissions.js';

const viewer = { type: 'user', isSuperAdmin: false, customRoles: [{ permissions: ['spools:view', 'filament_types:view'] }] };
const admin = { type: 'user', isSuperAdmin: true, customRoles: [] };

test('no permissions asked for is an empty token', () => {
  assert.deepEqual(checkRequested(undefined, viewer), { ok: true, permissions: [] });
});

test('a user grants what their roles hold, once each', () => {
  const r = checkRequested(['spools:view', 'spools:view', 'filament_types:view'], viewer);
  assert.deepEqual(r, { ok: true, permissions: ['spools:view', 'filament_types:view'] });
});

test('a user cannot grant a permission they do not hold', () => {
  const r = checkRequested(['spools:view', 'spools:edit'], viewer);
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.deepEqual(r.permissions, ['spools:edit']);
});

test('a super-admin grants any known permission', () => {
  assert.equal(checkRequested(['spools:edit', 'users:delete'], admin).ok, true);
});

test('an unknown permission is refused, even for a super-admin', () => {
  const r = checkRequested(['spools:fly'], admin);
  assert.equal(r.status, 400);
  assert.deepEqual(r.permissions, ['spools:fly']);
});

test('permissions must be a list of strings', () => {
  assert.equal(checkRequested('spools:view', admin).status, 400);
  assert.equal(checkRequested([1], admin).status, 400);
});

test('a token makes tokens with at most its own permissions', () => {
  const token = { type: 'api_token', permissions: ['spools:view'] };
  assert.deepEqual([...grantable(token)], ['spools:view']);
  assert.equal(checkRequested(['spools:edit'], token).status, 403);
});

test('only the owner or a super-admin revokes a token', async () => {
  const { mayRevoke } = await import('../src/utils/tokenPermissions.js');
  const mine = { userId: 'u1' };
  const system = { userId: null };
  assert.equal(mayRevoke(mine, { type: 'user', userId: 'u1' }), true);
  assert.equal(mayRevoke(mine, { type: 'user', userId: 'u2' }), false);
  assert.equal(mayRevoke(mine, { type: 'api_token', userId: 'u1' }), true);
  assert.equal(mayRevoke(system, { type: 'user', userId: null }), false);
  assert.equal(mayRevoke(system, admin), true);
});
