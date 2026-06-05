// prusaUpstreamService.js — Upstream Prusa Connect client (backend half of
// "single-connection mode").
//
// On +193 firmware the printer holds ONE TLS connection (to SpoolSync) because
// the Core One L heap can't afford two. SpoolSync therefore becomes the printer's
// sole cloud endpoint and proxies Prusa Connect on its behalf. This module is the
// per-printer client toward Prusa Connect.
//
// Wire protocol mirrors the firmware's own Connect client (prusa-firmware
// src/connect/connect.cpp + registrator.cpp):
//   GET  /p/register   Fingerprint            -> "Code" header; poll -> "Token" header
//   GET  /p/ws         Fingerprint + Token + Sec-WebSocket-Protocol: prusa-connect
//        printer->server : JSON text frames (telemetry / events / command responses)
//        server->printer : [type char][8 hex command-id][payload]  ('J' JSON, 'G' g-code)
//
// The WEBSOCKET firmware carries telemetry+events over /p/ws (POST /p/telemetry is
// only the legacy fallback), so the relay is frame-passing both ways — see
// connectWs.js for the wiring + command-id multiplexing.

import { WebSocket } from 'ws';
import fetch from 'node-fetch';
import https from 'node:https';
import logger from '../middleware/logger.js';

// Registration is served by connect.prusa3d.com; telemetry/ws by the assigned
// buddy-* host. Both overridable for testing / if the assigned host differs.
const PRUSA_REGISTER_HOST = process.env.PRUSA_CONNECT_HOST || 'connect.prusa3d.com';
const PRUSA_DATA_HOST = process.env.PRUSA_CONNECT_DATA_HOST || 'buddy-a.connect.prusa3d.com';
// Host that serves encrypted print-file blobs at /f/{iv}/raw. Defaults to the data
// host; override if Prusa serves files from a separate CDN. (Verify against a real
// download — this is the one piece of the download bridge built on assumption.)
const PRUSA_FILE_HOST = process.env.PRUSA_CONNECT_FILE_HOST || process.env.PRUSA_CONNECT_DATA_HOST || 'buddy-a.connect.prusa3d.com';

// Prusa Connect uses a PRIVATE CA chain: leaf -> "Buddy Intermediate CA" ->
// "Prusa Research a.s." root. That root is in no public/Node/OS trust store (the
// printer trusts it via its embedded firmware bundle), so Node failed with
// "unable to get local issuer certificate". We PIN the Prusa root (extracted from
// the firmware's src/connect/tls/certificate.h `ca_cert_der`; verified to validate
// the live buddy-a chain) and keep full verification ON — the backend->Prusa hop
// is properly authenticated, no rejectUnauthorized:false.
const PRUSA_CONNECT_CA = `-----BEGIN CERTIFICATE-----
MIICGDCCAb+gAwIBAgIUA1jKd/rgTC9gVWnra9CaKeSXO8MwCgYIKoZIzj0EAwIw
WjELMAkGA1UEBhMCQ1oxDzANBgNVBAcTBlByYWd1ZTEcMBoGA1UEChMTUHJ1c2Eg
UmVzZWFyY2ggYS5zLjEcMBoGA1UEAxMTUHJ1c2EgUmVzZWFyY2ggYS5zLjAeFw0y
NDA0MTYwODE2MDNaFw00NDA0MTEwODE2MzNaMFoxCzAJBgNVBAYTAkNaMQ8wDQYD
VQQHEwZQcmFndWUxHDAaBgNVBAoTE1BydXNhIFJlc2VhcmNoIGEucy4xHDAaBgNV
BAMTE1BydXNhIFJlc2VhcmNoIGEucy4wWTATBgcqhkjOPQIBBggqhkjOPQMBBwNC
AARpR4CEa1Kc0IoKURFm5lj9qaIDOTlUdSng1DgZS93jk91NR81D88tGQFs4LFvF
c0nQbnk7pRVoDOxuf0d9rt2qo2MwYTAOBgNVHQ8BAf8EBAMCAQYwDwYDVR0TAQH/
BAUwAwEB/zAdBgNVHQ4EFgQU1ER2oLHVVBhfjLD8BL3l7vAoS6QwHwYDVR0jBBgw
FoAU1ER2oLHVVBhfjLD8BL3l7vAoS6QwCgYIKoZIzj0EAwIDRwAwRAIgFpFZmbIc
4MXo9zKHIiEFOylUC1Y73JbSbZ3NmbatzDYCICKFEr1++PQhIcxS/b2F+QxSNHMv
uWio+tgqNif/aDKj
-----END CERTIFICATE-----`;
const httpsAgent = new https.Agent({ ca: PRUSA_CONNECT_CA, rejectUnauthorized: true });

const TAG = '[prusa-upstream]';

const sessions = new Map(); // printerId -> { fingerprint, token, ws, opts, attempts, openedAt, deliberate }

// Auto-reconnect: Prusa (or the network) can drop the upstream /p/ws while the
// printer's SpoolSync link stays up — without a re-dial the printer then shows
// OFFLINE in Prusa Connect forever (nothing re-arms it: ensureUpstream only fires
// on the printer's own connect/INFO). So re-dial on an UNEXPECTED close, with
// exponential backoff. A deliberate closeSession() (printer left SpoolSync) does NOT reconnect.
const reconnectTimers = new Map(); // printerId -> timeout
const RECONNECT_BASE_MS = 3000;
const RECONNECT_MAX_MS = 60000;
function clearReconnect(printerId) {
  const t = reconnectTimers.get(printerId);
  if (t) { clearTimeout(t); reconnectTimers.delete(printerId); }
}
function scheduleReconnect(printerId, s) {
  clearReconnect(printerId);
  // Reset backoff if the session had been up a while (a healthy connection that
  // dropped), otherwise escalate (Prusa keeps rejecting / flapping).
  const lasted = s.openedAt ? Date.now() - s.openedAt : 0;
  const attempts = lasted > 30000 ? 0 : s.attempts + 1;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** Math.min(attempts, 5), RECONNECT_MAX_MS);
  logger.info(`${TAG} ${printerId} upstream reconnect in ${Math.round(delay / 1000)}s (attempt ${attempts + 1})`);
  reconnectTimers.set(printerId, setTimeout(() => {
    reconnectTimers.delete(printerId);
    openSession(printerId, s.opts, attempts);
  }, delay));
}

// Per-printer proxy health, surfaced to the UI. state: 'down' | 'connecting' |
// 'connected' | 'error'.
const status = new Map(); // printerId -> { state, lastError, since }
function setStatus(printerId, state, lastError = null) {
  status.set(printerId, { state, lastError, since: new Date().toISOString() });
}
/** Proxy status for a printer (for the UI). Returns 'down' if never started. */
export function getProxyStatus(printerId) {
  return status.get(printerId) || { state: 'down', lastError: null, since: null };
}

/**
 * Begin Prusa Connect registration using the fingerprint the backend already
 * stores (Printer.connectFingerprint). Returns the Code the user enters in
 * Prusa's app; caller then polls pollRegistration() for the Token.
 */
export async function startRegistration(fingerprint) {
  const res = await fetch(`https://${PRUSA_REGISTER_HOST}/p/register`, {
    method: 'GET',
    headers: { Fingerprint: fingerprint },
    agent: httpsAgent,
  });
  const code = res.headers.get('code');
  if (!code) throw new Error(`${TAG} no Code header (status ${res.status})`);
  logger.info(`${TAG} registration started, code=${code}`);
  return code;
}

/** Poll for the Token after the user links the printer in Prusa's app. null => not linked yet. */
export async function pollRegistration(fingerprint, code) {
  const res = await fetch(`https://${PRUSA_REGISTER_HOST}/p/register`, {
    method: 'GET',
    headers: { Fingerprint: fingerprint, Code: code },
    agent: httpsAgent,
  });
  return res.headers.get('token') || null;
}

/**
 * Open the upstream /p/ws channel for a printer. `onPrusaFrame(data)` fires for
 * every server->printer frame Prusa sends (the caller relays it down to the
 * printer, remapping command-ids). Replaces any existing session for the printer.
 */
export function openSession(printerId, opts, _attempts = 0) {
  const { fingerprint, token, model, version, onPrusaFrame } = opts;
  closeSession(printerId); // deliberately drop any existing session (no reconnect for it)
  clearReconnect(printerId);
  setStatus(printerId, 'connecting');
  const mask = (s) => (s ? `${String(s).slice(0, 3)}…(${String(s).length})` : '(empty)');
  logger.info(`${TAG} ${printerId} dialing wss://${PRUSA_DATA_HOST}/p/ws fp=${mask(fingerprint)} token=${mask(token)} ua=${model}/${version}`);
  const ws = new WebSocket(`wss://${PRUSA_DATA_HOST}/p/ws`, 'prusa-connect', {
    headers: {
      Fingerprint: fingerprint,
      Token: token,
      // Prusa requires these on every request (firmware httpc.cpp adds them); without
      // them /p/ws returns 401 "Missing required headers". Use the model+fw the
      // printer reported in INFO (the exact values its own firmware sends).
      'User-Agent-Printer': model || 'unknown',
      'User-Agent-Version': version || 'unknown',
    },
    ca: PRUSA_CONNECT_CA,
    rejectUnauthorized: true,
  });
  const s = { fingerprint, token, ws, opts, attempts: _attempts, openedAt: null, deliberate: false };
  sessions.set(printerId, s);

  ws.on('open', () => {
    s.openedAt = Date.now();
    setStatus(printerId, 'connected');
    logger.info(`${TAG} ${printerId} upstream /p/ws open`);
    // Keepalive: Prusa drops a silent /p/ws within ~1-2s, and the printer's
    // telemetry doesn't always land inside our open window — so send a frame
    // immediately and resend the last telemetry after ~1s of silence. Real
    // sends (sendToPrusa) update s.lastSentAt so this only fills the gaps.
    const sendKeepalive = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const frame = opts.keepalive?.();
      if (frame) { try { ws.send(frame); s.lastSentAt = Date.now(); } catch { /* ignore */ } }
    };
    sendKeepalive();
    s.keepaliveTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!s.lastSentAt || Date.now() - s.lastSentAt >= 1000) sendKeepalive();
    }, 1000);
  });
  ws.on('message', (data) => {
    try { onPrusaFrame?.(data); }
    catch (e) { logger.error(`${TAG} ${printerId} onPrusaFrame: ${e.message}`); }
  });
  ws.on('close', (code, reason) => {
    if (s.keepaliveTimer) { clearInterval(s.keepaliveTimer); s.keepaliveTimer = null; }
    const wasCurrent = sessions.get(printerId) === s;
    if (wasCurrent) sessions.delete(printerId);
    // Only mark 'down' if we weren't already in 'error' (keep the error visible to the UI)
    // and this is still the live session (not one already superseded by a re-open).
    if (wasCurrent && getProxyStatus(printerId).state !== 'error') setStatus(printerId, 'down');
    const heldMs = s.openedAt ? Date.now() - s.openedAt : null;
    const reasonStr = reason ? Buffer.from(reason).toString('utf8').slice(0, 200) : '';
    logger.info(`${TAG} ${printerId} upstream /p/ws closed code=${code} reason="${reasonStr}" heldMs=${heldMs}`);
    // Unexpected drop while the printer is still proxied → re-dial (backoff). A
    // deliberate closeSession (printer left SpoolSync) sets s.deliberate to skip this.
    if (wasCurrent && !s.deliberate) scheduleReconnect(printerId, s);
  });
  ws.on('error', (e) => { setStatus(printerId, 'error', e.message); logger.warn(`${TAG} ${printerId} upstream /p/ws error: ${e.message}`); });
  // Capture the HTTP reason when Prusa rejects the upgrade (e.g. 401) — the body
  // usually says WHY (invalid token / unknown fingerprint / printer not found).
  ws.on('unexpected-response', (_req, res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      const detail = `HTTP ${res.statusCode}: ${body.slice(0, 300)}`;
      setStatus(printerId, 'error', detail);
      logger.warn(`${TAG} ${printerId} upstream /p/ws rejected — ${detail}`);
    });
  });
  return s;
}

/** Send a printer->server frame upstream (telemetry / event / command response). */
export function sendToPrusa(printerId, data) {
  const s = sessions.get(printerId);
  if (!s?.ws || s.ws.readyState !== WebSocket.OPEN) return false;
  try { s.ws.send(data); s.lastSentAt = Date.now(); return true; }
  catch (e) { logger.warn(`${TAG} ${printerId} sendToPrusa failed: ${e.message}`); return false; }
}

export function closeSession(printerId) {
  clearReconnect(printerId);
  const s = sessions.get(printerId);
  if (s) {
    s.deliberate = true; // suppress auto-reconnect in the ws 'close' handler
    if (s.ws) { try { s.ws.close(); } catch { /* ignore */ } }
  }
  sessions.delete(printerId);
}

export function hasUpstream(printerId) {
  const s = sessions.get(printerId);
  return !!(s && s.ws && s.ws.readyState === WebSocket.OPEN);
}

// Transparent reverse-proxy for the printer's ENCRYPTED print-file download.
// In single-connection mode the printer fetches files from its configured host
// (= SpoolSync) at `GET /f/{iv}/raw`; we forward that to Prusa with the printer's
// own credentials + Range and stream the (still-encrypted) bytes straight back.
// The printer decrypts with the key/iv it received in START_ENCRYPTED_DOWNLOAD,
// so we never touch the plaintext. Used for both Prusa-initiated prints and
// Prusa→printer file uploads (both are encrypted downloads to the printer).
export async function proxyPrusaFile(iv, req, res) {
  const fingerprint = req.get('Fingerprint');
  const token = req.get('Token');
  if (!fingerprint || !token) {
    res.status(401).end();
    return;
  }
  const headers = {
    Fingerprint: fingerprint,
    Token: token,
    'User-Agent-Printer': req.get('User-Agent-Printer') || 'unknown',
    'User-Agent-Version': req.get('User-Agent-Version') || 'unknown',
  };
  if (req.get('Range')) headers.Range = req.get('Range');
  if (req.get('Content-Encryption-Mode')) headers['Content-Encryption-Mode'] = req.get('Content-Encryption-Mode');
  const url = `https://${PRUSA_FILE_HOST}/f/${encodeURIComponent(iv)}/raw`;
  try {
    const upstream = await fetch(url, { method: 'GET', headers, agent: httpsAgent });
    res.status(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-encryption-mode']) {
      const v = upstream.headers.get(h);
      if (v) res.set(h, v);
    }
    logger.info(`${TAG} file proxy ${iv} → Prusa ${upstream.status} (range=${headers.Range || 'full'})`);
    if (!upstream.body) {
      res.end();
      return;
    }
    upstream.body.on('error', () => { try { res.destroy(); } catch { /* ignore */ } });
    upstream.body.pipe(res);
  } catch (e) {
    logger.warn(`${TAG} file proxy ${iv} failed: ${e.message}`);
    if (!res.headersSent) res.status(502).end();
  }
}
