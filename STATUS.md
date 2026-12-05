# Status

Last updated: 2026-12-05

> **Keep this file short (under ~100 lines).** It holds only the current state and open items.
> When work finishes, replace its entry here with one line. Don't add a write-up: the commit
> message is the record. The full history up to 2026-12-05 (per-phase decisions, measurements,
> verification matrices) is in `docs/status-archive.md`, which is frozen. Search it with grep;
> it is too long to read whole.

## Where things stand

- **Live:** [pdfkit.zeeshanai.cloud](https://pdfkit.zeeshanai.cloud), API at `api.pdfkit.zeeshanai.cloud`.
  Single Coolify Docker Compose resource `b1s6cgebvkpxxrzzjp2d2244`. A push to `main` deploys via
  `.github/workflows/deploy.yml`. Deploy, env and local-dev details are in `README.md`.
- **All 12 tools live.** Phases 0–11 are built and pushed. Phase 11 (offload visibility) part 4 was the last planned phase.
- **Daytona offload is ON in production** (`DAYTONA_ENABLED=true`) for `ocr`, `word`, `markdown`, `compress`.
  Production snapshot is `pdfkit-toolchain-c36b2f0311d2`. Backend uses Daytona SDK `2.1.0` through the
  `daytona.v0` namespace, because this account's key is rejected by the v2 API.
- **Admin dashboard** (`/admin`) is deployed, with sandbox usage/cost tiles and a VPS-vs-sandbox split.
- **MCP server** `pdfkit-mcp-server@0.1.2` is on npm (docs at `/mcp`). Release: bump `mcp/package.json`, push tag
  `mcp-v<version>`. The `NPM_TOKEN` secret must be a granular token with "Bypass 2FA".
- Backend suite: ~225 passed, ~70 skipped locally (the skips need the toolchain image or a live Daytona key).
  No frontend test framework exists. Frontend changes are checked with `tsc` / `eslint` / `next build` plus manual runs.

## Open items

1. **Live verification of Phase 11 parts 1–4**, never formally recorded. Run a real offloaded OCR batch and check:
   the "secure cloud sandbox" pill; `/health` `.daytona` block and `sandboxes` 0 → N → 0; a row in
   `pdfkit.sandbox_runs` with a plausible `alive_seconds`; the dashboard's VPS-vs-sandbox split and the `· sandbox`
   marker in recent runs. Also one forced fallback (bad `DAYTONA_SNAPSHOT`), which should show as VPS.
   Compare the estimated cost against Daytona's Spending page ~48 h later.
2. **Tune `DAYTONA_MIN_FILES` / `DAYTONA_MIN_BYTES`** against real batch sizes. The 5 MiB default is arbitrary.
3. **Phase 8 browser pass:** all backend tools with 3 files each (file counter, climbing bar, Cancel mid-OCR,
   `/progress` blocked → indeterminate bar). Also a 10-minute idle SSE stream through Traefik with no 502.
4. **Known rough edge:** with `API_TOKEN_SECRET` unset, the backend degrades to open but the frontend's `/api/token`
   returns 503, so every backend tool fails. Fix it before deploying anywhere new.
5. Two older snapshots (`04701fea2e5e`, `c0b19810897b`) are unused on the Daytona account and can be deleted.

## Gotchas worth knowing before touching things

- `frontend/Dockerfile` uses `npm install`, not `npm ci`: the Windows-resolved lockfile lacks Linux optional deps.
- Compose services use `expose`, not `ports`, because host port 8000 is Coolify's. `docker-compose.override.yml` adds
  the ports back for local dev.
- `NEXT_PUBLIC_SITE_URL` / `NEXT_PUBLIC_API_URL` are **build-time** vars. Backend `CORS_ORIGINS` must name the frontend origin.
- Bumping `backend/Dockerfile`, `pyproject.toml` or `uv.lock` renames the snapshot. CI builds it, but
  `DAYTONA_SNAPSHOT` in Coolify must be updated **by hand**. Until then offload falls back to the VPS.
- Backend tests: `docker compose --profile test run --rm --build backend-tests` (the runtime image has no pytest).
  `uv run pytest` on the host works, but skips the toolchain tests.
- `/tmp/pdfkit` in the container is a tmpfs, so `docker cp` can't read it. Use `docker compose exec -T backend base64 -w0 //tmp/pdfkit/<file>`.
- eslint's `react-hooks/set-state-in-effect` is an error. Derive with `useMemo` instead.
- Traefik gzips small responses, so `Content-Length` is the compressed size. Download truncation checks must skip
  `Content-Encoding`d bodies (frontend `lib/api.ts` and `mcp/`).
