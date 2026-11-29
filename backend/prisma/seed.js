// Seeds the system roles (Administrator, Editor, Viewer), resetting their
// permissions to the defaults. If the database has no users, it also creates the
// first administrator with a random password and prints it once, the same as the
// first start of the server does. There is no fixed default password.
//
// To add another administrator later, use: npm run create-admin -- --email <email>

import { PrismaClient } from '@prisma/client';
import { ensureInitialAdmin, ensureSystemRoles } from '../src/services/bootstrapService.js';

const prisma = new PrismaClient();

async function main() {
  await ensureSystemRoles(prisma, { refresh: true });
  console.log('Seeded 3 default roles: Administrator, Editor, Viewer');

  const admin = await ensureInitialAdmin(prisma);
  if (!admin) console.log('Users already exist, so no administrator was created.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
