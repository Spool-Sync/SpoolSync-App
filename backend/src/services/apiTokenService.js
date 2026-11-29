/**
 * API Token Service
 *
 * Manages long-lived API tokens for external integrations and automation.
 * Tokens are never stored in plain text — only a SHA-256 hex digest is kept.
 * The raw token is returned exactly once on creation and cannot be recovered.
 *
 * Token format:  ss_<40 random hex chars>
 * Prefix stored: first 12 chars (e.g. "ss_a1b2c3d4ef") for display/revocation.
 */

import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();

/** SHA-256 hex digest of a token string. */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

/** Generate a new raw API token. */
function generateRawToken() {
  return 'ss_' + randomBytes(20).toString('hex'); // "ss_" + 40 hex chars
}

/**
 * Create a new API token.
 * @param {string} name         - Human-readable label
 * @param {string[]} permissions - Permission strings (same vocab as CustomRole)
 * @param {string|null} userId  - Owning user; null for service/system tokens
 * @param {Date|null} expiresAt - Optional expiry
 * @returns {{ token: string, record: ApiToken }}  raw token (show once!) + DB record
 */
export async function createToken({ name, permissions, userId = null, expiresAt = null }) {
  const raw = generateRawToken();
  const prefix = raw.slice(0, 12);
  const tokenHash = hashToken(raw);

  const record = await prisma.apiToken.create({
    data: { name, tokenHash, prefix, permissions, userId, expiresAt },
  });

  logger.info(`[apiToken] created token "${name}" (${prefix}…) for user=${userId ?? 'system'}`);
  return { token: raw, record };
}

/**
 * List all API tokens (hashes and raw tokens are never returned).
 * @param {string|null} userId - Filter to a specific user; null = all tokens
 */
export async function listTokens(userId = null) {
  return prisma.apiToken.findMany({
    where: userId ? { userId } : undefined,
    select: {
      tokenId: true, name: true, prefix: true, permissions: true,
      userId: true, lastUsedAt: true, expiresAt: true, createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });
}

/** One token by its DB ID, without its hash, or null. */
export async function getToken(tokenId) {
  return prisma.apiToken.findUnique({
    where: { tokenId },
    select: { tokenId: true, name: true, prefix: true, permissions: true, userId: true },
  });
}

/** Delete (revoke) a token by its DB ID. */
export async function deleteToken(tokenId) {
  await prisma.apiToken.delete({ where: { tokenId } });
  logger.info(`[apiToken] revoked token ${tokenId}`);
}

/**
 * Validate a raw API token string.
 * Updates lastUsedAt on success.
 * Returns the ApiToken record (without hash) on success, or null on failure.
 */
export async function validateToken(rawToken) {
  if (!rawToken?.startsWith('ss_')) return null;
  const tokenHash = hashToken(rawToken);
  const record = await prisma.apiToken.findUnique({
    where: { tokenHash },
    select: {
      tokenId: true, name: true, prefix: true, permissions: true,
      userId: true, expiresAt: true, lastUsedAt: true,
    },
  });
  if (!record) return null;
  if (record.expiresAt && record.expiresAt < new Date()) return null;

  // Update lastUsedAt in background (non-blocking)
  prisma.apiToken.update({ where: { tokenHash }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return record;
}

/**
 * Generate and store a printer callback token for the given printer.
 * Returns the raw token (show to printer once — store in firmware settings).
 * The token is also stored hashed in Printer.printerTokenHash.
 */
export async function generatePrinterToken(printerId) {
  const raw = 'prt_' + randomBytes(20).toString('hex'); // "prt_" + 40 hex chars
  const tokenHash = hashToken(raw);

  await prisma.printer.update({
    where: { printerId },
    data: { printerTokenHash: tokenHash },
  });

  logger.info(`[apiToken] printer token generated for printer=${printerId}`);
  return raw;
}

/**
 * Validate a printer callback token (from X-Printer-Token header).
 * Returns the Printer record on success, or null on failure.
 */
export async function validatePrinterToken(rawToken) {
  if (!rawToken?.startsWith('prt_')) return null;
  const tokenHash = hashToken(rawToken);
  const printer = await prisma.printer.findFirst({
    where: { printerTokenHash: tokenHash },
  });
  return printer ?? null;
}
