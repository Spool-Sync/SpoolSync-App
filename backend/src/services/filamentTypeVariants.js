// The colour variants offered for a brand, material and filament name: the
// Open Filament Database's, plus the custom filament types kept here. Pure, so
// the tests can hold it.

const eq = (v) => ({ equals: String(v), mode: 'insensitive' });
const key = (v) => `${v.name ?? ''}\u0000${v.color ?? ''}`.toLowerCase();

/** The Prisma filter for the custom types of a brand, material and (optional) name. */
export function customVariantWhere({ brand, material, name }) {
  return {
    custom: true,
    brand: eq(brand),
    material: eq(material),
    ...(name && { name: eq(name) }),
  };
}

/**
 * OFDB variants followed by the custom rows. A custom row replaces an OFDB
 * variant of the same name and colour: it has a filamentTypeId and the
 * weights and temperatures its owner entered.
 */
export function mergeVariants(ofdbRows, customRows) {
  const taken = new Set(customRows.map(key));
  return [...ofdbRows.filter((v) => !taken.has(key(v))), ...customRows];
}
