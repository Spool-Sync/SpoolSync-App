/**
 * SpoolSync Firmware Service
 *
 * Handles communication with printers running PrusaLink with the custom
 * SpoolSync firmware (prusalink_buddy integration type). Provides functions to:
 *   - Enable/disable SpoolSync mode on the printer
 *   - Push filament type assignments to the printer
 *   - Fetch printer capabilities (extruder count)
 */

import logger from '../middleware/logger.js';

const INTEGRATION_TYPE = 'prusalink_buddy';
const REQUEST_TIMEOUT_MS = 5000;
const DETECT_TIMEOUT_MS = 3000;

// Firmware preset names (must be ≤7 chars, exact case). Longer/more-specific first
// so "PETG" beats "PET". Only used as a fallback when no temperature data is available.
const FIRMWARE_PRESET_NAMES = ['PETG', 'PLA', 'ASA', 'ABS', 'HIPS', 'FLEX', 'PA', 'PC', 'PP', 'PVB'];

/**
 * Map a material name to a firmware preset name via substring matching.
 * Returns the preset name on match, or empty string if nothing matches.
 * Only used when no temperature data is available to create a user profile.
 */
function findPresetMatch(material) {
  if (!material) return '';
  const upper = material.toUpperCase().trim();
  for (const preset of FIRMWARE_PRESET_NAMES) {
    if (upper === preset || upper.includes(preset)) return preset;
  }
  return '';
}


/**
 * Returns true if the given printer uses the prusalink_buddy integration.
 * @param {object} printer - Printer record from Prisma
 */
export function isBuddyPrinter(printer) {
  return printer.type === INTEGRATION_TYPE;
}

/**
 * Build authorization headers for a prusalink_buddy printer.
 * @param {object} connectionDetails
 */
function buildHeaders(connectionDetails) {
  return {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...(connectionDetails.apiKey ? { 'X-Api-Key': connectionDetails.apiKey } : {}),
  };
}

/**
 * Probe a PrusaLink printer to see if it's running the custom SpoolSync firmware.
 *
 * The custom firmware is the only one that exposes GET /api/v1/settings and
 * returns a JSON body containing `spoolsync_enabled`. Standard PrusaLink
 * firmware returns 404 for that path.
 *
 * Returns true if the custom firmware is detected, false otherwise.
 */
export async function detectCustomFirmware(connectionDetails) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/settings`;
    const res = await fetch(url, {
      headers: buildHeaders(connectionDetails),
      signal: AbortSignal.timeout(DETECT_TIMEOUT_MS),
    });
    if (!res.ok) return false;
    const body = await res.json();
    return typeof body?.spoolsync_enabled === 'boolean';
  } catch {
    return false;
  }
}

/**
 * Fetch printer info from the firmware, including extruder_count.
 * Returns null on failure.
 */
export async function fetchPrinterInfo(connectionDetails) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/info`;
    const res = await fetch(url, {
      headers: buildHeaders(connectionDetails),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] fetchPrinterInfo failed: ${err.message}`);
    return null;
  }
}

/**
 * Fetch current firmware settings (spoolsync_enabled, syslog_host, etc.).
 * Throws on failure so the caller can return a 502.
 */
export async function getSettings(connectionDetails) {
  const url = `${connectionDetails.base_url}/api/v1/settings`;
  const res = await fetch(url, {
    headers: buildHeaders(connectionDetails),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: 502 });
  return res.json();
}

/**
 * Update firmware settings (partial update — only provided keys are changed).
 * Returns the firmware's response JSON, or { ok: true } if the body is empty.
 * Throws on failure.
 */
export async function updateSettings(connectionDetails, settings) {
  const url = `${connectionDetails.base_url}/api/v1/settings`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: buildHeaders(connectionDetails),
    body: JSON.stringify(settings),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: 502 });
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { ok: true }; }
}

/**
 * Enable or disable SpoolSync mode on the printer firmware.
 * Failure is non-fatal (logged as warning).
 */
export async function setSpoolSyncEnabled(connectionDetails, enabled) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/settings`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify({ spoolsync_enabled: enabled }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] spoolsync_enabled=${enabled} set on ${connectionDetails.base_url}`);
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] setSpoolSyncEnabled failed: ${err.message}`);
  }
}

/**
 * Send the SpoolSync server URL and printer callback token to the firmware.
 * The printer stores these and uses them to authenticate callbacks to SpoolSync.
 * Non-fatal — failure is logged as a warning.
 *
 * @param {object} connectionDetails
 * @param {string} spoolsyncUrl   - External URL of this SpoolSync instance (e.g. "http://192.168.1.10:3000")
 * @param {string} printerToken   - Raw printer callback token (prt_…)
 */
export async function sendSpoolSyncCredentials(connectionDetails, spoolsyncUrl, printerToken) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/settings`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify({ spoolsync_url: spoolsyncUrl, spoolsync_token: printerToken }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] SpoolSync credentials sent to ${connectionDetails.base_url}`);
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] sendSpoolSyncCredentials failed: ${err.message}`);
  }
}

/**
 * Configure the syslog destination on a buddy printer.
 * Sends PUT /api/v1/settings with syslog_host and syslog_enabled=true.
 * The host must be a hostname or IP reachable from the printer's network.
 * Non-fatal — failure is logged as a warning.
 */
export async function configureSyslog(connectionDetails, syslogHost) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/settings`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify({ syslog_host: syslogHost, syslog_enabled: true }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] syslog configured → ${syslogHost} on ${connectionDetails.base_url}`);
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] configureSyslog failed: ${err.message}`);
  }
}

/**
 * Trigger a filament change for a specific tool on the firmware.
 * Sends POST /api/v1/filament/change { tool, replace }.
 *   replace=true  → XL: M1600 (full unload + load with nozzle heating); MMU: M704
 *   replace=false → XL: M701  (load into empty slot with preheat);      MMU: M704
 * Returns true on 2xx, false on failure (non-fatal).
 */
export async function triggerFilamentChange(connectionDetails, toolIndex, replace) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/filament/change`;
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify({ tool: toolIndex, replace }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] filament change triggered tool=${toolIndex} replace=${replace} on ${connectionDetails.base_url}`);
    return true;
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] triggerFilamentChange failed: ${err.message}`);
    return false;
  }
}

/**
 * Trigger a physical filament load for a specific tool on the firmware.
 * Sends POST /api/v1/filament/load and returns true on 2xx, false on failure.
 * Non-fatal — caller should not throw on false.
 */
export async function triggerFilamentLoad(connectionDetails, toolIndex) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/filament/load`;
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify({ tool: toolIndex }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] filament load triggered tool=${toolIndex} on ${connectionDetails.base_url}`);
    return true;
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] triggerFilamentLoad failed: ${err.message}`);
    return false;
  }
}

/**
 * Trigger a physical filament unload for a specific tool on the firmware.
 * Sends POST /api/v1/filament/unload { tool, temp? } and returns true on 2xx, false on failure.
 * Non-fatal — caller should not throw on false.
 * If filamentType has temperature data it is included so the firmware can pre-heat
 * the nozzle before retracting. Without it the firmware falls back to its stored
 * preheat profile (M702 W0). M702 checks the filament sensor internally so it is
 * safe to send even when SpoolSync does not know whether filament is physically loaded.
 */
export async function triggerFilamentUnload(connectionDetails, toolIndex, filamentType) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/filament/unload`;
    const body = { tool: toolIndex };
    const nozzleTemp = filamentType?.nozzleTempMax ?? filamentType?.nozzleTempMin;
    if (nozzleTemp) {
      body.temp = nozzleTemp;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] filament unload triggered tool=${toolIndex} on ${connectionDetails.base_url}`);
    return true;
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] triggerFilamentUnload failed: ${err.message}`);
    return false;
  }
}

/**
 * Set LED color/mode on a buddy printer's side strip and/or Dwarf tool-head LEDs.
 * @param {object} connectionDetails
 * @param {number} r,g,b  - 0-255
 * @param {string} mode   - "solid"|"blink"|"pulse"|"pulse_w"|"restore"
 * @param {string} zone   - "all"|"side"|"dwarfs"
 */
export async function setLeds(connectionDetails, r, g, b, mode = 'solid', zone = 'all') {
  try {
    const url = `${connectionDetails.base_url}/api/v1/leds`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify({ r, g, b, mode, zone }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return true;
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] setLeds failed: ${err.message}`);
    return false;
  }
}

/**
 * Fetch per-tool filament sensor state from the firmware.
 * Returns a map { [toolIndex]: boolean | null } where:
 *   true  = sensor confirms filament is present (has_filament_surely)
 *   false = sensor confirms filament is absent  (no_filament_surely)
 *   null  = sensor disabled / uncalibrated / unknown
 * Returns null (not a map) on network failure — non-fatal.
 */
export async function fetchFilamentSensorState(connectionDetails) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/filament/sensor`;
    const res = await fetch(url, {
      headers: buildHeaders(connectionDetails),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = await res.json();
    const map = {};
    for (const t of body?.tools ?? []) {
      map[t.tool] = t.has_filament; // true, false, or null
    }
    return map;
  } catch {
    return null;
  }
}

/**
 * Push a spool's filament type to a specific tool slot on the firmware.
 * @param {object} connectionDetails
 * @param {number} toolIndex - 0-based tool/slot index
 * @param {object|null} filamentType - FilamentType record (with .material and .colorHex), or null to clear
 * @param {string|null} spoolId - SpoolSync spool ID (CUID) to store on the firmware, or null to clear
 */
export async function pushFilamentToFirmware(connectionDetails, toolIndex, filamentType, spoolId = null) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/filament`;
    // Use temperature data when available: firmware creates a user filament profile
    // from (material name + temps) when the name doesn't match a built-in preset.
    // Fallback when no temp data: try to find a matching preset name via substring
    // so the firmware's from_name() can still set a valid filament type and M1600
    // won't show the material-selection dialog on the LCD.
    const nozzleTemp = filamentType?.nozzleTempMax ?? filamentType?.nozzleTempMin;
    const bedTemp = filamentType?.bedTempMax ?? filamentType?.bedTempMin;
    const rawMaterial = filamentType?.material ?? '';
    const materialName = nozzleTemp ? rawMaterial : (findPresetMatch(rawMaterial) || rawMaterial);

    const body = {
      tool: toolIndex,
      material: materialName,
      color: filamentType?.colorHex ?? '',
    };
    if (nozzleTemp) body.nozzle_temp = nozzleTemp;
    if (bedTemp) body.bed_temp = bedTemp;
    if (filamentType?.nozzleTempMin) body.preheat_temp = filamentType.nozzleTempMin;
    // Include the SpoolSync spool ID so the firmware can track which spool is
    // physically loaded. Absent / null → firmware clears the stored spool_id.
    if (spoolId) body.spool_id = spoolId;

    const res = await fetch(url, {
      method: 'PUT',
      headers: buildHeaders(connectionDetails),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] filament pushed tool=${toolIndex} material=${body.material} spool=${spoolId ?? 'none'} to ${connectionDetails.base_url}`);
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] pushFilamentToFirmware failed: ${err.message}`);
  }
}

/**
 * Fetch per-tool filament state from the firmware.
 * Returns an array of { tool, spool_id, material, color } objects, or null on failure.
 * spool_id and color may be null (not yet assigned / no color set).
 * This is the "reverse channel" for detecting spool selections made on the printer.
 */
export async function fetchFilamentState(connectionDetails) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/filament/state`;
    const res = await fetch(url, {
      headers: buildHeaders(connectionDetails),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.tools ?? null;
  } catch {
    return null;
  }
}

/**
 * Build the compact spool catalog JSON string that the firmware stores in RAM.
 * Abbreviated field names keep the payload within the firmware's 8 KB buffer
 * (~90 active spools at ~88 bytes each).
 *
 * @param {Array} spools - Array of Spool records with filamentType included
 * @returns {string} JSON string
 */
export function buildCatalogJson(spools) {
  const entries = spools.map(s => {
    const ft = s.filamentType;
    const entry = {
      id: s.spoolId,
      b: ft.brand,
      n: ft.name,
      m: ft.material,
      c: ft.colorHex ?? null,
      w: Math.round(s.currentWeight_g),
    };
    const nozzleTemp = ft.nozzleTempMax ?? ft.nozzleTempMin;
    const bedTemp = ft.bedTempMax ?? ft.bedTempMin;
    if (nozzleTemp != null) entry.nt = nozzleTemp;
    if (bedTemp != null) entry.bt = bedTemp;
    if (ft.nozzleTempMin != null) entry.pt = ft.nozzleTempMin;
    return entry;
  });
  const catalog = JSON.stringify({ spools: entries });
  if (catalog.length > 8192) {
    logger.warn(`[spoolSyncFirmware] catalog too large (${catalog.length} bytes > 8192) — firmware will reject it`);
  }
  return catalog;
}

/**
 * Push a compact spool catalog to the printer firmware via PUT.
 * Kept for manual / legacy use; the printer normally pulls via GET /printer-callbacks/catalog.
 *
 * @param {object} connectionDetails
 * @param {Array} spools - Array of Spool records with filamentType included
 */
export async function pushCatalogToFirmware(connectionDetails, spools) {
  try {
    const url = `${connectionDetails.base_url}/api/v1/spoolsync/catalog`;
    const catalog = buildCatalogJson(spools);
    const res = await fetch(url, {
      method: 'PUT',
      headers: buildHeaders(connectionDetails),
      body: catalog,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    logger.info(`[spoolSyncFirmware] catalog pushed (${catalog.length} bytes) to ${connectionDetails.base_url}`);
  } catch (err) {
    logger.warn(`[spoolSyncFirmware] pushCatalogToFirmware failed: ${err.message}`);
  }
}
