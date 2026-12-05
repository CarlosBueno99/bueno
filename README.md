# Bueno

Personal dashboard for Spotify, Steam/CS2, location history, private notes, and small utilities.

React 19 + Vite + TanStack Router, Clerk authentication, Hono API, and Neon/Postgres through Drizzle. Managed Neon Realtime streams live query results directly to the browser. A separate Node worker refreshes Spotify/Steam and discovers/enriches/archives CS2 demos. It supports continuous operation or bounded cron invocations. The active application has no Convex dependency; `convex/` and the development-only Convex CLI remain temporarily for controlled legacy retirement and recovery.

## Development

Install with `pnpm install --frozen-lockfile`, copy `.env.local.example` to `.env.local`, and inject your local/staging configuration. Use a fresh database and reviewed Clerk subject mapping; signup defaults to viewer. Apply reviewed migrations with `pnpm db:migrate` using a direct database URL. Enable Realtime on that Neon branch, allow the actual browser origin, and set `NEON_REALTIME_URL`, `NEON_REALTIME_SECRET`, and `NEON_REALTIME_DATABASE`. Then run:

```sh
pnpm dev
pnpm worker
```

The client is at `http://127.0.0.1:5173`; Hono at `http://127.0.0.1:3000`. Set `FRONTEND_URL` to the actual client origin(s) and Clerk authorized parties. `DATABASE_URL` is the pooled API/worker query URL; `DATABASE_DIRECT_URL` is used for migrations and the worker's dedicated leadership connection. Secret values are server-only. `WORKER_ENABLED` defaults to false; enable it deliberately in the target environment.

`pnpm build` builds artifacts without deploying anything. `pnpm start` serves API and built static assets; `pnpm start:worker` runs the standalone worker. `pnpm typecheck`, `pnpm test`, and `pnpm test:e2e` validate the migration. `pnpm realtime:soak` is the read-only deployed soak and cold-start gate described in the cutover runbook. The ordinary browser suite exercises REST fallback with synthetic Clerk authentication; `pnpm test:e2e:neon` tests actual managed Neon live results on an isolated branch. Hosting and provider checks are separate release gates.

## Data and behavior

- Typed Hono reads/writes supply safe DTOs. Neon live queries stream full authorized results into TanStack Query, with shared serializers and optimistic notes. Database role joins revoke rows live; account/sign-out changes clear private state.
- Safe settings expose connection flags; credentials are encrypted in an unpublished table and are write-only in the browser. Blank inputs retain saved credentials.
- Spotify OAuth starts at an authenticated Hono endpoint with expiring, one-use, session/browser-bound state and a fixed callback URI. Now-playing requests share a visibility-aware ten-second cache/query.
- Apple Shortcuts POST `/api/location` retains its shared `LOCATION_API_KEY` payload and response contract. Body user IDs must match the configured owner or approved legacy owner ID. History reads require caller owner/relatives authorization.
- Manual CS2 and refresh buttons enqueue durable jobs; no Steam TCP/S3 work runs inside Vercel requests. Jobs expose state, retries and safe failures. Scheduled Spotify/Steam jobs target the designated owner; CS2 targets all configured accounts.
- S3 demo archiving is optional and disabled by default. Set `CS2_ARCHIVE_ENABLED=true` with valid AWS credentials and `CS2_DEMOS_S3_PATH` to enable it. While disabled, CS2 discovery/enrichment still runs, existing S3 references are retained, and pending demos can be archived after storage is configured.
- `/youtube` (admins) syncs playlists between YouTube accounts once. Accounts connect through Google OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI` ending in `/api/youtube-callback`; scope `youtube`) or a read-only API key plus channel ID/@handle, which can only be a one-way source. **Full** copies each side's playlists to the other and merges same-named ones without removing anything. **One way** copies A to B; B's existing playlists are either kept (name collisions get a `(before sync <date>)` suffix) or deleted after typing B's channel name. The plan is stored once and executed by the worker step by step: it continues across batches, pauses at the daily quota (50 units per video added) and resumes after the Pacific-midnight reset, and can be cancelled.
- `/match` reads a configured `DEMO_JSON_PATH` artifact. The previous `app/demo.json` was not tracked; absent artifacts return an explicit 404 rather than inventing match data.

## Architecture

| Directory                                     | Responsibility                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| `src/`, `components/`                         | React UI, typed query hooks, session-scoped cache and shared live subscriptions                  |
| `shared/`                                     | Domain contracts and runtime input validation                                       |
| `server/app.ts`, `server/routes/`             | Shared Hono routing/auth/policies; same app locally and on Vercel                   |
| `server/db/`, `drizzle/`                      | Relational schema, bounded pg pools, serializers, reviewed SQL migrations           |
| `server/services/`, `server/jobs/`, `worker/` | Provider integrations, encrypted credentials, durable jobs and one scheduler        |
| `scripts/migration/`                          | Full snapshot manifest, deterministic import, protected archives and reconciliation |
| `infra/`                                      | Standalone worker container configuration                     |
| `tests/`                                      | Synthetic behavioral/API/database/security/import/browser tests                     |

Railway serves the production frontend and Hono API at https://carlosbueno.xyz. The same Hono app also has a Vercel `fetch` adapter. Browsers connect directly to managed Neon Realtime. The worker exits between five-minute cron invocations and has serverless enabled. Hidden tabs pause subscriptions and capability renewals; active authenticated tabs still renew authorization through Hono/Postgres. See [Neon Realtime implementation and validation](docs/NEON_REALTIME_IMPLEMENTATION.md).

## Migration and operations

Production cutover completed on 2026-12-05. All 1,285 source records reconciled
with zero differences, migration `0004` is applied, and the production worker's
Steam and Spotify refreshes succeeded. Legacy Convex is paused. S3 archival is
deferred; enable `CS2_ARCHIVE_ENABLED` on both API and worker after configuring
the worker's AWS credentials and bucket path. See the
[cutover evidence](docs/NEON_REALTIME_IMPLEMENTATION.md#production-cutover--2026-12-05).

Current documents:

- [Neon Realtime architecture and evidence](docs/NEON_REALTIME_IMPLEMENTATION.md): the live-query design, authorization, limits, and deployment validation.
- [Operations](docs/OPERATIONS.md): deployment, worker, monitoring, and recovery.
- [Cutover and recovery runbook](docs/CUTOVER.md): release gates, including the realtime soak.
- [Real data migration](docs/REAL_DATA_MIGRATION.md) and [Railway preview and E2E](docs/RAILWAY_E2E.md). S3 setup is in `docs/AWS_S3_SETUP.md`.

The Electric-era [design](docs/history/ELECTRIC_IMPLEMENTATION.md) and [validation](docs/history/ELECTRIC_VALIDATION.md), and the original plan in `.hermes/plans/`, are historical records only.

Release scope: this branch also introduces the independent YouTube playlist sync (`/youtube`, migration `0002_youtube_sync`). It shares no code path with the data migration, but its migration is already applied on the preview branches, so it ships with this release rather than separately; call it out on its own in release notes and smoke-test it independently.

Builds do not deploy or switch traffic. Follow the cutover runbook for future data moves. After replacement writes begin, recover by fixing forward or a verified Neon restore with explicit consent for acknowledged-write loss. Retain the encrypted migration mappings/archives through the data-retention period.
