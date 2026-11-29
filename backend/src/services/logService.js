import { PrismaClient } from '@prisma/client';
import { redactText, redactValue } from '../utils/redact.js';

const prisma = new PrismaClient();

const MAX_LOGS = 2000;

// Secrets are removed before an entry is stored, and again when entries are
// read, so rows stored before redaction existed do not show them either.
export function redactLog(log) {
  return { ...log, message: redactText(log.message), meta: log.meta == null ? log.meta : redactValue(log.meta) };
}

export async function saveLog({ level, message, platform, meta, socketId }) {
  const log = await prisma.appLog.create({
    data: {
      level,
      message: redactText(String(message ?? '')),
      platform: platform ?? null,
      meta: meta == null ? null : redactValue(meta),
      socketId: socketId ?? null,
    },
  });

  // Prune oldest entries if over the cap (fire-and-forget)
  prisma.appLog.count().then((count) => {
    if (count > MAX_LOGS) {
      prisma.appLog
        .findMany({ orderBy: { createdAt: 'asc' }, take: count - MAX_LOGS, select: { logId: true } })
        .then((old) => prisma.appLog.deleteMany({ where: { logId: { in: old.map((r) => r.logId) } } }))
        .catch(() => {});
    }
  }).catch(() => {});

  return log;
}

export async function getLogs({ level, platform, search, limit = 200, before } = {}) {
  const where = {};
  if (level) where.level = level;
  if (platform) where.platform = platform;
  if (search) where.message = { contains: search, mode: 'insensitive' };
  if (before) where.createdAt = { lt: new Date(before) };

  const take = Math.min(Math.max(Number.parseInt(limit, 10) || 200, 1), 2000);
  const logs = await prisma.appLog.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take,
  });
  return logs.map(redactLog);
}

export async function clearLogs() {
  return prisma.appLog.deleteMany();
}
