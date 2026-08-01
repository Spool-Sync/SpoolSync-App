# @spoolsync/lan-proxy

A tiny plaintext-to-TLS reverse proxy for SpoolSync printers.

It listens for **plaintext HTTP/WS** on your LAN and re-originates every request
to the SpoolSync cloud backend over **TLS (https/wss)**. Point a printer at
`http://<this-box>` instead of `https://spoolsync.honex.life`, and the printer
never has to do TLS itself.

## Why

The Prusa Core One L's mbedtls TLS handshake fails against the cloud backend
(the lwip input mailbox overflows while TLS runs under the printer's realtime
task), and TLS also consumes scarce heap. Moving TLS off the printer and onto a
small always-on LAN box (a Raspberry Pi, mini-PC, NAS container, ...) sidesteps
both problems. The printer speaks cheap plaintext on the trusted LAN; **the
public hop stays fully TLS.**

## Architecture

```
  Printer (SpoolSync fw)          This box (LAN proxy)              Cloud backend
  ┌───────────────────┐          ┌────────────────────┐          ┌──────────────────────┐
  │ http://<proxy-ip>  │  plain   │ :80  accept plain  │   TLS    │ spoolsync.honex.life │
  │  /p/ws  /f/*  ...   │ ───────► │ rewrite Host,      │ ───────► │  (Cloudflare tunnel) │
  │                    │  HTTP/WS │ re-originate wss/   │  wss/    │                      │
  │  Fingerprint/Token │ ◄─────── │ https, stream body │  https   │                      │
  └───────────────────┘          └────────────────────┘          └──────────────────────┘
        trusted LAN                    trusted LAN                     public internet
```

- Only the `Host` header is rewritten (to the upstream host, so Cloudflare
  routing and TLS SNI work). All other headers — `Fingerprint`, `Token`,
  `User-Agent-Printer`, `User-Agent-Version`, ... — are forwarded **verbatim**.
- WebSocket upgrades (the long-lived printer↔SpoolSync link, e.g. `/p/ws`) are
  proxied transparently and kept open indefinitely (no idle timeout reaps a
  quiet telemetry link).
- Request/response bodies are **streamed**, never buffered — firmware `.bbf`
  images and encrypted print files under `/f/*` pass through without loading
  into memory.

## Telemetry (OpenTelemetry) rides the same hop — automatically

If a printer has the SpoolSync OpenTelemetry exporter enabled, it POSTs its
compact log/metric batches to `/api/v1/printer-callbacks/otel/{logs,metrics}` on
**the same endpoint it is already configured with** (the firmware reuses its
SpoolSync host/port for OTel — it never opens a second connection). So the moment
a printer points at this proxy, its OTel traffic flows through here too — plaintext
on the LAN → TLS to the cloud — with **no extra configuration or registration**.
The backend expands the batches into OTLP and forwards them to the fleet
collector. (Verified end-to-end: a `POST …/otel/metrics` through the proxy arrives
upstream with the printer's `Fingerprint`/`Token` intact and the `Host` rewritten.)

## Security caveat — read this

The LAN hop is **plaintext**. That plaintext carries the printer's forwarded
Prusa token plus all telemetry and remote commands. Anyone who can sniff that
segment can read the token and the traffic.

**Run this only on a trusted / segmented LAN. Never expose the plaintext port to
the internet.** Do not port-forward it, do not put it on an untrusted VLAN, do
not bind it to a public interface. The security boundary is: plaintext stays on
your LAN, and the public hop to the cloud is always TLS (and this proxy verifies
the upstream certificate by default).

## Run it

### Docker / Compose

```sh
docker compose up -d --build
# health check (does not touch upstream):
curl http://127.0.0.1/healthz
```

Edit environment in `docker-compose.yml`. For a flat LAN with no extra NAT hop,
switch the service to host networking (see the commented `network_mode: host`
note in the compose file — Linux hosts only).

### systemd (bare metal — Raspberry Pi / mini-PC)

```sh
sudo mkdir -p /opt/spoolsync-lan-proxy
sudo cp server.js package.json package-lock.json /opt/spoolsync-lan-proxy/
(cd /opt/spoolsync-lan-proxy && sudo npm ci --omit=dev)

sudo cp spoolsync-lan-proxy.service /etc/systemd/system/
sudo install -m 0644 lan-proxy.env.example /etc/spoolsync-lan-proxy.env   # then edit
sudo systemctl daemon-reload
sudo systemctl enable --now spoolsync-lan-proxy
sudo systemctl status spoolsync-lan-proxy
```

The unit runs unprivileged (`DynamicUser=yes`) and is granted
`CAP_NET_BIND_SERVICE` so it can bind port 80 without root.

### Plain Node (dev / testing)

```sh
npm install
LISTEN_PORT=8899 npm start
curl http://127.0.0.1:8899/healthz
```

## Environment variables

| Variable                | Default                | Description                                                                 |
| ----------------------- | ---------------------- | --------------------------------------------------------------------------- |
| `LISTEN_ADDR`           | `0.0.0.0`              | Bind address for the plaintext listener.                                    |
| `LISTEN_PORT`           | `80`                   | Plaintext port the printer connects to.                                     |
| `UPSTREAM_HOST`         | `spoolsync.honex.life` | Cloud backend host (TLS is re-originated here; also the SNI / `Host`).      |
| `UPSTREAM_PORT`         | `443`                  | Cloud backend TLS port.                                                     |
| `UPSTREAM_INSECURE_TLS` | *(unset)*              | Set to `1` to disable upstream cert verification. **Testing only** — logs a warning. |

`/healthz` returns `200` locally without proxying upstream, for container /
systemd health checks.

## Per-printer opt-in guide

This is **opt-in per printer**, and cloud-direct and proxied printers coexist:

- **Printer you want on the proxy:** on the printer, go to
  **Settings → SpoolSync** and set the server URL to
  **`http://<lan-proxy-ip>`** — note **http**, not https (add `:<port>` only if
  you changed `LISTEN_PORT` from 80). That printer now sends plaintext to this
  box, which forwards it to the cloud over TLS.
- **Every other printer:** leave the server URL as the cloud-direct
  **`https://spoolsync.honex.life`**. Nothing changes for them.

Typically you move only the Core One L (or any printer whose TLS handshake
fails) onto the proxy and leave the rest cloud-direct.

## Notes

- Stack matches the SpoolSync backend: Node ESM (`"type": "module"`).
- Proxy engine: [`http-proxy-3`](https://www.npmjs.com/package/http-proxy-3)
  (maintained fork of `node-http-proxy`) — native streaming, WebSocket
  upgrade proxying, per-target TLS options, and `changeOrigin` Host rewrite.
