// OpenPrintTag instance UUIDs.
//
// Prusa printers (and Prusa Connect) identify a tagged spool by its
// OpenPrintTag `instance_uuid`, while SpoolSync's `nfcTagId` is the chip UID.
// A tag may carry its instance_uuid explicitly (main-region key 0). When it
// does not, the spec derives it from the chip UID (section 3.2.1):
//
//   instance_uuid = UUIDv5(31062f81-b5bd-4f86-a5f8-46367e841508, uid bytes MSB first)
//
// https://github.com/OpenPrintTag/openprinttag-specification/blob/main/docs_src/nfc_data_format.md
import { createHash } from 'node:crypto';

const INSTANCE_NAMESPACE = '31062f81-b5bd-4f86-a5f8-46367e841508';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX_RE = /^(?:[0-9a-f]{2})+$/;
// ISO 14443 UIDs are 4, 7 or 10 bytes; ISO 15693 (NFC-V) UIDs are 8.
const UID_LENGTHS = new Set([4, 7, 8, 10]);
const NFCV_FIRST_BYTE = 0xe0;

/** A canonical lowercase UUID string, or null when `value` is not one. */
export function normalizeUuid(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return UUID_RE.test(v) ? v : null;
}

function uuidToBytes(uuid) {
  return Buffer.from(uuid.replace(/-/g, ''), 'hex');
}

function bytesToUuid(b) {
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** RFC 4122 UUIDv5 of `name` (bytes) in `namespace`. */
export function uuid5(namespace, name) {
  const b = Buffer.from(
    createHash('sha1').update(uuidToBytes(namespace)).update(name).digest().subarray(0, 16),
  );
  b[6] = (b[6] & 0x0f) | 0x50; // version 5
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  return bytesToUuid(b);
}

/**
 * The chip UID bytes, MSB first, from an nfcTagId such as "e0:04:01:08:66:2f:6f:bc".
 * Separators (":", "-", " ") are optional. An NFC-V UID read LSB first (last
 * byte 0xE0) is reversed, as the spec requires 0xE0 to be the first byte.
 * Returns null for anything that is not a plausible chip UID, such as a
 * serial number or text read off the tag.
 */
export function uidBytes(nfcTagId) {
  if (typeof nfcTagId !== 'string') return null;
  const hex = nfcTagId.trim().toLowerCase().replace(/[:\-\s]/g, '');
  if (!HEX_RE.test(hex)) return null;
  const b = Buffer.from(hex, 'hex');
  if (!UID_LENGTHS.has(b.length)) return null;
  if (b.length === 8 && b[0] !== NFCV_FIRST_BYTE && b[7] === NFCV_FIRST_BYTE) b.reverse();
  return b;
}

/** The instance_uuid the spec derives from a chip UID, or null. */
export function deriveInstanceUuid(nfcTagId) {
  const b = uidBytes(nfcTagId);
  return b ? uuid5(INSTANCE_NAMESPACE, b) : null;
}

/** The tag's explicit instance_uuid when valid, else the one derived from its UID. */
export function resolveInstanceUuid(explicit, nfcTagId) {
  return normalizeUuid(explicit) ?? deriveInstanceUuid(nfcTagId);
}

export const NFC_TAG_FORMATS = ['OPENPRINTTAG', 'NFC'];

/**
 * The tag format to store with a spool's tag. A client that read the tag says
 * which it is; a tag that carried its own instance_uuid is OpenPrintTag (only
 * OpenPrintTag data holds one). Otherwise it is unknown (null).
 */
export function resolveTagFormat(explicit, nfcTagId, explicitInstanceUuid) {
  if (!nfcTagId) return null;
  const format = typeof explicit === 'string' ? explicit.toUpperCase() : null;
  if (NFC_TAG_FORMATS.includes(format)) return format;
  if (normalizeUuid(explicitInstanceUuid)) return 'OPENPRINTTAG';
  return null;
}
