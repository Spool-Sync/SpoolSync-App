import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const MAX_LOGS = 2000;

export async function saveLog({ level, message, platform, meta, socketId }) {
  const log = await prisma.appLog.create({
    data: { level, message, platform: platform ?? null, meta: meta ?? null, socketId: socketId ?? null },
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

  return prisma.appLog.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: Number(limit),
  });
}

export async function clearLogs() {
  return prisma.appLog.deleteMany();
}
