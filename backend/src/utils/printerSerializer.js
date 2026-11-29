// Public view of a Printer record: what may leave the backend (HTTP responses
// and socket.io broadcasts). Strips credentials and internal queue state:
//   printerTokenHash  — hash of the printer's callback token
//   prusaConnectToken — Prusa Connect device token brokered for the printer
//                       (reported only as prusaProxy.enabled)
//   pendingCommand    — internal command queue for the telemetry POST reply
// and makes integration credentials write-only:
//   connectionDetails — secret fields (apiKey, password, ...) removed; the keys
//                       of stored ones listed in connectionDetails.secretFieldsSet
//   cameraUrl         — an embedded password masked
import { getProxyStatus } from '../services/prusaUpstreamService.js';
import { redactConnectionDetails, redactCameraUrl } from './connectionSecrets.js';

export const PRINTER_SECRET_FIELDS = ['printerTokenHash', 'prusaConnectToken', 'pendingCommand'];

export function toPublicPrinter(printer) {
  if (!printer || typeof printer !== 'object') return printer;
  const { printerTokenHash, prusaConnectToken, pendingCommand, ...rest } = printer;
  // A raw DB row carries prusaConnectToken (null or a value): turn it into the
  // proxy health the UI shows. Partial selects without it are left alone.
  if ('prusaConnectToken' in printer && rest.printerId) {
    rest.prusaProxy = { enabled: !!prusaConnectToken, ...getProxyStatus(rest.printerId) };
  }
  if ('connectionDetails' in rest) rest.connectionDetails = redactConnectionDetails(rest.connectionDetails);
  if ('cameraUrl' in rest) rest.cameraUrl = redactCameraUrl(rest.cameraUrl);
  return rest;
}

// A spool holder (or similar) result may embed its printer.
export function toPublicHolder(holder) {
  if (!holder || typeof holder !== 'object' || !holder.printer) return holder;
  return { ...holder, printer: toPublicPrinter(holder.printer) };
}
