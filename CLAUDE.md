# PDFKit

A self-hosted, iLovePDF-style web app offering 12 PDF tools. Workflow: pick files → configure in a right sidebar → big CTA → download. UI takes inspiration from the `iLovePDF/` reference screenshots but does not copy them.

**`STATUS.md`** is a short file covering current state, open items and deploy gotchas. Read it only when the task needs it: starting planned/phase work, deploying, touching Daytona/offload config, or when asked what's left. Don't read it for a self-contained fix. The full history up to 2026-12-05 is frozen in `docs/status-archive.md` (~3000 lines). **Never read that one whole**; grep it for a specific section. Full phase-by-phase task breakdown lives in `docs/phases/phase-N-*.md`. The original combined plan (kept for reference, not for task tracking) is `docs/PLAN.md`.

## Stack & architecture decisions

| Decision | Choice |
|---|---|
| Frontend | Next.js 15 (App Router, TS, Tailwind, shadcn/ui), no `src/` dir, `@/*` alias |
| Backend | Separate Python FastAPI app, managed with `uv` |
| Processing split | **Browser** (pdf-lib/pdf.js, no upload): Merge, Split, Rotate, Organize, Page Numbers, PDF→JPG (page mode). **Backend**: Compress, OCR, Protect, Unlock, PDF→JPG (extract-images mode), PDF→Word (pdf2docx), PDF→Markdown (anydoc) |
| Deployment | Coolify on Hostinger VPS (`zeeshanai.cloud`), two Docker services via `docker-compose.yml` |
| Accounts / storage | None. No user accounts, no persisted files — everything is per-request/ephemeral |
| OCR languages | 14 installed (Arabic, Chinese Simplified, Dutch, English, French, German, Hindi, Italian, Japanese, Portuguese, Russian, Spanish, Swedish, Urdu); adding one is a `tesseract-ocr-<code>` line in `backend/Dockerfile` plus a `LANGUAGE_NAMES` entry, never a frontend change — the UI reads `GET /ocr/languages` |
| Upload limit | 50 MB per file, enforced both client-side (fast-fail) and server-side |
| App name | **PDFKit** — kept as a single constant so it's easy to rename |

Local machine has Node 24, Python 3.12, uv, Docker — but **not** Ghostscript/qpdf, so the backend is always run via Docker, in dev and prod alike.

## Repository layout

```
PDFToolkit/
├── frontend/                 Next.js app
├── backend/                  FastAPI app (uv-managed)
├── mcp/                      MCP server for coding agents (npm: pdfkit-mcp-server)
├── docker-compose.yml        local dev + Coolify "Docker Compose" resource
├── iLovePDF/                 reference screenshots — local only (gitignored), don't copy pixel-for-pixel
├── docs/
│   ├── PLAN.md                original full plan (reference only)
│   ├── phases/                phase-N-*.md — the actual task breakdown, work from these
│   └── status-archive.md      frozen pre-2026-12-05 session log — grep, never read whole
├── STATUS.md                  current state + open items (short; read when needed)
└── CLAUDE.md                  this file
```

## Key conventions

- **`lib/tools.ts`** is the single registry for all 12 tools (`{ id, slug, name, tagline, description, icon, accent, multiple, ctaLabel, runsIn }`). Landing grid, nav, per-page metadata, and "continue to another tool" links all read from it — never hardcode tool info elsewhere. `runsIn` is `browser | backend | hybrid` and is what decides whether the 50 MB cap applies to a file.
- **Hydration rule** (global, from `~/.claude/CLAUDE.md`): any component tree using browser-only APIs at init (`crypto.randomUUID()`, canvas, `File`, `window.*`) must be loaded with `next/dynamic` + `{ ssr: false }`. Every tool workspace in this app qualifies.
- **`ToolShell`** owns the `select → configure → processing → done | error` state machine and the three-column layout (canvas + fixed-width right sidebar, sidebar stacks below `lg`). Every tool page is a thin wrapper around it plus a tool-specific options panel.
- **SEO surface.** Because every workspace is `ssr: false`, a tool route's crawlable content is entirely server-rendered alongside it: `app/(tools)/<slug>/page.tsx` renders `ToolPage` + `ToolSeoSection` + `ToolJsonLd`. The copy lives in `lib/seo/tool-content.ts` (one entry per `ToolId`: `title`, `h1`, `howTo`, `intro`, `steps`, `faqs`) and is the source of the `<title>`, the page's **single `h1`**, and the FAQ structured data. Headings inside the workspace are `h2`/`h3` for that reason — don't promote one back to `h1`. `robots.ts`, `sitemap.ts` and `llms.txt/route.ts` all generate from the tool registry, so a new tool needs no edit in any of them, only a `TOOL_SEO` entry (the `Record<ToolId, ToolSeo>` type enforces this).
- The footer now renders on **both** route groups. `app/(tools)/layout.tsx` needs it because the header's "All tools" menu is a Radix dropdown whose links are absent from the HTML until it opens, so the footer is a tool page's only crawlable path to the others. `ToolPage` keeps a `min-h-[calc(100svh-4rem)]` floor so the workspace still owns the first viewport.
- Backend passwords (Protect/Unlock) go to `qpdf` via `--password-file`, never as a bare CLI arg — avoids leaking via `ps`.
- Backend subprocess calls go through `app/services/runner.py` (timeout + `Semaphore(MAX_CONCURRENT_JOBS)`), not raw `asyncio.create_subprocess_exec` calls scattered in services. It streams both pipes concurrently and takes an `on_line` callback — **both pipes, always in one `gather`**; draining one at a time deadlocks on a chatty child, which is what `communicate()` used to prevent.
- **Progress** (`app/services/progress.py`) is a latest-value snapshot per job, reached through a `ContextVar` that the `job_publisher` dependency binds — services call `progress.current()` and never branch on whether anyone is listening. Everything degrades to `NULL`, a no-op publisher: progress must never be able to fail a request. The client generates the job id, opens `GET /progress/{id}` (SSE, read with `fetch` so it can carry the token), then posts with `X-Job-Id`.
- **Offload** (`app/services/offload.py`) moves a CPU-heavy batch into a per-request Daytona sandbox, where `app/tools/remote_job.py` runs the same per-file service functions. A driver opts in with three lines at the top of its batch function (`maybe_offload(...) is not None`); `None` means "run locally" and is the ordinary answer, not an error. **Off by default** (`DAYTONA_ENABLED=false`) and **nothing outside `offload.py` imports `daytona`** — everything is behind the `SandboxPool` protocol, which is what lets the tests run the real shim as a local subprocess. An infrastructure failure falls back to the local loop silently; a *document* failure (a 422 from an encrypted PDF) surfaces verbatim and must never be retried locally — and once **any** file of the batch has produced a result, the silent fallback is off the table for the whole batch (a lost sandbox is then a 502 `remote_job_interrupted`, because a local rerun would duplicate already-billed work). A batch is **sharded across up to `DAYTONA_MAX_SANDBOXES` sandboxes** run concurrently — one semaphore permit is one sandbox, not one request — and their independent progress streams are folded back into the single bar the frontend already draws by `offload.FanIn`, which works in whole files because each shard's own percentage is a percentage of its own slice. Outputs are recombined in **shard order, never completion order**: Compress's per-file `FileStat` list zips against `batch.files` positionally. All four CPU-heavy operations have a head — `ocr`, `word`, `markdown`, `compress` — and `DAYTONA_OPERATIONS` gates them individually. Compress's head is the only one that is more than `return offloaded`: `maybe_offload` always hands back `list[OutputFile]`, so `CompressionResult`'s sizes are re-derived there from `upload.size` and the downloaded bytes, deliberately duplicating the local path's four lines rather than sharing a helper. **Teardown is four layers, not one:** the per-shard `try/finally`, then `ephemeral=True` + `auto_stop_interval` + `ttl_minutes` on every create, then `offload.sweep_orphans()` from `main.py`'s lifespan — which deletes anything still carrying `offload.LABELS` at startup, since a Coolify redeploy `SIGKILL`s uvicorn and skips every `finally`. The sweep is best-effort by contract: it catches everything, logs loudly either way, and must never be able to stop the app starting.
- **The sandbox snapshot's name is its content.** `.github/workflows/snapshot.yml` builds `pdfkit-toolchain-<12 hex>` — a digest of `backend/Dockerfile` + `pyproject.toml` + `uv.lock`, computed by `scripts/build_snapshot.py --print-name` so CI and a human cannot disagree — on a push touching those three files, and warms it weekly so Daytona does not deactivate it. **Nothing updates `DAYTONA_SNAPSHOT` automatically**: a toolchain bump that has not been snapshotted must fail to create a sandbox and fall back to the VPS, never silently run a toolchain that no longer matches the lockfile. `_DaytonaPool.provision()` wakes a deactivated snapshot and retries exactly once, never in a loop.

- **Per-process state is per-process.** `runner._slots`, `ratelimit._windows` and `progress.registry` all assume uvicorn's `--workers 1` (`backend/Dockerfile`). Two workers would silently double every ceiling.
- **API auth is a cost gate, not a security boundary** (`app/services/auth.py`, `frontend/app/api/token/route.ts`). A short-TTL HMAC token stops scripted third-party use of the API; it does nothing against a token copied out of devtools, and this app has no accounts. `auth.py` and `ratelimit.py` read `config.X` **at call time** — a `from app.config import X` binds a copy at import and makes `monkeypatch` silently useless in tests.
- Routers are grouped in `app/routers/__init__.py` by what they need (`PROCESSING_ROUTERS` / `STREAM_ROUTERS` / `OPEN_ROUTERS`) and `main.py` attaches the dependencies at include time, so a new endpoint cannot forget the rate limit, the token check or the publisher.
- Progress lines from the shims go to **stderr**, never stdout. For `anydoc_cli` that is load-bearing: `markdown.py::_parse` reads every JSON object on stdout as a per-file status and indexes the first positionally, so a line there breaks PDF→Markdown on scanned documents only. `-dQUIET` is gone from the Ghostscript command line for the same reason (its `Page N` lines are the progress), and OCRmyPDF **keeps** `--quiet` and reports through `--plugin app/tools/ocr_progress.py` — there is no flag that makes it report progress into a pipe.
- Two Python libraries are driven through shims in `app/tools/` rather than their own CLIs: `anydoc_cli.py` (PDF→Markdown, batched) and `pdf2docx_cli.py` (PDF→Word, which patches pdf2docx so it stops deleting the spaces between words on PDFs that position each word separately). Both are launched as `[sys.executable, "-m", "app.tools.<name>", ...]` with `cwd=_PACKAGE_ROOT`. Don't "simplify" either back to the packaged CLI.
- Test fixtures (`frontend/test-fixtures/`: `sample-text.pdf` 5 pages of real text, `sample-scanned.pdf` 2 image-only pages with no text layer, `sample-protected.pdf` the text one encrypted with password `hunter2`) are committed and reused across phases 2–6's manual verification matrices — don't recreate them per phase. `frontend/scripts/make-test-fixtures.mjs` regenerates the first two if they are ever lost; the encrypted one needs qpdf from the backend image (command printed by the script).

- **MCP server (`mcp/`)** is a separate TypeScript package (`pdfkit-mcp-server` on npm, MCP SDK v2, stdio only), **not** part of `docker-compose.yml` and not deployed to the VPS: users run it locally with `npx`, because only a local process can take file paths. It calls the production API **exactly like the browser does** (anonymous token from `POST /api/token`, `X-Job-Id` + `/progress` SSE bridged to MCP progress notifications), so it needs no backend change and inherits the same per-IP rate limits. The seven local tools are ports of `frontend/lib/pdf/*.ts` onto `Uint8Array` (pdf-lib; pdf.js + `@napi-rs/canvas` for PDF→JPG and `pdfkit_info`) — **a rule change in a browser tool should be mirrored in `mcp/src/local/pdf.ts`**. Security lives in `mcp/src/paths.ts`: reads/writes confined to the launch directory + `PDFKIT_ALLOWED_DIRS` (checked on realpaths; the home folder and filesystem root are never implicit roots), inputs must carry `%PDF-`, outputs never overwrite without `overwrite: true`. The download-truncation check skips `Content-Encoding`d bodies: Traefik gzips small responses and then `Content-Length` is the compressed size. `npm run smoke` exercises all 15 tools against the live API; `SMOKE_LOCAL_ONLY=1` skips the API half. Releases: bump `mcp/package.json`, push tag `mcp-v<version>` → `.github/workflows/mcp-publish.yml` publishes with provenance (needs the `NPM_TOKEN` secret). The public docs page is `app/(site)/mcp/page.tsx`, fed by `frontend/lib/mcp.ts` — add a tool there when one is added to the package.

## Working across sessions

Each phase in `docs/phases/` is sized for one session. When starting planned work:
1. Read `STATUS.md` for the current state and open items.
2. Read that phase's `docs/phases/phase-N-*.md` for the task list and verification steps.
3. At the end of the session, update `STATUS.md` **by editing it in place**: add or close open items, and change the "Where things stand" bullets. Don't append session write-ups. Detailed reasoning, measurements and verification belong in the commit message (or a lasting convention here in `CLAUDE.md`). `STATUS.md` must stay under ~100 lines.

## Deferred/skill notes
- Use the `design-taste-frontend` skill when making UI/visual decisions (Phase 1 landing page, per-tool panels).
- Use the `nextjs-best-practices` and `vercel-react-best-practices` skills where relevant when writing frontend code (data fetching, Server/Client Component boundaries, performance-sensitive components).
- Use the `add-app-to-coolify` skill for the Phase 7 deploy — don't hand-roll Coolify setup steps.
