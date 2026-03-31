/**
 * Printer Control Service
 *
 * Proxies real-time print control commands to the printer's PrusaLink API:
 *   - Job control  : pause / resume / stop
 *   - Tune         : speed %, flow %, nozzle temp, bed temp, fan, live-Z
 *
 * All functions fetch the printer record from the DB to get connection details.
 */

import { getById } from './printerService.js';
import logger from '../middleware/logger.js';

const TIMEOUT_MS = 8_000;

function buildHeaders(cd) {
  return {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    ...(cd.apiKey ? { 'X-Api-Key': cd.apiKey } : {}),
  };
}

function normalizeBase(cd) {
  return (cd.base_url ?? '').replace(/\/+$/, '');
}

async function printerFetch(base, path, options = {}) {
  const url = `${base}${path}`;
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw Object.assign(new Error(`Printer unreachable: ${err.message}`), { status: 503 });
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json())?.title ?? (await res.text()); } catch { /**/ }
    if (res.status === 409) throw Object.assign(new Error('Printer is busy or in wrong state for this command'), { status: 409 });
    throw Object.assign(new Error(`Printer returned ${res.status}${detail ? ': ' + detail : ''}`), { status: 502 });
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

/** Fetch current job ID from the printer. Throws if no job is active. */
async function getCurrentJobId(base, cd) {
  let res;
  try {
    res = await fetch(`${base}/api/v1/job`, {
      headers: buildHeaders(cd),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw Object.assign(new Error(`Printer unreachable: ${err.message}`), { status: 503 });
  }
  if (!res.ok) throw Object.assign(new Error('No active job'), { status: 409 });
  const data = await res.json();
  if (!data?.id) throw Object.assign(new Error('No active job'), { status: 409 });
  return data.id;
}

export async function pauseJob(printerId) {
  const printer = await getById(printerId);
  const cd = printer.connectionDetails;
  const base = normalizeBase(cd);
  const jobId = await getCurrentJobId(base, cd);
  await printerFetch(base, `/api/v1/job/${jobId}/pause`, {
    method: 'PUT',
    headers: buildHeaders(cd),
  });
  logger.info(`[control] Paused job ${jobId} on printer "${printer.name}"`);
  return { ok: true };
}

export async function resumeJob(printerId) {
  const printer = await getById(printerId);
  const cd = printer.connectionDetails;
  const base = normalizeBase(cd);
  const jobId = await getCurrentJobId(base, cd);
  await printerFetch(base, `/api/v1/job/${jobId}/resume`, {
    method: 'PUT',
    headers: buildHeaders(cd),
  });
  logger.info(`[control] Resumed job ${jobId} on printer "${printer.name}"`);
  return { ok: true };
}

export async function stopJob(printerId) {
  const printer = await getById(printerId);
  const cd = printer.connectionDetails;
  const base = normalizeBase(cd);
  const jobId = await getCurrentJobId(base, cd);
  await printerFetch(base, `/api/v1/job/${jobId}`, {
    method: 'DELETE',
    headers: buildHeaders(cd),
  });
  logger.info(`[control] Stopped job ${jobId} on printer "${printer.name}"`);
  return { ok: true };
}

// Short timeout for tune reads — we'd rather return nulls quickly than hold a connection slot.
const TUNE_TIMEOUT_MS = 4_000;

/**
 * Fetch full tune state from the printer's /api/v1/tune/* GET endpoints.
 *
 * PrusaLink's embedded HTTP server only supports 3 simultaneous connections.
 * The polling service already holds one slot, leaving 2 free.  We therefore
 * fetch endpoints one at a time (sequentially) to stay within that budget.
 */
export async function getTuneState(printerId) {
  const printer = await getById(printerId);
  const cd = printer.connectionDetails;
  const base = normalizeBase(cd);
  const headers = buildHeaders(cd);

  const tryGet = async (path) => {
    try {
      const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(TUNE_TIMEOUT_MS) });
      if (!res.ok) return null;
      return res.json().catch(() => null);
    } catch { return null; }
  };

  // Fetch sequentially — never more than one open connection at a time.
  const speed       = await tryGet('/api/v1/tune/speed');
  const flow        = await tryGet('/api/v1/tune/flow');
  const fan         = await tryGet('/api/v1/tune/fan');
  const liveZ       = await tryGet('/api/v1/tune/live_z');
  const nozzleTemps = await tryGet('/api/v1/tune/temperature/nozzle');
  const bedTemp     = await tryGet('/api/v1/tune/temperature/bed');

  // Build per-tool array using spoolHolders count (or at least 1 for single-tool)
  const toolCount = Math.max(printer.spoolHolders?.length ?? 1, 1);
  const tools = Array.from({ length: toolCount }, (_, i) => {
    const f = Array.isArray(flow)        ? flow.find((t) => t.tool === i)        : null;
    const n = Array.isArray(nozzleTemps) ? nozzleTemps.find((t) => t.tool === i) : null;
    return {
      tool:          i,
      flow:          f?.percent ?? 100,
      targetNozzle:  n?.target  ?? null,
      currentNozzle: n?.current ?? null,
    };
  });

  return {
    speed:      speed?.percent  ?? null,  // 1-200 %
    fanSpeed:   fan?.speed      ?? null,  // 0-255
    liveZ:      liveZ?.offset   ?? null,  // mm
    targetBed:  bedTemp?.target ?? null,  // °C
    currentBed: bedTemp?.current ?? null, // °C
    tools,
  };
}

/**
 * Apply one or more tune parameters.
 *
 * Body can contain any of:
 *   speed     {number}                        1-200 (%)
 *   targetBed {number}                        °C
 *   fanSpeed  {number}                        0-255
 *   liveZ     {number}                        mm offset
 *   tools     {Array<{tool,flow?,targetNozzle?}>}  per-tool overrides
 */
export async function tune(printerId, params) {
  const printer = await getById(printerId);
  const cd = printer.connectionDetails;
  const base = normalizeBase(cd);
  const headers = buildHeaders(cd);

  // Build ordered list of [path, body] pairs to send sequentially.
  // PrusaLink only has 3 connection slots — we must not exceed 1 at a time here
  // since polling already holds a slot.
  const calls = [];

  if (params.speed != null)
    calls.push(['/api/v1/tune/speed',                JSON.stringify({ percent: Math.round(params.speed) })]);
  if (params.targetBed != null)
    calls.push(['/api/v1/tune/temperature/bed',       JSON.stringify({ target: params.targetBed })]);
  if (params.fanSpeed != null)
    calls.push(['/api/v1/tune/fan',                   JSON.stringify({ speed: Math.round(params.fanSpeed) })]);
  if (params.liveZ != null)
    calls.push(['/api/v1/tune/live_z',                JSON.stringify({ offset: params.liveZ })]);

  if (Array.isArray(params.tools)) {
    for (const t of params.tools) {
      if (t.flow != null)
        calls.push(['/api/v1/tune/flow',              JSON.stringify({ percent: Math.round(t.flow), tool: t.tool })]);
      if (t.targetNozzle != null)
        calls.push(['/api/v1/tune/temperature/nozzle', JSON.stringify({ target: t.targetNozzle, tool: t.tool })]);
    }
  }

  const errors = [];
  for (const [path, body] of calls) {
    try {
      const res = await fetch(`${base}${path}`, {
        method: 'PUT', headers, body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) errors.push(`HTTP ${res.status} on ${path}`);
    } catch (err) {
      errors.push(`${path}: ${err.message}`);
    }
  }

  if (errors.length) {
    logger.warn(`[control] tune partially failed for "${printer.name}": ${errors.join(', ')}`);
  }

  logger.info(`[control] Tune applied to printer "${printer.name}": ${JSON.stringify(params)}`);
  return { ok: true, errors };
}
