import * as apiTokenService from '../services/apiTokenService.js';
import { checkRequested, mayRevoke } from '../utils/tokenPermissions.js';

export async function list(req, res, next) {
  try {
    // Super-admins see all tokens; regular users only see their own.
    const userId = req.user.isSuperAdmin ? null : req.user.userId;
    res.json(await apiTokenService.listTokens(userId));
  } catch (err) { next(err); }
}

export async function create(req, res, next) {
  try {
    const { name, expiresAt = null } = req.body;
    if (!name) return res.status(400).json({ message: 'name is required' });

    const checked = checkRequested(req.body.permissions, req.user);
    if (!checked.ok) {
      return res.status(checked.status).json({ message: checked.message, permissions: checked.permissions });
    }
    const { permissions } = checked;

    const userId = req.user.type === 'user' ? req.user.userId : null;
    const { token, record } = await apiTokenService.createToken({ name, permissions, userId, expiresAt: expiresAt ? new Date(expiresAt) : null });

    // Return the raw token in the response body — this is the ONLY time it is visible.
    res.status(201).json({ ...record, token });
  } catch (err) { next(err); }
}

export async function remove(req, res, next) {
  try {
    const record = await apiTokenService.getToken(req.params.tokenId);
    // A token someone else owns answers as absent, so ids cannot be probed.
    if (!record || !mayRevoke(record, req.user)) {
      return res.status(404).json({ message: 'No such API token' });
    }
    await apiTokenService.deleteToken(record.tokenId);
    res.status(204).send();
  } catch (err) { next(err); }
}
