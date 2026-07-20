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

/**
 * Merge the backend's resource attributes into each resource block of an OTLP
 * payload. The firmware may send a minimal/empty resource; we fill it in so the
 * collector gets consistent, backend-authoritative attribution regardless of
 * what the firmware knows about itself. Firmware-provided keys are not
 * overwritten (backend adds only keys the block is missing).
 */
function enrichResource(payload, blocksKey, printer, config) {
  const blocks = Array.isArray(payload?.[blocksKey]) ? payload[blocksKey] : [];
  const backendAttrs = resourceAttributesFor(printer, config);
  for (const block of blocks) {
    if (!block.resource) block.resource = {};
    const existing = Array.isArray(block.resource.attributes) ? block.resource.attributes : [];
    const have = new Set(existing.map((a) => a?.key));
    block.resource.attributes = [...existing, ...backendAttrs.filter((a) => !have.has(a.key))];
  }
  return payload;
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
 * Forward one OTLP payload from a printer to the collector. `kind` is 'logs' or
 * 'metrics'. Returns { forwarded: boolean, reason?: string }. Never throws for a
 * disabled/misconfigured relay — the printer should not be penalized for the
 * fleet's observability config; only genuine collector failures propagate.
 */
export async function forward(kind, printer, payload) {
  const config = await getConfig();
  if (!config?.enabled) return { forwarded: false, reason: 'disabled' };
  if (kind === 'logs' && config.logsEnabled === false) return { forwarded: false, reason: 'logs-disabled' };
  if (kind === 'metrics' && config.metricsEnabled === false) return { forwarded: false, reason: 'metrics-disabled' };
  if (!config.endpoint) return { forwarded: false, reason: 'no-endpoint' };

  const blocksKey = kind === 'logs' ? 'resourceLogs' : 'resourceMetrics';
  const path = kind === 'logs' ? '/v1/logs' : '/v1/metrics';
  const enriched = enrichResource(payload ?? {}, blocksKey, printer, config);
  await postToCollector(config, path, enriched);
  return { forwarded: true };
}

export const __test = { resourceAttributesFor, enrichResource, otelPushCommand };
