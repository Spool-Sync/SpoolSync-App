import { PrismaClient } from '@prisma/client';
import { randomBytes } from 'crypto';
import { getIO } from '../websocket/index.js';
import { hashToken } from './apiTokenService.js';
import * as spoolHolderService from './spoolHolderService.js';
import * as presence from './esp32Presence.js';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();

// Known I2C devices and how they expand to logical channels
const I2C_DEVICE_MAP = {
  0x48: { type: 'ADS1115', subChannels: 4, capability: 'LOAD_CELL' },
  0x49: { type: 'ADS1115', subChannels: 4, capability: 'LOAD_CELL' },
  0x4A: { type: 'ADS1115', subChannels: 4, capability: 'LOAD_CELL' },
  0x4B: { type: 'ADS1115', subChannels: 4, capability: 'LOAD_CELL' },
  0x24: { type: 'PN532',   subChannels: 1, capability: 'NFC' },
  0x29: { type: 'PN532',   subChannels: 1, capability: 'NFC' },
  0x70: { type: 'TCA9548A', subChannels: 8, capability: 'MUX' },
  0x71: { type: 'TCA9548A', subChannels: 8, capability: 'MUX' },
  0x72: { type: 'TCA9548A', subChannels: 8, capability: 'MUX' },
  0x73: { type: 'TCA9548A', subChannels: 8, capability: 'MUX' },
};

function expandHx711Channels(hx711Channels) {
  // HX711 is not I2C — channels are identified by their index only
  return hx711Channels.map((ch) => ({
    i2cAddress: null,
    deviceType: 'HX711',
    subChannel: ch,
    suggestedChannel: ch,
    capability: 'LOAD_CELL',
  }));
}

function expandMfrc522Channels(mfrc522Channels) {
  // MFRC522 is SPI — one reader per channel index
  return mfrc522Channels.map((ch) => ({
    i2cAddress: null,
    deviceType: 'MFRC522',
    subChannel: ch,
    suggestedChannel: ch,
    capability: 'NFC',
  }));
}

function expandI2cScan(i2cScan) {
  const channels = [];
  let loadCellChannel = 0;
  let nfcChannel = 0;

  for (const device of i2cScan) {
    const known = I2C_DEVICE_MAP[device.address];
    if (!known || known.capability === 'MUX') {
      channels.push({
        i2cAddress: device.address,
        deviceType: known?.type ?? 'UNKNOWN',
        subChannel: 0,
        suggestedChannel: null,
        capability: known?.capability ?? 'UNKNOWN',
      });
      continue;
    }
    for (let sub = 0; sub < known.subChannels; sub++) {
      channels.push({
        i2cAddress: device.address,
        deviceType: known.type,
        subChannel: sub,
        suggestedChannel: known.capability === 'LOAD_CELL' ? loadCellChannel++ : nfcChannel++,
        capability: known.capability,
      });
    }
  }
  return channels;
}

// ── Device credential ─────────────────────────────────────────────────────────
// Each device holds a `dev_` + 40 hex token. Only its SHA-256 is stored, in
// deviceTokenHash; the raw token is returned once, when it is (re)generated.

export const DEVICE_TOKEN_PREFIX = 'dev_';

function generateRawDeviceToken() {
  return DEVICE_TOKEN_PREFIX + randomBytes(20).toString('hex');
}

/**
 * A device as the API and the WebSocket show it: never the token hash, plus
 * `online` — whether the board has a live WebSocket connection right now.
 */
export function sanitize(device) {
  if (!device) return device;
  // eslint-disable-next-line no-unused-vars
  const { deviceTokenHash, ...rest } = device;
  return { ...rest, hasDeviceToken: !!deviceTokenHash, online: presence.isOnline(device.deviceId) };
}

/**
 * A device socket opened or closed. On the online/offline transition, stamps
 * lastSeen and broadcasts `esp32Device:presence` { deviceId, online, lastSeen }.
 */
export async function setPresence(deviceId, socketId, isConnected) {
  const changed = isConnected ? presence.connected(deviceId, socketId) : presence.disconnected(deviceId, socketId);
  if (!changed) return;
  const lastSeen = new Date();
  logger.info(`[esp32] device=${deviceId} ${isConnected ? 'online' : 'offline'}`);
  try {
    await prisma.esp32Device.update({ where: { deviceId }, data: { lastSeen } });
  } catch (err) {
    // The device may have been deleted while connected.
    logger.debug(`[esp32] lastSeen update for device=${deviceId} skipped: ${err.message}`);
  }
  getIO()?.emit('esp32Device:presence', { deviceId, online: presence.isOnline(deviceId), lastSeen });
}

/**
 * The device a raw `dev_…` token belongs to, or null. A device whose token
 * was never generated cannot be matched.
 */
export async function validateDeviceToken(rawToken) {
  if (typeof rawToken !== 'string' || !rawToken.startsWith(DEVICE_TOKEN_PREFIX)) return null;
  const device = await prisma.esp32Device.findUnique({ where: { deviceTokenHash: hashToken(rawToken) } });
  return device ?? null;
}

/** Issue a new token for the device, replacing any old one. Returns the raw token. */
export async function regenerateToken(deviceId) {
  const raw = generateRawDeviceToken();
  await prisma.esp32Device.update({ where: { deviceId }, data: { deviceTokenHash: hashToken(raw) } });
  logger.info(`[esp32] device token (re)generated for device=${deviceId}`);
  return raw;
}

// Fields a client may set; the token hash only changes through regenerateToken.
function writable({ name, uniqueDeviceId, ipAddress } = {}) {
  return {
    ...(name !== undefined && { name }),
    ...(uniqueDeviceId !== undefined && { uniqueDeviceId }),
    ...(ipAddress !== undefined && { ipAddress }),
  };
}

/** Register a device. Returns the device plus its one-time `deviceToken`. */
export async function create(data) {
  const raw = generateRawDeviceToken();
  const device = await prisma.esp32Device.create({
    data: { ...writable(data), deviceTokenHash: hashToken(raw) },
  });
  getIO()?.emit('esp32Device:created', sanitize(device));
  return { ...sanitize(device), deviceToken: raw };
}

export async function list() {
  const devices = await prisma.esp32Device.findMany({
    include: { spoolHolders: { select: { spoolHolderId: true, name: true, channel: true } } },
    orderBy: { name: 'asc' },
  });
  return devices.map(sanitize);
}

export async function getById(deviceId) {
  const device = await prisma.esp32Device.findUniqueOrThrow({
    where: { deviceId },
    include: { spoolHolders: { select: { spoolHolderId: true, name: true, channel: true } } },
  });
  return sanitize(device);
}

/** The device with this firmware ID, or null. */
export async function findByUniqueDeviceId(uniqueDeviceId) {
  if (typeof uniqueDeviceId !== 'string' || !uniqueDeviceId) return null;
  return prisma.esp32Device.findUnique({ where: { uniqueDeviceId } });
}

export async function update(deviceId, data) {
  const device = await prisma.esp32Device.update({ where: { deviceId }, data: writable(data) });
  const out = sanitize(device);
  getIO()?.emit('esp32Device:updated', out);
  return out;
}

export async function remove(deviceId) {
  await prisma.esp32Device.delete({ where: { deviceId } });
  getIO()?.emit('esp32Device:deleted', { deviceId });
}

/**
 * Whether reports without a device token are still accepted from devices that
 * have never had one generated. Off by default; a stop-gap for firmware that
 * predates device tokens (ESP32_ALLOW_LEGACY_REPORTS=true).
 */
export function legacyReportsAllowed() {
  return process.env.ESP32_ALLOW_LEGACY_REPORTS === 'true';
}

/**
 * The device a report may write to, or null when it must be refused.
 *   - a device token: its own device; a mismatching uniqueDeviceId is refused
 *   - no token: only with ESP32_ALLOW_LEGACY_REPORTS=true, and only for an
 *     already-registered device that has no token yet
 * Unknown devices are never created by a report.
 */
export async function authorizeReport({ deviceToken, uniqueDeviceId }) {
  if (deviceToken) {
    const device = await validateDeviceToken(deviceToken);
    if (!device) return null;
    if (uniqueDeviceId && uniqueDeviceId !== device.uniqueDeviceId) return null;
    return device;
  }
  if (!legacyReportsAllowed()) return null;
  const device = await findByUniqueDeviceId(uniqueDeviceId);
  if (!device || device.deviceTokenHash) return null;
  logger.warn(`[esp32:report] accepting a token-less legacy report for device=${uniqueDeviceId}; reflash it with a device token`);
  return sanitize(device);
}

/**
 * Apply a report to an already-authorised device record (see authorizeReport).
 */
export async function report(authorizedDevice, { ipAddress, channels = [], nfcReadings = [], i2cScan, hx711Channels, mfrc522Channels } = {}) {
  const uniqueDeviceId = authorizedDevice.uniqueDeviceId;
  if (!Array.isArray(channels)) channels = [];
  if (!Array.isArray(nfcReadings)) nfcReadings = [];
  let detectedChannels;
  if (i2cScan !== undefined || hx711Channels !== undefined || mfrc522Channels !== undefined) {
    detectedChannels = [
      ...expandI2cScan(Array.isArray(i2cScan) ? i2cScan : []),
      ...expandHx711Channels(Array.isArray(hx711Channels) ? hx711Channels : []),
      ...expandMfrc522Channels(Array.isArray(mfrc522Channels) ? mfrc522Channels : []),
    ];
  }

  const device = await prisma.esp32Device.update({
    where: { deviceId: authorizedDevice.deviceId },
    data: {
      lastSeen: new Date(),
      ...(typeof ipAddress === 'string' && ipAddress && { ipAddress }),
      ...(detectedChannels !== undefined && { detectedChannels }),
    },
  });

  logger.info(`[esp32:report] device=${uniqueDeviceId} (${device.deviceId}) channels=${channels.length} nfcReadings=${nfcReadings.length}`);

  for (const ch of channels) {
    // -1 is the HX711 error sentinel (unconnected channel or read failure)
    if (ch.raw_adc === -1) {
      logger.debug(`[esp32:report] channel=${ch.channel} raw_adc=-1 (sentinel, skipping)`);
      continue;
    }

    const holder = await prisma.spoolHolder.findFirst({
      where: { esp32DeviceId: device.deviceId, channel: ch.channel },
      select: { spoolHolderId: true, loadCellOffset: true, loadCellScale: true },
    });
    if (!holder) {
      logger.debug(`[esp32:report] channel=${ch.channel} raw_adc=${ch.raw_adc} — no holder matched`);
      continue;
    }

    let weight_g;
    if (ch.raw_adc !== undefined) {
      // Server-side calibration: apply offset/scale stored on the holder
      const offset = holder.loadCellOffset ?? 0;
      const scale  = holder.loadCellScale  ?? 1;
      weight_g = (ch.raw_adc - offset) / scale;
      logger.info(`[esp32:report] channel=${ch.channel} holder=${holder.spoolHolderId} raw_adc=${ch.raw_adc} offset=${offset} scale=${scale} → weight_g=${weight_g.toFixed(1)}`);
    } else if (ch.weight_g !== undefined) {
      // Legacy firmware that applies calibration on-device
      weight_g = ch.weight_g;
      logger.info(`[esp32:report] channel=${ch.channel} holder=${holder.spoolHolderId} weight_g=${weight_g} (legacy on-device calibration)`);
    }

    if (weight_g !== undefined) {
      await spoolHolderService.updateSensorData(holder.spoolHolderId, {
        weight_g,
        ...(ch.raw_adc !== undefined && { raw_adc: ch.raw_adc }),
      });
    }
  }

  for (const nfc of nfcReadings) {
    const holder = await prisma.spoolHolder.findFirst({
      where: { esp32DeviceId: device.deviceId, nfcReaderChannel: nfc.channel },
    });
    if (holder) {
      logger.info(`[esp32:report] nfc channel=${nfc.channel} holder=${holder.spoolHolderId} tag=${nfc.nfcTagId || '(none)'}`);
      // Empty string means no card present — pass null to clear the holder's tag
      await spoolHolderService.updateSensorData(holder.spoolHolderId, { nfcTagId: nfc.nfcTagId || null });
    } else {
      logger.debug(`[esp32:report] nfc channel=${nfc.channel} tag=${nfc.nfcTagId || '(none)'} — no holder matched`);
    }
  }

  return sanitize(device);
}
