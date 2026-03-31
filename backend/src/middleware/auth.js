import { Strategy as JwtStrategy, ExtractJwt } from 'passport-jwt';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import passport from 'passport';
import { validateToken, validatePrinterToken } from '../services/apiTokenService.js';

const prisma = new PrismaClient();

export function configurePassport(passport) {
  const opts = {
    jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
    secretOrKey: process.env.JWT_SECRET,
  };

  passport.use(
    new JwtStrategy(opts, async (jwtPayload, done) => {
      try {
        const user = await prisma.user.findUnique({
          where: { userId: jwtPayload.sub },
          include: { customRoles: true },
        });
        if (!user) return done(null, false);
        return done(null, { type: 'user', ...user });
      } catch (err) {
        return done(err, false);
      }
    })
  );
}

/**
 * Authenticate via JWT bearer token OR a long-lived API token (ss_… prefix).
 * Sets req.user to either:
 *   { type: 'user', userId, isSuperAdmin, customRoles, … }   — JWT login
 *   { type: 'api_token', tokenId, name, permissions, userId } — API token
 */
export async function authenticate(req, res, next) {
  const authHeader = req.headers['authorization'] ?? '';
  const raw = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

  if (!raw) return res.status(401).json({ message: 'Unauthorized' });

  // --- API token (ss_ prefix) ---
  if (raw.startsWith('ss_')) {
    const record = await validateToken(raw);
    if (!record) return res.status(401).json({ message: 'Invalid or expired API token' });
    req.user = { type: 'api_token', ...record };
    return next();
  }

  // --- JWT ---
  try {
    const payload = jwt.verify(raw, process.env.JWT_SECRET);
    const user = await prisma.user.findUnique({
      where: { userId: payload.sub },
      include: { customRoles: true },
    });
    if (!user) return res.status(401).json({ message: 'Unauthorized' });
    req.user = { type: 'user', ...user };
    return next();
  } catch {
    return res.status(401).json({ message: 'Unauthorized' });
  }
}

// For endpoints where the browser can't set an Authorization header (e.g. <img> src, SSE)
// Accepts the JWT via ?token= query param instead (no API token support for browser endpoints).
export async function authenticateQuery(req, res, next) {
  const token = req.query.token;
  if (!token) return res.status(401).json({ message: 'Unauthorized' });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await prisma.user.findUnique({
      where: { userId: payload.sub },
      include: { customRoles: true },
    });
    if (!user) return res.status(401).json({ message: 'Unauthorized' });
    req.user = { type: 'user', ...user };
    next();
  } catch {
    res.status(401).json({ message: 'Unauthorized' });
  }
}

/**
 * Authenticate a printer callback request via X-Printer-Token header.
 * Sets req.printer to the Printer record on success.
 */
export async function authenticatePrinterToken(req, res, next) {
  const raw = req.headers['x-printer-token'];
  if (!raw) return res.status(401).json({ message: 'Unauthorized' });
  const printer = await validatePrinterToken(raw);
  if (!printer) return res.status(401).json({ message: 'Invalid printer token' });
  req.printer = printer;
  next();
}

/**
 * Check that the authenticated principal has all the specified permissions.
 * Works for both user sessions (via customRoles) and API tokens (via permissions[]).
 */
export function requirePermission(...perms) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Unauthorized' });

    if (req.user.type === 'user') {
      if (req.user.isSuperAdmin) return next();
      const userPerms = new Set(req.user.customRoles.flatMap((r) => r.permissions));
      if (perms.every((p) => userPerms.has(p))) return next();
    } else if (req.user.type === 'api_token') {
      const tokenPerms = new Set(req.user.permissions);
      if (perms.every((p) => tokenPerms.has(p))) return next();
    }

    return res.status(403).json({ message: 'Forbidden' });
  };
}
