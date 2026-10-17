# Bueno

Personal dashboard for Spotify, Steam/CS2, location history, private notes, and small utilities.

React 19 + Vite + TanStack Router, Clerk authentication, Hono API, and Neon/Postgres through Drizzle. The preview uses managed Neon Realtime for live query results; the earlier Electric transport remains selectable for rollback. A separate Node worker refreshes Spotify/Steam and discovers/enriches/archives CS2 demos. It supports continuous operation or bounded cron invocations. The active application has no Convex dependency; `convex/` and the development-only Convex CLI remain temporarily for controlled legacy retirement and recovery.

## Development

Install with `pnpm install --frozen-lockfile`, copy `.env.local.example` to `.env.local`, and inject your local/staging configuration. Use a fresh database and reviewed Clerk subject mapping; signup defaults to viewer. Apply reviewed migrations with `pnpm db:migrate` using a direct database URL, start Electric using `infra/electric/compose.yaml`, then run:

```sh
pnpm dev
pnpm worker
```

The client is at `http://127.0.0.1:5173`; Hono at `http://127.0.0.1:3000`. Set `FRONTEND_URL` to the actual client origin(s) and Clerk authorized parties. `DATABASE_URL` is the pooled API/worker query URL; `DATABASE_DIRECT_URL` is used for migrations and the worker's dedicated leadership connection. Electric requires a separately configured direct replication-capable URL. Secret values are server-only. `WORKER_ENABLED` defaults to false; enable it deliberately in the target environment.

`pnpm build` builds artifacts without deploying anything. `pnpm start` serves API and built static assets; `pnpm start:worker` runs the standalone worker. `pnpm typecheck`, `pnpm test`, and `pnpm test:e2e` validate the migration. Browser tests use a synthetic Clerk adapter and notification double; real hosting/replication/provider tests are separate release gates.

## Data and behavior

- Typed Hono reads/writes supply safe DTOs. Neon live queries stream full authorized results into TanStack Query, with shared serializers and optimistic notes. Database role joins revoke rows live; account/sign-out changes clear private state. The original Electric notification mode remains a configuration rollback option.
- Safe settings expose connection flags; credentials are encrypted in an unpublished table and are write-only in the browser. Blank inputs retain saved credentials.
- Spotify OAuth starts at an authenticated Hono endpoint with expiring, one-use, session/browser-bound state and a fixed callback URI. Now-playing requests share a visibility-aware ten-second cache/query.
- Apple Shortcuts POST `/api/location` retains its shared `LOCATION_API_KEY` payload and response contract. Body user IDs must match the configured owner or approved legacy owner ID. History reads require caller owner/relatives authorization.
- Manual CS2 and refresh buttons enqueue durable jobs; no Steam TCP/S3 work runs inside Vercel requests. Jobs expose state, retries and safe failures. Scheduled Spotify/Steam jobs target the designated owner; CS2 targets all configured accounts.
- `/youtube` (admins) syncs playlists between YouTube accounts once. Accounts connect through Google OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI` ending in `/api/youtube-callback`; scope `youtube`) or a read-only API key plus channel ID/@handle, which can only be a one-way source. **Full** copies each side's playlists to the other and merges same-named ones without removing anything. **One way** copies A to B; B's existing playlists are either kept (name collisions get a `(before sync <date>)` suffix) or deleted after typing B's channel name. The plan is stored once and executed by the worker step by step: it continues across batches, pauses at the daily quota (50 units per video added) and resumes after the Pacific-midnight reset, and can be cancelled.
- `/match` reads a configured `DEMO_JSON_PATH` artifact. The previous `app/demo.json` was not tracked; absent artifacts return an explicit 404 rather than inventing match data.

## Architecture

| Directory                                     | Responsibility                                                                      |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| `src/`, `components/`                         | React UI, typed query hooks, session-scoped cache and shared feeds                  |
| `shared/`                                     | Domain contracts and runtime input validation                                       |
| `server/app.ts`, `server/routes/`             | Shared Hono routing/auth/policies; same app locally and on Vercel                   |
| `server/db/`, `drizzle/`                      | Relational schema, bounded pg pools, serializers, reviewed SQL migrations           |
| `server/services/`, `server/jobs/`, `worker/` | Provider integrations, encrypted credentials, durable jobs and one scheduler        |
| `scripts/migration/`                          | Full snapshot manifest, deterministic import, protected archives and reconciliation |
| `infra/`                                      | Private persistent Electric and standalone worker configuration                     |
| `tests/`                                      | Synthetic behavioral/API/database/security/import/browser tests                     |

The Vercel frontend/API forwards Web Requests through its supported `fetch` export into the shared Hono app. The Railway preview serves the built frontend and Hono capability issuer; browsers connect directly to managed Neon Realtime. The worker exits between five-minute cron invocations. Serverless remains enabled. Hidden tabs pause subscriptions and capability renewals; active authenticated tabs still renew authorization through Hono/Postgres. The earlier Electric service is dormant and retained for rollback. See [Neon Realtime implementation and validation](docs/NEON_REALTIME_IMPLEMENTATION.md).

## Migration and operations

Read [implementation decisions](docs/NEON_ELECTRIC_IMPLEMENTATION.md), [operations](docs/NEON_ELECTRIC_OPERATIONS.md), [cutover/recovery](docs/NEON_ELECTRIC_CUTOVER.md), [validation results](docs/NEON_ELECTRIC_VALIDATION.md), and [Electric setup](infra/electric/README.md). Source design: `.hermes/plans/2026-09-27_221858-neon-electric-migration.md`. S3 setup is documented in `docs/AWS_S3_SETUP.md`.

Code implementation does not perform production export, import, provisioning, deployment, or traffic switching. Before production: measure/reconcile a complete source export, rehearse two fresh staging imports and restore/resnapshot, pin the validated Electric digest, verify realtime isolation and provider jobs on staging, freeze/drain every legacy writer, and disable old direct Convex endpoints. After new writes begin, recover by fixing forward or a verified Neon restore with explicit consent for acknowledged-write loss. Retain the encrypted migration mappings/archives through the data-retention period.
