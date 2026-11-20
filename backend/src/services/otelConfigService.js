/**
 * OpenTelemetry relay — fleet-wide config + OTLP forwarding.
 *
 * Architecture (see docs): printers running SpoolSync firmware emit OTLP logs
 * and metrics over their EXISTING SpoolSync link (no extra TLS client on the
 * heap-tight hardware). The backend receives those at
 *   POST /api/v1/printer-callbacks/otel/logs
 *   POST /api/v1/printer-callbacks/otel/metrics
 * enriches them with resource attributes it knows (printer id/name/model/serial,
 * service.name) and forwards to the configured OTLP/HTTP collector.
 *
 * All of this is gated by a single OtelConfig row (OidcConfig-style). Off by
 * default: no printer emits and nothing is forwarded until it is enabled and an
 * `endpoint` is set here.
 */

import { PrismaClient } from '@prisma/client';
import fetch from 'node-fetch';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();

const FORWARD_TIMEOUT_MS = 10_000;

export async function getConfig() {
  return prisma.otelConfig.findFirst();
}

export async function isEnabled() {
  const c = await getConfig();
  return c?.enabled === true;
}

export async function upsertConfig({ enabled, endpoint, headers, logsEnabled, metricsEnabled, serviceName }) {
  const existing = await getConfig();
  const data = {};
  if (enabled !== undefined) data.enabled = !!enabled;
  if (endpoint !== undefined) data.endpoint = String(endpoint).trim();
  if (headers !== undefined) data.headers = headers ?? null;
  if (logsEnabled !== undefined) data.logsEnabled = !!logsEnabled;
  if (metricsEnabled !== undefined) data.metricsEnabled = !!metricsEnabled;
  if (serviceName !== undefined) data.serviceName = String(serviceName).trim() || 'spoolsync-printer';
  if (existing) {
    return prisma.otelConfig.update({ where: { id: existing.id }, data });
  }
  return prisma.otelConfig.create({ data });
}

// ─── Firmware enable-flag push ────────────────────────────────────────────────
// The firmware only emits when told to, so it never wastes bandwidth/heap while
// OTEL is off. Logs/metrics are each gated by the global toggle AND the master
// enable, so disabling `enabled` silences everything with one flag.
export function otelPushCommand(config) {
  const on = !!config?.enabled;
  return {
    command: 'SET_OTEL',
    kwargs: {
      enabled: on,
      logs: on && config?.logsEnabled !== false,
      metrics: on && config?.metricsEnabled !== false,
    },
  };
}

/** The SET_OTEL command reflecting current global config (for connect-time push). */
export async function currentOtelCommand() {
  return otelPushCommand(await getConfig());
}

// ─── OTLP forwarding ─────────────────────────────────────────────────────────

function strAttr(key, value) {
  return { key, value: { stringValue: String(value) } };
}

/** Resource attributes the backend stamps onto every signal from this printer. */
function resourceAttributesFor(printer, config) {
  const cd = printer?.connectionDetails ?? {};
  const attrs = [strAttr('service.name', config?.serviceName || 'spoolsync-printer')];
  if (printer?.printerId) attrs.push(strAttr('service.instance.id', printer.printerId));
  if (printer?.printerId) attrs.push(strAttr('printer.id', printer.printerId));
  if (printer?.name) attrs.push(strAttr('printer.name', printer.name));
  if (cd.printerModel) attrs.push(strAttr('printer.model', cd.printerModel));
  if (cd.serial || cd.serial_number) attrs.push(strAttr('printer.serial', cd.serial ?? cd.serial_number));
  if (printer?.connectFingerprint) attrs.push(strAttr('printer.fingerprint', printer.connectFingerprint));
  return attrs;
}

// Buddy log severity (1..5) → OTLP severityNumber + text.
const SEVERITY = {
  1: [5, 'DEBUG'], 2: [9, 'INFO'], 3: [13, 'WARN'], 4: [17, 'ERROR'], 5: [21, 'FATAL'],
};

// The firmware sends timestamps as milliseconds-since-boot (it has no wall
// clock). Convert to absolute unix-nanos anchored on receive time: the newest
// record in the batch maps to `now`, and older records keep their relative
// offset. Good enough for log/metric ordering; observedTime is exact.
function timestampMapper(records, tField) {
  const nowNs = BigInt(Date.now()) * 1_000_000n;
  const maxT = records.reduce((m, r) => Math.max(m, Number(r?.[tField]) || 0), 0);
  return { nowNs, at: (t) => (nowNs - BigInt(Math.max(0, maxT - (Number(t) || 0))) * 1_000_000n).toString() };
}

/** Build an OTLP logs payload from the firmware's compact { logs:[{t,s,c,m}] }. */
function buildOtlpLogs(printer, config, compact) {
  const records = Array.isArray(compact?.logs) ? compact.logs : [];
  const tm = timestampMapper(records, 't');
  const logRecords = records.map((r) => {
    const [severityNumber, severityText] = SEVERITY[r.s] || [0, ''];
    return {
      timeUnixNano: tm.at(r.t),
      observedTimeUnixNano: tm.nowNs.toString(),
      severityNumber,
      severityText,
      body: { stringValue: String(r.m ?? '') },
      attributes: r.c ? [strAttr('log.component', r.c)] : [],
    };
  });
  return {
    resourceLogs: [{
      resource: { attributes: resourceAttributesFor(printer, config) },
      scopeLogs: [{ scope: { name: 'buddy' }, logRecords }],
    }],
  };
}

/** Build an OTLP metrics payload from the firmware's compact { metrics:[{t,n,v,i}] }. */
function buildOtlpMetrics(printer, config, compact) {
  const points = Array.isArray(compact?.metrics) ? compact.metrics : [];
  const tm = timestampMapper(points, 't');
  // One gauge per metric name, with all its data points.
  const byName = new Map();
  for (const p of points) {
    const dp = p.i
      ? { timeUnixNano: tm.at(p.t), asInt: String(Math.trunc(Number(p.v) || 0)) }
      : { timeUnixNano: tm.at(p.t), asDouble: Number(p.v) || 0 };
    if (!byName.has(p.n)) byName.set(p.n, []);
    byName.get(p.n).push(dp);
  }
  const metrics = [...byName.entries()].map(([name, dataPoints]) => ({ name, gauge: { dataPoints } }));
  return {
    resourceMetrics: [{
      resource: { attributes: resourceAttributesFor(printer, config) },
      scopeMetrics: [{ scope: { name: 'buddy' }, metrics }],
    }],
  };
}

async function postToCollector(config, path, body) {
  const base = String(config.endpoint || '').replace(/\/+$/, '');
  if (!base) throw Object.assign(new Error('OTEL endpoint not configured'), { status: 503 });
  const url = `${base}${path}`;
  const headers = { 'Content-Type': 'application/json' };
  if (config.headers && typeof config.headers === 'object') {
    for (const [k, v] of Object.entries(config.headers)) headers[k] = String(v);
  }
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw Object.assign(new Error(`collector ${res.status}: ${text.slice(0, 200)}`), { status: 502 });
  }
}

/**
 * Forward one compact batch from a printer to the collector as OTLP. `kind` is
 * 'logs' or 'metrics'; `compact` is the firmware's small payload
 * ({ logs:[...] } / { metrics:[...] }). The backend builds the OTLP envelope and
 * stamps resource attributes. Returns { forwarded: boolean, reason?: string };
 * never throws for a disabled/misconfigured relay (the printer should not be
 * penalized for the fleet's observability config) — only real collector
 * failures propagate.
 */
export async function forward(kind, printer, compact) {
  const config = await getConfig();
  if (!config?.enabled) return { forwarded: false, reason: 'disabled' };
  if (kind === 'logs' && config.logsEnabled === false) return { forwarded: false, reason: 'logs-disabled' };
  if (kind === 'metrics' && config.metricsEnabled === false) return { forwarded: false, reason: 'metrics-disabled' };
  if (!config.endpoint) return { forwarded: false, reason: 'no-endpoint' };

  const path = kind === 'logs' ? '/v1/logs' : '/v1/metrics';
  const otlp = kind === 'logs'
    ? buildOtlpLogs(printer, config, compact)
    : buildOtlpMetrics(printer, config, compact);
  await postToCollector(config, path, otlp);
  return { forwarded: true };
}

export const __test = { resourceAttributesFor, buildOtlpLogs, buildOtlpMetrics, otelPushCommand };
