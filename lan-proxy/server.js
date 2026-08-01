// SpoolSync LAN proxy
//
// Terminates PLAINTEXT HTTP/WS from a SpoolSync printer on the local network
// and re-originates every request to the cloud backend over TLS (https/wss).
//
// Why this exists: the Core One L printer's mbedtls TLS stack overflows the lwip
// input mailbox under its realtime task (and TLS costs scarce heap). Pointing the
// printer at "http://<this-box>" lets it speak plaintext on a trusted LAN while
// the public hop to spoolsync.honex.life stays TLS.
//
// The proxy is header-transparent: printer headers (Fingerprint, Token,
// User-Agent-Printer, User-Agent-Version, ...) are forwarded verbatim. Only the
// Host header is rewritten to the upstream host so Cloudflare/backend routing and
// TLS SNI work.

import http from 'node:http';
import { createProxyServer } from 'http-proxy-3';

// ---------------------------------------------------------------------------
// Configuration (all via environment, with sane defaults)
// ---------------------------------------------------------------------------
const config = {
  listenAddr: process.env.LISTEN_ADDR || '0.0.0.0',
  listenPort: Number.parseInt(process.env.LISTEN_PORT || '80', 10),
  upstreamHost: process.env.UPSTREAM_HOST || 'spoolsync.honex.life',
  upstreamPort: Number.parseInt(process.env.UPSTREAM_PORT || '443', 10),
  // rejectUnauthorized defaults ON; only disabled when explicitly overridden.
  insecureTls: process.env.UPSTREAM_INSECURE_TLS === '1',
};

// ---------------------------------------------------------------------------
// Minimal structured logger (stdout/stderr, JSON lines)
// ---------------------------------------------------------------------------
function log(level, msg, fields = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    component: 'lan-proxy',
    msg,
    ...fields,
  });
  if (level === 'error' || level === 'warn') process.stderr.write(line + '\n');
  else process.stdout.write(line + '\n');
}

// ---------------------------------------------------------------------------
// Build the proxy + HTTP server
// ---------------------------------------------------------------------------
export function createServer(cfg = config) {
  const target = {
    protocol: 'https:',
    host: cfg.upstreamHost,
    port: cfg.upstreamPort,
  };

  const proxy = createProxyServer({
    target,
    // Rewrite Host header to the upstream host (also drives TLS SNI to the
    // upstream servername). Everything else is forwarded verbatim.
    changeOrigin: true,
    // Verify the upstream certificate unless explicitly overridden for testing.
    secure: !cfg.insecureTls,
    // Stream bodies; never buffer (large .bbf firmware and /f/* print files).
    // Disable timeouts so a quiet long-lived telemetry WS is never reaped.
    proxyTimeout: 0,
    timeout: 0,
    ws: true,
    xfwd: true,
  });

  // Per-connection upstream errors: log and return 502, never crash.
  proxy.on('error', (err, req, resOrSocket) => {
    log('error', 'upstream proxy error', {
      err: err.message,
      code: err.code,
      method: req && req.method,
      url: req && req.url,
    });
    // HTTP response path
    if (resOrSocket && typeof resOrSocket.writeHead === 'function') {
      if (!resOrSocket.headersSent) {
        resOrSocket.writeHead(502, { 'Content-Type': 'application/json' });
      }
      if (resOrSocket.writable) {
        resOrSocket.end(JSON.stringify({ error: 'bad_gateway', detail: err.code || err.message }));
      }
      return;
    }
    // WebSocket / raw socket path
    if (resOrSocket && typeof resOrSocket.destroy === 'function') {
      resOrSocket.destroy();
    }
  });

  const server = http.createServer((req, res) => {
    // Local health endpoint: answer WITHOUT proxying upstream.
    if (req.url === '/healthz' || req.url === '/healthz/') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', component: 'lan-proxy' }));
      return;
    }
    proxy.web(req, res);
  });

  // WebSocket upgrades (printer<->SpoolSync link, e.g. /p/ws) proxied over wss.
  server.on('upgrade', (req, socket, head) => {
    // Keep the raw socket alive indefinitely; telemetry links can be very quiet.
    socket.setTimeout(0);
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30_000);
    proxy.ws(req, socket, head);
  });

  // No idle timeouts on the front server either: keep-alive links stay open.
  server.timeout = 0;
  server.keepAliveTimeout = 0;
  server.headersTimeout = 0;
  server.requestTimeout = 0;

  return { server, proxy };
}

// ---------------------------------------------------------------------------
// Entrypoint (guarded so importing this module for smoke tests never binds)
// ---------------------------------------------------------------------------
export function start(cfg = config) {
  if (cfg.insecureTls) {
    log('warn', 'UPSTREAM_INSECURE_TLS=1 set: upstream TLS certificate verification is DISABLED (testing only, do not use in production)');
  }

  const { server } = createServer(cfg);

  server.on('error', (err) => {
    log('error', 'server error', { err: err.message, code: err.code });
    // A bind failure at startup is fatal; runtime errors are logged only.
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') process.exit(1);
  });

  server.listen(cfg.listenPort, cfg.listenAddr, () => {
    log('info', 'lan-proxy listening', {
      listen: `${cfg.listenAddr}:${cfg.listenPort}`,
      upstream: `${cfg.upstreamHost}:${cfg.upstreamPort}`,
      scheme: 'http(plaintext) -> https(TLS)',
      rejectUnauthorized: !cfg.insecureTls,
    });
  });

  const shutdown = (signal) => {
    log('info', 'shutting down', { signal });
    server.close(() => process.exit(0));
    // Force-exit if connections (e.g. long-lived WS) don't drain quickly.
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

// Only auto-start when run directly (node server.js), not when imported.
const invokedDirectly = process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (invokedDirectly) start();
