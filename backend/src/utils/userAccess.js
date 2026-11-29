import { grantable } from './tokenPermissions.js';

// Who may change what on a user account. Every write to a user goes through an
// explicit allow-list: request bodies are never spread into a Prisma update, so
// fields such as isSuperAdmin, provider or userId cannot be set from the API.

/** Fields a signed-in user may change on their own account (PUT /users/me). */
export const SELF_FIELDS = ['username', 'email', 'password', 'currentPassword'];

/** Fields a user admin may set on another account (POST /users, PUT /users/:userId). */
export const ADMIN_FIELDS = ['username', 'email', 'password', 'roleIds'];

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const STRING_FIELDS = ['username', 'email', 'password', 'currentPassword'];

/**
 * Returns the allowed fields of a request body. Any other field is refused with
 * 400 instead of being dropped, so a client that tries to set isSuperAdmin or
 * roleIds learns that it cannot.
 *
 * @param {unknown} body
 * @param {string[]} allowed
 * @returns {Record<string, unknown>}
 */
export function pickFields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Request body must be a JSON object');
  }
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) {
    throw httpError(400, `These fields cannot be set here: ${extra.join(', ')}`);
  }

  const out = {};
  for (const key of allowed) {
    if (body[key] !== undefined) out[key] = body[key];
  }
  for (const key of STRING_FIELDS) {
    if (!(key in out)) continue;
    if (typeof out[key] !== 'string' || (key !== 'currentPassword' && out[key].trim() === '')) {
      throw httpError(400, `${key} must be a non-empty string`);
    }
  }
  if ('roleIds' in out) {
    if (!Array.isArray(out.roleIds) || out.roleIds.some((id) => typeof id !== 'string')) {
      throw httpError(400, 'roleIds must be a list of role IDs');
    }
    out.roleIds = [...new Set(out.roleIds)];
  }
  return out;
}

const isSuperAdmin = (actor) => actor?.type === 'user' && actor.isSuperAdmin === true;

/**
 * A super-admin account can only be changed or deleted by a super-admin.
 * Otherwise anyone with users:edit could reset its password and take it over.
 */
export function assertMayManageUser(actor, target) {
  if (target?.isSuperAdmin && !isSuperAdmin(actor)) {
    throw httpError(403, 'Only a super-admin can change a super-admin account');
  }
}

/**
 * Checks a change of a user's roles. A non-super-admin may only add or remove
 * roles whose permissions they hold themselves, so nobody can hand out (to
 * others or to themselves) more than they have.
 *
 * @param {object} actor             - req.user
 * @param {string[]} currentRoleIds  - the user's roles now ([] for a new user)
 * @param {string[]} nextRoleIds     - the roles asked for
 * @param {{ id: string, permissions: string[] }[]} roles - the role records for both lists
 */
export function assertMayAssignRoles(actor, currentRoleIds, nextRoleIds, roles) {
  const byId = new Map(roles.map((r) => [r.id, r]));
  const unknown = nextRoleIds.filter((id) => !byId.has(id));
  if (unknown.length) throw httpError(400, `Unknown role IDs: ${unknown.join(', ')}`);
  if (isSuperAdmin(actor)) return;

  const current = new Set(currentRoleIds);
  const next = new Set(nextRoleIds);
  const changed = [...nextRoleIds.filter((id) => !current.has(id)), ...currentRoleIds.filter((id) => !next.has(id))];

  const mayGrant = grantable(actor);
  const tooStrong = changed
    .map((id) => byId.get(id))
    .filter((role) => role && (role.permissions ?? []).some((p) => !mayGrant.has(p)));
  if (tooStrong.length) {
    throw httpError(
      403,
      `You cannot assign or remove roles with permissions you do not hold: ${tooStrong.map((r) => r.name ?? r.id).join(', ')}`
    );
  }
}

/**
 * Checks a role create/update. A non-super-admin may only put permissions they
 * hold on a role, and may not edit a role that already carries more than they
 * hold.
 *
 * @param {object} actor
 * @param {string[]|undefined} permissions - the permissions asked for
 * @param {{ permissions: string[] }} [existing] - the role being edited
 */
export function assertMayDefineRole(actor, permissions, existing) {
  if (isSuperAdmin(actor)) return;
  const mayGrant = grantable(actor);
  const beyond = [...(permissions ?? []), ...(existing?.permissions ?? [])].filter((p) => !mayGrant.has(p));
  if (beyond.length) {
    throw httpError(403, `You cannot grant permissions you do not hold: ${[...new Set(beyond)].join(', ')}`);
  }
}
