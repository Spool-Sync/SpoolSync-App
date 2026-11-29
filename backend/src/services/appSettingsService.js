/**
 * App-wide settings, stored in a single AppSettings row (id = 1).
 *
 * `registrationEnabled` decides whether anyone may create an account through
 * the public POST /users/register. It is false unless an administrator turns it
 * on. A missing row reads as the defaults.
 *
 * `db` is a parameter so tests can pass an in-memory stand-in for Prisma.
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const SINGLETON_ID = 1;
const DEFAULTS = Object.freeze({ registrationEnabled: false });

function serialize(row) {
  return { registrationEnabled: row?.registrationEnabled === true };
}

export async function getSettings(db = prisma) {
  const row = await db.appSettings.findUnique({ where: { id: SINGLETON_ID } });
  return serialize(row ?? DEFAULTS);
}

export async function isRegistrationEnabled(db = prisma) {
  return (await getSettings(db)).registrationEnabled;
}

/** Update the settings. Only known fields are accepted; types are checked. */
export async function updateSettings(body, db = prisma) {
  const data = {};
  if (body?.registrationEnabled !== undefined) {
    if (typeof body.registrationEnabled !== 'boolean') {
      const err = new Error('registrationEnabled must be a boolean');
      err.status = 400;
      throw err;
    }
    data.registrationEnabled = body.registrationEnabled;
  }
  const row = await db.appSettings.upsert({
    where: { id: SINGLETON_ID },
    create: { id: SINGLETON_ID, ...DEFAULTS, ...data },
    update: data,
  });
  return serialize(row);
}
