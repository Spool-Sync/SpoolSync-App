// SpoolSync ↔ PrusaSlicer integration backend.
// Auth: issues a long-lived (~30 day) bearer token the slicer reuses until expiry.
// Catalog: serves the filament catalog as a Material → Manufacturer → Color cascade
// (the same shape the on-printer wizard and the slicer's picker use).
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const prisma = new PrismaClient();

// Long-lived token for the desktop slicer (vs the short web session token).
const SLICER_TOKEN_TTL = process.env.SLICER_TOKEN_TTL || '30d';

export async function loginSlicer({ email, password }) {
  if (!email || !password) {
    const err = new Error('email and password are required');
    err.status = 400;
    throw err;
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
    const err = new Error('Invalid email or password');
    err.status = 401;
    throw err;
  }
  const token = jwt.sign({ sub: user.userId, scope: 'slicer' }, process.env.JWT_SECRET, {
    expiresIn: SLICER_TOKEN_TTL,
  });
  const decoded = jwt.decode(token);
  const expiresAt = decoded?.exp ? new Date(decoded.exp * 1000).toISOString() : null;
  return {
    token,
    expiresAt,
    user: { userId: user.userId, email: user.email, username: user.username },
  };
}

// Build the Material → Manufacturer → Color tree from the filament catalog.
export async function buildCatalog() {
  const rows = await prisma.filamentType.findMany({
    select: { name: true, brand: true, material: true, color: true, colorHex: true },
  });
  const materials = new Map(); // material -> Map(brand -> color[])
  for (const r of rows) {
    const material = r.material || 'Other';
    const brand = r.brand || 'Generic';
    if (!materials.has(material)) materials.set(material, new Map());
    const brands = materials.get(material);
    if (!brands.has(brand)) brands.set(brand, []);
    brands.get(brand).push({ name: r.color || r.name, hex: r.colorHex || null });
  }
  const sortByKey = (a, b) => String(a[0]).localeCompare(String(b[0]));
  return {
    materials: [...materials.entries()].sort(sortByKey).map(([material, brands]) => ({
      material,
      manufacturers: [...brands.entries()].sort(sortByKey).map(([name, colors]) => ({
        name,
        colors: colors.sort((a, b) => String(a.name).localeCompare(String(b.name))),
      })),
    })),
  };
}
