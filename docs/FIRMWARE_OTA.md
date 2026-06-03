# Firmware build, distribution & over-the-air updates

This document describes how SpoolSync printer firmware is built, published, and
pushed to printers over the air.

```
 ┌──────────────┐   v* tag    ┌──────────────────┐   .bbf + manifest   ┌───────────────┐
 │ prusa-firmware│ ─────────▶ │  GitLab CI build  │ ──────────────────▶ │  Honex CDN     │
 │   (repo)      │            │  (all models)     │                     │ ns: prusa-     │
 └──────────────┘            └──────────────────┘                      │     firmware   │
                                                                        └──────┬────────┘
                                                                manifest KV    │ .bbf
                                                                   read        ▼
 ┌──────────────┐  WebSocket (inline download)  ┌──────────────────────────────────┐
 │   Printer    │ ◀──── T-frame .bbf chunks ──── │      SpoolSync backend           │
 │ (Buddy FW)   │ ───── inline range requests ─▶ │  GET /firmware/available         │
 │              │ ◀──── M997 (flash + reboot) ── │  POST /firmware/update {version}  │
 └──────────────┘                                └──────────────────────────────────┘
```

## 1. Build & publish (CI)

`prusa-firmware/.gitlab-ci.yml` builds the release/boot firmware for every
standalone model — **mini, mk3.5, mk4, ix, xl, coreone, coreonel** — in parallel
(`build.py --preset <model> --bootloader yes -D SPOOLSYNC_DEFAULT_URL=…`, the
same invocation as the manual `build_prusa_fw.sh`).

On a **`v*` git tag** the pipeline:

1. uploads one version-stamped file per model to the Honex CDN
   (`prusa-firmware-<model>-<version>.bbf`). Because every version has a unique
   name, **old versions are never overwritten** — they stay addressable forever.
2. accumulates a `manifest` key in the CDN value-store that lists **every
   version ever published**:

   ```jsonc
   // GET https://cdn.honex.life/value-store/prusa-firmware/manifest
   {
     "updated_at": "2026-06-03T…Z",
     "latest_version": "6.5.3+177",
     "versions": [
       { "model": "mk4", "version": "6.5.3+177",
         "file": "prusa-firmware-mk4-6.5.3+177.bbf",
         "url": "https://cdn.honex.life/file/prusa-firmware/prusa-firmware-mk4-6.5.3+177.bbf",
         "size": 4194304, "sha256": "…", "built_at": "…", "commit": "…" },
       …
     ]
   }
   ```
3. creates a **GitLab release** with one asset link per model pointing at the CDN.

The published version label is `<version.txt>+<suffix>`, where the suffix comes
from the tag (`v6.5.3+177`) or the pipeline IID. The firmware reports this exact
string as its version, so the backend's "is an update available?" comparison
against the printer's reported version works.

### Required CI variable

| Variable          | Notes                                                        |
|-------------------|-------------------------------------------------------------|
| `HONEX_CDN_TOKEN` | `cdnkey.*` token scoped to the `prusa-firmware` namespace. Masked + protected. |

To cut a release: tag the firmware repo `vX.Y.Z` (optionally `vX.Y.Z+N`) and push
the tag.

## 2. Update a printer (backend → printer over the websocket)

SpoolSync-integrated printers keep a persistent Prusa-Connect-style **websocket**
to the backend (`connectMode: "connect_server"`). The update reuses the
firmware's existing **inline-download protocol** — no firmware change was needed.

Endpoints (`src/routes/printers.js`):

| Method & path                                  | Permission       | Purpose                               |
|------------------------------------------------|------------------|---------------------------------------|
| `GET  /printers/:id/firmware/available`        | `printers:view`  | Versions for the printer's model + whether it can update. |
| `POST /printers/:id/firmware/update {version}` | `printers:edit`  | Push the chosen `.bbf` and flash it.  |

Flow (`src/services/firmwareService.js` + `src/websocket/connectWs.js`):

1. Refuse unless the printer is `connect_server` **and** has a live websocket.
2. **Busy check** — a `PRINTING`/`PAUSED` printer returns **409**.
3. Download the chosen `.bbf` from the CDN into memory.
4. Send `START_INLINE_DOWNLOAD {path:/usb/spoolfw.bbf, orig_size, team_id, hash}`
   over the websocket. The printer then requests byte ranges and the backend
   streams them back as `T<file_id>` binary frames (`serveInlineRange`).
   - The firmware writes the bytes straight to `/usb/` and does **not** verify
     the `hash` on the inline path, so it is an opaque server-chosen token.
5. When the whole file has been served, queue `M997 S0 O /usb/spoolfw.bbf` — the
   printer flashes and reboots.

Progress is reported via Socket.IO: `printer:firmware_progress`,
`printer:firmware_flashing`, `printer:firmware_error`. The UI lives in
`PrinterDetailView.vue` ("Firmware Update" card).

### Scope

- **Custom-firmware printers only, by design.** Only printers running SpoolSync
  custom firmware (`connectMode: "connect_server"`, i.e. they hold the Connect
  websocket) can be updated. Stock PrusaLink printers (`connectMode: "local"`)
  are **not** updated by SpoolSync — the Firmware Update card is hidden for them
  and the API rejects them.
- One transfer per printer at a time; a reconnect aborts an in-flight transfer
  (the firmware resets its download state on reconnect).

## 3. Configuration (backend env, optional)

| Env var               | Default                  | Purpose                       |
|-----------------------|--------------------------|-------------------------------|
| `FIRMWARE_CDN_BASE`   | `https://cdn.honex.life` | CDN base URL.                 |
| `FIRMWARE_CDN_NS`     | `prusa-firmware`         | CDN namespace.                |

## 4. Tests

`backend/test/firmware.test.mjs` (run `node --test test/firmware.test.mjs`) covers
the model→preset mapping for every real firmware `printer_model` id string,
version ordering, and the full inline-transfer protocol (push a buffer, simulate
the firmware's chunk requests, assert byte-perfect reassembly and completion).
