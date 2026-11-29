// Write-only credentials in a printer's connectionDetails (and cameraUrl).
//
// A secret is stored and used server-side (PrusaLink X-Api-Key, basic-auth
// password, ...) but never leaves the backend. The public view drops it and
// lists which secrets are stored in connectionDetails.secretFieldsSet. On
// update, a missing or blank secret keeps the stored value; only a non-empty
// new value replaces it.
//
// A key is secret when its name looks like a credential, or when any
// integration config declares a connection field with that key as
// type "password".
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INTEGRATIONS_DIR = path.resolve(__dirname, '../../integrations/printers');

// Indicator the public view adds; never stored.
export const SECRET_FIELDS_SET = 'secretFieldsSet';

const SECRET_NAME = /(api[_-]?key|password|passwd|passphrase|secret|token|credential|private[_-]?key)/i;

let configSecretKeys = null;

// Keys declared as type "password" by any integration config. Read once and
// cached; resetSecretKeyCache() after installing a config.
function passwordFieldKeys() {
  if (configSecretKeys) return configSecretKeys;
  const keys = new Set();
  try {
    for (const file of readdirSync(INTEGRATIONS_DIR)) {
      if (!file.endsWith('.json')) continue;
      try {
        const config = JSON.parse(readFileSync(path.join(INTEGRATIONS_DIR, file), 'utf-8'));
        for (const field of config.connection_fields ?? []) {
          if (field?.key && field.type === 'password') keys.add(field.key);
        }
      } catch { /* unreadable config: name heuristic still applies */ }
    }
  } catch { /* no integrations dir */ }
  configSecretKeys = keys;
  return keys;
}

export function resetSecretKeyCache() {
  configSecretKeys = null;
}

export function isSecretKey(key) {
  return SECRET_NAME.test(key) || passwordFieldKeys().has(key);
}

const isBlank = (v) => v === undefined || v === null || v === '';

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Public view of connectionDetails: secrets removed, the keys of the stored
// (non-blank) ones listed in secretFieldsSet.
export function redactConnectionDetails(details) {
  if (!isPlainObject(details)) return details;
  const out = {};
  const set = [];
  for (const [key, value] of Object.entries(details)) {
    if (key === SECRET_FIELDS_SET) continue;
    if (isSecretKey(key)) {
      if (!isBlank(value)) set.push(key);
    } else {
      out[key] = value;
    }
  }
  out[SECRET_FIELDS_SET] = set;
  return out;
}

// connectionDetails to store for an update. Non-secret fields come from the
// incoming object as before (it replaces the stored one). A secret the client
// omitted or sent blank keeps its stored value; a non-empty one replaces it.
export function mergeConnectionDetails(stored, incoming) {
  if (!isPlainObject(incoming)) return incoming;
  const prev = isPlainObject(stored) ? stored : {};
  const out = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (key === SECRET_FIELDS_SET) continue;
    if (isSecretKey(key) && isBlank(value)) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(prev)) {
    if (isSecretKey(key) && !isBlank(value) && isBlank(out[key])) out[key] = value;
  }
  return out;
}

// connectionDetails to store for a create: the indicator and blank secrets dropped.
export function cleanConnectionDetails(incoming) {
  return mergeConnectionDetails(null, incoming);
}

// ─── cameraUrl ───────────────────────────────────────────────────────────────
// A stream URL may embed credentials (rtsp://user:pass@host/...). The public
// view masks the password; sending that masked URL back keeps the stored one.

export const MASKED_PASSWORD = '********';

export function redactCameraUrl(url) {
  if (typeof url !== 'string' || !url) return url;
  try {
    const u = new URL(url);
    if (!u.password) return url;
    u.password = MASKED_PASSWORD;
    return u.toString();
  } catch {
    // Not parseable: mask a user:pass@ prefix by hand.
    return url.replace(/^([a-z][\w+.-]*:\/\/[^/:@]*):[^@/]*@/i, `$1:${MASKED_PASSWORD}@`);
  }
}

export function mergeCameraUrl(stored, incoming) {
  if (typeof incoming === 'string' && typeof stored === 'string' && stored
      && incoming === redactCameraUrl(stored)) {
    return stored;
  }
  return incoming;
}
