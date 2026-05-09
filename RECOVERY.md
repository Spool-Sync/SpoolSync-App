# Recovery notes — SpoolSync restore (2026-05-31)

The GitLab project `git@gitlab.com:honex/SpoolSync.git` was accidentally deleted.
This repository was reconstructed from the best available sources. No single source
held the complete latest state, so it was assembled from three:

| Source | Date | Used for |
|---|---|---|
| Deployed Docker image `artifacts.honex.life/spoolsync/backend:latest` | built 2026-05-09 (GitLab CI) | **Backend** — authoritative latest source (full readable JS) |
| Deployed Docker image `artifacts.honex.life/spoolsync/frontend:latest` | built 2026-05-09 (GitLab CI) | **Frontend** — minified production build only (no sourcemaps) |
| Local working copy `~/Projects/ai-projects/SpoolSync` | ~2026-03-31 (+ uncommitted work) | **Frontend** — best available *editable* source; git history |
| GitHub `Spool-Sync/SpoolSync-App` | 2026-03-12 | (stale; superseded by the local copy) |

## Commit history of the restore

1. `ci: add GitLab CI/CD pipeline...` (fcb436f) — last committed state in the local copy.
2. **Restore in-progress local working tree** — the 70 uncommitted local changes
   (Files/Timelapses views, custom-filament components, files store, backend WIP).
3. **Sync backend to deployed 2026-05-09 image** — backend source replaced verbatim
   with the production image's `/app`, making the backend the true deployed latest.
   Prisma migrations (through `20260408`) are now tracked (were previously gitignored).
4. **Add deployed 2026-05-09 frontend build** — see below.

## ⚠️ Frontend caveat (important)

The **latest frontend SOURCE could not be recovered.** The production frontend image
contains only a **minified Vite build with no sourcemaps**, and no frontend source repo
or build artifact with sourcemaps exists in the registry, on GitLab, or on disk.

- `frontend/src/` in this repo is the **local editable source** (~6 weeks behind the
  2026-05-09 deploy, but the newest editable source that exists).
- `_deployed-image-2026-05-09/frontend-dist/` is the **exact minified build that was
  running in production** on 2026-05-09, preserved verbatim for reference and for any
  future de-minification / diffing to recover the missing ~6 weeks of frontend changes.

To fully restore the latest frontend you must either re-apply the post-March frontend
changes by hand (diffing against the minified bundle) or rebuild from a source backup
if one surfaces.

## Reproduce the deployed artifacts

```bash
docker pull artifacts.honex.life/spoolsync/backend:latest    # readable backend source under /app
docker pull artifacts.honex.life/spoolsync/frontend:latest   # minified build under /usr/share/nginx/html
```
