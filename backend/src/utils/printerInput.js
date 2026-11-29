import { pickFields } from './userAccess.js';

// The only printer fields a client may set through POST/PUT /printers.
// Everything else (status, tokens, fingerprints, pending commands, job state)
// is written by SpoolSync itself and is refused with 400.
export const PRINTER_INPUT_FIELDS = ['name', 'type', 'connectionDetails', 'cameraUrl', 'connectMode'];
const CONNECT_MODES = ['local', 'connect_server'];

const badRequest = (message) => Object.assign(new Error(message), { status: 400, statusCode: 400 });

/** The client-settable fields of a printer create/update body, validated. */
export function printerInputFrom(body) {
  const data = pickFields(body, PRINTER_INPUT_FIELDS);
  if ('name' in data && (typeof data.name !== 'string' || !data.name.trim())) {
    throw badRequest('name must be a non-empty string');
  }
  if ('type' in data && (typeof data.type !== 'string' || !data.type.trim())) {
    throw badRequest('type must be a non-empty string');
  }
  if ('connectionDetails' in data && (data.connectionDetails === null || typeof data.connectionDetails !== 'object' || Array.isArray(data.connectionDetails))) {
    throw badRequest('connectionDetails must be an object');
  }
  if ('cameraUrl' in data && data.cameraUrl !== null && typeof data.cameraUrl !== 'string') {
    throw badRequest('cameraUrl must be a string or null');
  }
  if ('connectMode' in data && !CONNECT_MODES.includes(data.connectMode)) {
    throw badRequest(`connectMode must be one of: ${CONNECT_MODES.join(', ')}`);
  }
  return data;
}
