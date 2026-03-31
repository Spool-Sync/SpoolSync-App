/**
 * GCode / BGCode metadata parser
 *
 * Extracts print metadata (printer model, materials per tool, estimated print
 * time, total filament usage) from .gcode and .bgcode files.
 */
import { inflateSync } from 'zlib';

// BGCode magic bytes: 'gcde'
const BGCODE_MAGIC = Buffer.from([0x67, 0x63, 0x64, 0x65]);
const BGCODE_SLICER_METADATA_BLOCK = 2;

export function parseFile(buffer, filename) {
  if (/\.bgcode$/i.test(filename)) return parseBgcode(buffer);
  return parseGcode(buffer);
}

function parseGcode(buffer) {
  // Only scan first 128 KB — metadata comments are always near the top
  const raw = buffer.toString('utf8', 0, Math.min(buffer.length, 131072));
  const kv = {};
  for (const line of raw.split('\n')) {
    if (!line.startsWith(';')) continue;
    const content = line.slice(1).trim();
    const eq = content.indexOf('=');
    if (eq === -1) continue;
    const key = content.slice(0, eq).trim();
    const val = content.slice(eq + 1).trim();
    if (key) kv[key] = val;
  }
  return buildMetadata(kv);
}

function parseBgcode(buffer) {
  if (buffer.length < 7 || !buffer.subarray(0, 4).equals(BGCODE_MAGIC)) return {};

  // File header: magic(4) + version(2) + checksum_type(1)
  const checksumType = buffer[6];
  const checksumSize = checksumType === 0 ? 0 : 4;

  let offset = 7;
  while (offset + 8 <= buffer.length) {
    const blockType = buffer.readUInt16LE(offset);
    const compression = buffer.readUInt16LE(offset + 2);
    const uncompressedSize = buffer.readUInt32LE(offset + 4);

    let dataSize, dataOffset;
    if (compression !== 0) {
      if (offset + 12 > buffer.length) break;
      dataSize = buffer.readUInt32LE(offset + 8);
      dataOffset = offset + 12;
    } else {
      dataSize = uncompressedSize;
      dataOffset = offset + 8;
    }

    if (dataOffset + dataSize + checksumSize > buffer.length) break;

    if (blockType === BGCODE_SLICER_METADATA_BLOCK) {
      const raw = buffer.subarray(dataOffset, dataOffset + dataSize);
      let data;
      try {
        data = compression !== 0 ? inflateSync(raw) : raw;
      } catch {
        break;
      }
      const kv = {};
      for (const line of data.toString('utf8').split('\n')) {
        const eq = line.indexOf('=');
        if (eq !== -1) kv[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
      }
      return buildMetadata(kv);
    }

    offset = dataOffset + dataSize + checksumSize;
  }
  return {};
}

function buildMetadata(kv) {
  const printerModel = kv['printer_model']?.trim() || null;

  const materials = (kv['filament_type'] || '').split(';').filter(Boolean);
  const colors = (kv['filament_colour'] || kv['filament_color'] || '').split(';').filter(Boolean);

  const tools = materials.length > 0
    ? materials.map((material, i) => ({ tool: i, material: material || null, color: colors[i] || null }))
    : null;

  // Sum per-tool grams (semicolon-separated or single value)
  const filamentUsedStr = kv['filament used [g]'] || '';
  const filamentUsed = filamentUsedStr
    ? filamentUsedStr.split(';').reduce((sum, v) => { const n = parseFloat(v); return isNaN(n) ? sum : sum + n; }, 0) || null
    : null;

  return {
    printerModel,
    tools,
    estimatedTime: parseTimeString(kv['estimated printing time (normal mode)'] || kv['print_time'] || ''),
    filamentUsed,
  };
}

function parseTimeString(str) {
  if (!str) return null;
  let seconds = 0;
  const h = str.match(/(\d+)h/);
  const m = str.match(/(\d+)m/);
  const s = str.match(/(\d+)s/);
  if (h) seconds += parseInt(h[1]) * 3600;
  if (m) seconds += parseInt(m[1]) * 60;
  if (s) seconds += parseInt(s[1]);
  return seconds > 0 ? seconds : null;
}
