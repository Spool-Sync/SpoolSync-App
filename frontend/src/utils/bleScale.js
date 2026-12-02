/**
 * Live weight straight from a SpoolSync scale over Web Bluetooth (Chrome/Edge).
 *
 * The quad-scale firmware advertises as "SpoolSync-<first 8 chars of its
 * uniqueDeviceId>" and notifies a 12-byte reading on every load-cell read
 * (~0.8 s). Calibration stays on the server: callers apply the holder's
 * loadCellOffset / loadCellScale to `raw`.
 *
 * Protocol (keep in sync with firmware/quad_scale/src/main.cpp and the mobile
 * src/lib/bleScale.ts):
 *   READING  u8 version(1) u8 channel u8 flags(bit0 imbalance) u8 reserved
 *            u32 seq  i32 raw_adc   (little-endian)
 *   INFO     JSON {"deviceId","fw","channels"}
 */
export const BLE_SCALE_SERVICE = "80e33eb7-a0e4-4579-8e39-7fc9a6a273dd";
export const BLE_SCALE_READING = "42468394-3e4b-46c6-96e3-e69c378fef7f";
export const BLE_SCALE_INFO = "7f2ee069-4d75-4bbe-8a4e-f8fc5da35db9";

export const bleSupported = () =>
  typeof navigator !== "undefined" && !!navigator.bluetooth;

export function scaleBleName(uniqueDeviceId) {
  return `SpoolSync-${uniqueDeviceId.slice(0, 8)}`;
}

export function decodeScaleReading(view) {
  if (view.byteLength < 12 || view.getUint8(0) !== 1) return null;
  return {
    channel: view.getUint8(1),
    imbalance: (view.getUint8(2) & 0x01) !== 0,
    seq: view.getUint32(4, true),
    raw: view.getInt32(8, true),
    at: Date.now(),
  };
}

/**
 * Ask the browser for the scale (must run from a click), connect and stream
 * readings for `channel`. Returns a disconnect function.
 */
export async function connectBleScale(uniqueDeviceId, channel, { onReading, onDisconnect }) {
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ name: scaleBleName(uniqueDeviceId) }],
    optionalServices: [BLE_SCALE_SERVICE],
  });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(BLE_SCALE_SERVICE);

  const info = JSON.parse(
    new TextDecoder().decode(await (await service.getCharacteristic(BLE_SCALE_INFO)).readValue()),
  );
  if (info.deviceId !== uniqueDeviceId) {
    device.gatt.disconnect();
    throw new Error("That scale belongs to a different device");
  }

  const reading = await service.getCharacteristic(BLE_SCALE_READING);
  const handler = (e) => {
    const r = decodeScaleReading(e.target.value);
    if (r && r.channel === channel) onReading(r);
  };
  reading.addEventListener("characteristicvaluechanged", handler);
  device.addEventListener("gattserverdisconnected", () => onDisconnect?.(), { once: true });
  await reading.startNotifications();

  return () => {
    reading.removeEventListener("characteristicvaluechanged", handler);
    if (device.gatt.connected) device.gatt.disconnect();
  };
}
