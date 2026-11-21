import { ALL_PERMISSIONS } from './permissions.js';

/**
 * The permissions a principal may put on a new API token: every permission
 * for a super-admin, the permissions of the user's roles otherwise, and an API
 * token's own permissions when a token creates a token. A token can never
 * carry more than the one who made it.
 *
 * @param {object} principal - req.user, as authenticate sets it
 * @returns {Set<string>}
 */
export function grantable(principal) {
  if (!principal) return new Set();
  if (principal.type === 'user') {
    if (principal.isSuperAdmin) return new Set(ALL_PERMISSIONS);
    return new Set((principal.customRoles ?? []).flatMap((r) => r.permissions ?? []));
  }
  if (principal.type === 'api_token') return new Set(principal.permissions ?? []);
  return new Set();
}

/**
 * Whether a principal may revoke a token: a super-admin any token, anyone
 * else only the tokens they own. A token acts for the user who owns it, and
 * a system token (no owner) is revoked by a super-admin only.
 *
 * @param {{ userId: string|null }} record - the token to revoke
 * @param {object} principal               - req.user
 */
export function mayRevoke(record, principal) {
  if (!record || !principal) return false;
  if (principal.type === 'user' && principal.isSuperAdmin) return true;
  return record.userId != null && record.userId === principal.userId;
}

/**
 * Checks the permissions asked for on a new token.
 *
 * @param {unknown} requested - req.body.permissions
 * @param {object} principal  - req.user
 * @returns {{ ok: true, permissions: string[] } | { ok: false, status: number, message: string, permissions?: string[] }}
 */
export function checkRequested(requested, principal) {
  if (requested === undefined || requested === null) return { ok: true, permissions: [] };
  if (!Array.isArray(requested) || requested.some((p) => typeof p !== 'string')) {
    return { ok: false, status: 400, message: 'permissions must be a list of permission names' };
  }

  const permissions = [...new Set(requested)];
  const unknown = permissions.filter((p) => !ALL_PERMISSIONS.includes(p));
  if (unknown.length) {
    return { ok: false, status: 400, message: `unknown permissions: ${unknown.join(', ')}`, permissions: unknown };
  }

  const mayGrant = grantable(principal);
  const beyond = permissions.filter((p) => !mayGrant.has(p));
  if (beyond.length) {
    return {
      ok: false,
      status: 403,
      message: `you cannot grant permissions you do not hold: ${beyond.join(', ')}`,
      permissions: beyond,
    };
  }

  return { ok: true, permissions };
}
