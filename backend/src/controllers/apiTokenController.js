import * as apiTokenService from '../services/apiTokenService.js';

export async function list(req, res, next) {
  try {
    // Super-admins see all tokens; regular users only see their own.
    const userId = req.user.isSuperAdmin ? null : req.user.userId;
    res.json(await apiTokenService.listTokens(userId));
  } catch (err) { next(err); }
}

export async function create(req, res, next) {
  try {
    const { name, permissions = [], expiresAt = null } = req.body;
    if (!name) return res.status(400).json({ message: 'name is required' });

    const userId = req.user.type === 'user' ? req.user.userId : null;
    const { token, record } = await apiTokenService.createToken({ name, permissions, userId, expiresAt: expiresAt ? new Date(expiresAt) : null });

    // Return the raw token in the response body — this is the ONLY time it is visible.
    res.status(201).json({ ...record, token });
  } catch (err) { next(err); }
}

export async function remove(req, res, next) {
  try {
    await apiTokenService.deleteToken(req.params.tokenId);
    res.status(204).send();
  } catch (err) { next(err); }
}
