import Redis from 'ioredis';
import logger from '../middleware/logger.js';

let client = null;

function getClient() {
  if (client) return client;
  const url = process.env.VALKEY_URL;
  if (!url) return null;
  client = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  client.on('error', (err) => logger.warn(`[cache] ${err.message}`));
  return client;
}

export async function cacheGet(key) {
  try {
    const c = getClient();
    if (!c) return null;
    const val = await c.get(key);
    return val ? JSON.parse(val) : null;
  } catch {
    return null;
  }
}

export async function cacheSet(key, value, ttlSeconds = 600) {
  try {
    const c = getClient();
    if (!c) return;
    await c.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  } catch {
    // cache is best-effort — never throw
  }
}

export async function cacheDel(key) {
  try {
    const c = getClient();
    if (!c) return;
    await c.del(key);
  } catch {}
}
