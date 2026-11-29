![SpoolSync](https://github.com/user-attachments/assets/7a6f979d-91c9-4696-a6d2-1c60212457d5)

**SpoolSync** is local-first filament tracking software. You run it on your own server or home
network: it tracks your spools, filament types, storage and usage, takes live weights from ESP32
scales, reads NFC tags, and follows your printers. Your data stays with you, and it works without
a cloud service.

**[Website](https://www.spool-sync.com/)** · **[Documentation](https://docs.spool-sync.com/)** ·
**[Get started](https://docs.spool-sync.com/guide/getting-started.html)**

![Dashboard](docs/screenshots/dashboard.png)

## Documentation

Everything about installing, using and extending SpoolSync is on the docs site:

- [Getting started](https://docs.spool-sync.com/guide/getting-started.html): run it with Docker
  Compose and create the first administrator.
- [User guide](https://docs.spool-sync.com/guide/): spools, filament types, weighing, storage,
  printers and users.
- [Self-hosting](https://docs.spool-sync.com/self-hosting/): Docker Compose, Kubernetes,
  configuration, sign-in, backups and upgrades.
- [REST API reference](https://docs.spool-sync.com/reference/rest-api.html), generated from
  [`backend/openapi.yaml`](backend/openapi.yaml). A running server also serves it at
  `/api/openapi.json`.
- [Development](https://docs.spool-sync.com/development/): architecture, local setup and
  contributing.

## This repository

| Path | What it is |
| --- | --- |
| `backend/` | Node.js API (Express, Prisma, Socket.IO), printer integrations, OpenAPI spec |
| `frontend/` | Vue 3 + Vuetify web app |
| `helm/` | Helm chart |
| `docker-compose.yml` | Docker Compose setup |
| `hardware/` | Spool Scale board design |

## Contributing

Issues and merge requests are welcome. See
[Contributing](https://docs.spool-sync.com/development/contributing.html) for the workflow and
conventions.

## License

[GPL-3.0](LICENSE).

## Credits

Inspired by Spoolman and the OpenPrintTag project.
