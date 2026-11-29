import { PrismaClient } from '@prisma/client';
import { ALL_PERMISSIONS } from '../utils/permissions.js';
import { assertMayDefineRole } from '../utils/userAccess.js';

const prisma = new PrismaClient();

export async function listRoles() {
  return prisma.customRole.findMany({
    orderBy: { name: 'asc' },
    include: { _count: { select: { users: true } } },
  });
}

export async function getRoleById(id) {
  return prisma.customRole.findUniqueOrThrow({ where: { id } });
}

export async function createRole({ name, description, permissions }, actor, db = prisma) {
  const validPerms = (Array.isArray(permissions) ? permissions : []).filter((p) => ALL_PERMISSIONS.includes(p));
  assertMayDefineRole(actor, validPerms);
  return db.customRole.create({
    data: { name, description, permissions: validPerms },
  });
}

export async function updateRole(id, { name, description, permissions }, actor, db = prisma) {
  const existing = await db.customRole.findUniqueOrThrow({ where: { id } });
  const data = {};
  if (name !== undefined) data.name = name;
  if (description !== undefined) data.description = description;
  if (permissions !== undefined) {
    data.permissions = (Array.isArray(permissions) ? permissions : []).filter((p) => ALL_PERMISSIONS.includes(p));
  }
  // Editing a role at all (even its name) is refused when it carries more than the caller holds.
  assertMayDefineRole(actor, data.permissions, existing);
  return db.customRole.update({ where: { id }, data });
}

export async function deleteRole(id) {
  const role = await prisma.customRole.findUniqueOrThrow({
    where: { id },
    include: { _count: { select: { users: true } } },
  });
  if (role.isSystem) {
    const err = new Error('System roles cannot be deleted');
    err.status = 400;
    throw err;
  }
  if (role._count.users > 0) {
    const err = new Error('Cannot delete a role that still has users assigned');
    err.status = 400;
    throw err;
  }
  await prisma.customRole.delete({ where: { id } });
}
