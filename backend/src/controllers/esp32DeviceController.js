import * as esp32DeviceService from '../services/esp32DeviceService.js';

export async function create(req, res, next) {
  try {
    const device = await esp32DeviceService.create(req.body);
    res.status(201).json(device);
  } catch (err) {
    next(err);
  }
}

export async function list(req, res, next) {
  try {
    const devices = await esp32DeviceService.list();
    res.json(devices);
  } catch (err) {
    next(err);
  }
}

export async function getOne(req, res, next) {
  try {
    const device = await esp32DeviceService.getById(req.params.deviceId);
    res.json(device);
  } catch (err) {
    next(err);
  }
}

export async function update(req, res, next) {
  try {
    const device = await esp32DeviceService.update(req.params.deviceId, req.body);
    res.json(device);
  } catch (err) {
    next(err);
  }
}

export async function remove(req, res, next) {
  try {
    await esp32DeviceService.remove(req.params.deviceId);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

export async function regenerateToken(req, res, next) {
  try {
    await esp32DeviceService.getById(req.params.deviceId);
    const deviceToken = await esp32DeviceService.regenerateToken(req.params.deviceId);
    res.json({ deviceId: req.params.deviceId, deviceToken });
  } catch (err) {
    next(err);
  }
}

/** The device token a report carries: X-Device-Token, Bearer dev_…, or body.deviceToken. */
export function deviceTokenFrom(req) {
  const header = req.headers['x-device-token'];
  if (typeof header === 'string' && header) return header;
  const auth = req.headers['authorization'] ?? '';
  if (auth.startsWith('Bearer dev_')) return auth.slice(7);
  const body = req.body?.deviceToken;
  return typeof body === 'string' && body ? body : null;
}

export async function report(req, res, next) {
  try {
    const { uniqueDeviceId, ipAddress, channels, nfcReadings, i2cScan, hx711Channels, mfrc522Channels } = req.body ?? {};
    const device = await esp32DeviceService.authorizeReport({ deviceToken: deviceTokenFrom(req), uniqueDeviceId });
    if (!device) return res.status(401).json({ message: 'Invalid or missing device token' });
    const updated = await esp32DeviceService.report(device, { ipAddress, channels, nfcReadings, i2cScan, hx711Channels, mfrc522Channels });
    res.json(updated);
  } catch (err) {
    next(err);
  }
}
