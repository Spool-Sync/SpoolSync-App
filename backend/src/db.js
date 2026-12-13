// The one Prisma client of this process. Every PrismaClient keeps its own
// connection pool, so a second instance adds a second pool: import this one.
//
// DB_CONNECTION_LIMIT caps the pool (it overrides connection_limit in
// DATABASE_URL). Unset, Prisma's default applies: 2 × CPU cores + 1, counted
// from the node's cores, not the container's CPU limit.

import { PrismaClient } from '@prisma/client';

// DATABASE_URL with connection_limit set to DB_CONNECTION_LIMIT, or undefined
// when there is nothing to change.
export function datasourceUrl(env = process.env) {
  const limit = (env.DB_CONNECTION_LIMIT ?? '').trim();
  if (!limit) return undefined;
  if (!/^[1-9]\d*$/.test(limit)) {
    throw new Error(`DB_CONNECTION_LIMIT must be a positive whole number, got "${limit}"`);
  }
  if (!env.DATABASE_URL) return undefined;
  // Edited as text: re-serialising the URL could re-encode the password.
  const [base, query = ''] = env.DATABASE_URL.split(/\?(.*)/s);
  const params = query.split('&').filter((p) => p && !p.startsWith('connection_limit='));
  return `${base}?${[...params, `connection_limit=${limit}`].join('&')}`;
}

const url = datasourceUrl();

const prisma = new PrismaClient(url ? { datasources: { db: { url } } } : undefined);

export default prisma;
