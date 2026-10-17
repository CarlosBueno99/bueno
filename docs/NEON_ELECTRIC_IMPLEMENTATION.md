# Neon/Electric implementation specification

Historical Electric-era evidence below. The current application uses managed Neon
Realtime only; the self-hosted sync resources are retired by the 2026-10-17
release. See [current architecture and operations](NEON_REALTIME_IMPLEMENTATION.md).

Status: implemented on `implement/neon-electric-migration`, based on `53e85e1`. Local verification and remaining release gates are recorded in [the validation report](NEON_ELECTRIC_VALIDATION.md). Production cutover is a separate release step.

## Decisions and reasoning

Use a local pnpm virtual store consistently in development, CI, and containers so copied production dependencies have no links to an external global store.

Use Postgres through Drizzle's transaction-capable `pg` driver. Keep SQL migrations in Git and apply them explicitly, never on startup or build. Hono uses a small pool and the pooled Neon URL; migration and Electric connections use direct URLs. Postgres constraints enforce uniqueness, roles, coordinate ranges, and relationships. User foreign keys restrict deletion; imported child rows are deleted explicitly inside the controlled dataset transaction. IDs are UUID strings; Steam IDs remain strings. DTOs retain `_id`, millisecond timestamps, and existing nested provider fields to minimize UI churn, without depending on Convex types.

Keep Clerk sessions, verify tokens server-side with configured authorized parties and optional audience, and resolve the role from Postgres on every private request. New users are always viewers. The configured public owner is an explicitly reviewed Clerk subject, not the first signup or an email match. Serialize permission changes and protect the last owner. Notes retain their existing own-row OR minimum-ranked-access policy; relatives have only their location capability. Location reads authorize owner/relatives callers and limit targets to self/designated owner. Ingestion preserves the shared-secret Apple Shortcuts endpoint and binds legacy/current IDs to the configured owner.

Keep credentials in a separate unpublished table, encrypted with AES-256-GCM, versioned keys, random nonces, and user/field AAD. Safe settings carry connection booleans; blank secret inputs mean leave unchanged, and masked placeholders are rejected. OAuth uses expiring, single-use database state bound to Clerk subject/session and a fixed redirect URI. Callback state consumption is atomic; untrusted forwarded hosts never determine redirects.

Use named Electric feeds as change notifications for typed Hono query snapshots. This keeps one DTO/policy implementation, compatible snapshots, and simple optimistic writes while still updating open tabs from replication. Browser feeds include only explicitly approved identifiers/status fields; REST supplies authorized content. This avoids duplicating rich provider/notes serialization in a second local store. TanStack Query deduplicates requests and reconciles successful/uncertain writes. Account changes replace the entire query client and private component state; observed role changes rebuild private state. No persistent browser private cache. Now-playing has one shared, visibility-aware ten-second query per selected subject.

The proxy owns tables, columns, and parameterized ACL predicates. Accept offset, signed context-bound current/expired handles, cursor, boolean live state, full-log mode, and a bounded cache-buster. Offset validation includes Electric’s `0_inf` continuation form; idle responses preserve the required cursor header. Forward ACL values through Electric’s numbered `params[n]` fields. Reject unknown parameters and oversized/malformed protocol state. Reauthorize before and after each upstream request. Private requests have an eight-second upstream budget, a 4 MiB body limit, no role cache, and `private, no-store` caching. Handles are signed and scoped to caller, current role, target, and feed. Preserve Electric protocol headers, sanitize decompressed length/encoding, and propagate aborts. Already authorized bytes may finish within the request bound; downloaded bytes cannot be recalled.

Run exactly one elected worker at a time. A session advisory lock elects that worker; loss of the lock connection stops it. Railway uses bounded five-minute cron invocations (`WORKER_MODE=once`) so idle workers consume no running container; continuous mode remains available. A batch stops after its job/time limit and leaves future retries persisted. A minimal job table stores requests, bounded retries, safe outcomes, timestamps, and progress. Scheduled slots and active per-user/type uniqueness prevent duplication. Recover running jobs on restart while holding the worker lock. The worker serializes operations and persists CS2 discovery plus its cursor atomically. Archive keys derive from complete share code and Steam ID, and HEAD-before-upload recovers upload-before-commit crashes. Enrichment and archival use each persisted match’s Steam identity. Cursor advancement compares the starting cursor and Steam setting to preserve concurrent configuration edits. No general outbox, offline mutation protocol, or multi-worker lease system is needed.

## Schema and retained data

| Source              | Live disposition                                                          |
| ------------------- | ------------------------------------------------------------------------- |
| users + permissions | users, reviewed subject/role mapping; no identity guessed from token text |
| websiteSettings     | website_settings and encrypted integration_credentials                    |
| steamData           | steam_data; JSONB recent-game snapshots, relational nullable CS counters  |
| spotifyData         | spotify_data; typed ordered provider arrays                               |
| privateNotes        | private_notes, ranked access and user FK                                  |
| locations           | locations, relational coordinates/address fields and sorted index         |
| cs2Matches          | cs2_matches, statuses/attempts and relational flattened player stats      |
| tasks + cs2Demos    | protected checksummed retained archives; no tracked runtime consumer      |

Import all ten source tables from an offline complete export. Require an explicit identity mapping and exactly one configured public owner; fail on duplicate singleton rows/share codes, orphan relationships, invalid values, missing tables, or unresolved identities. Deterministic IDs and restricted source mappings permit retry and deletion reconciliation only within the imported dataset. Preserve canonical source hashes and archive payloads encrypted; reconcile live transformed fields as well as mappings/counts. Import and deletion reconciliation run transactionally. External S3 references remain references. Export manifests include per-table counts and canonical checksums. Never commit exports, encryption keys, or production values.

## HTTP contracts

| Route                                                       | Contract                                                             |
| ----------------------------------------------------------- | -------------------------------------------------------------------- |
| GET /api/me; POST /api/users/ensure; PATCH /api/users/me    | self profile, idempotent viewer creation, validated profile updates  |
| GET /api/admin/users; PATCH /api/admin/users/:id/permission | actual user selection; owner assignment requires owner               |
| GET/POST /api/notes; DELETE /api/notes/:id                  | shared read/write policy, committed canonical DTO                    |
| GET/PATCH /api/settings                                     | own safe settings and write-only secrets                             |
| GET /api/dashboard                                          | safe public-owner snapshots plus authenticated self snapshots        |
| GET /api/location/history                                   | caller-authorized self/owner history                                 |
| POST /api/location                                          | existing shared-secret payload and HTTP 200 success envelope         |
| POST /api/spotify/connect; GET /api/spotify-callback        | session-bound OAuth state; fixed origin redirects                    |
| GET /api/spotify/now-playing                                | public designated owner or authenticated self, shared upstream cache |
| POST /api/jobs; GET /api/jobs                               | admin/owner manual refresh/CS2 work, persisted status                |
| GET /api/cs                                                 | configured parsed JSON artifact; explicit 404 when absent            |
| GET /api/sync/:name                                         | server-defined feeds and bounded authorized Electric proxy           |

New writes validate strict schemas and return 401/403/404/409/422 as appropriate. API errors contain stable safe messages, never raw provider responses/URLs/credentials. Shortcuts retains its existing 400/401/500 envelopes. Steam TCP and S3 downloads never run inside Vercel requests. Legacy CS2 HTTP operations enqueue worker jobs rather than trusting browser-provided match results or download URLs.

## Jobs and provider behavior

Spotify owner refresh every ten minutes, Steam owner refresh hourly, and CS2 for all configured targets every thirty minutes. Last-good provider data survives upstream failure. Persist rotated Spotify tokens before subsequent reads; honor 204 and bounded 429 retry. CS2 batches have bounded GC timeouts, partial successes persist, and retries revisit unarchived matches oldest-attempt-first. Fetch destinations are fixed Steam/Spotify origins; demos permit only Valve replay hostnames with validated redirects, resource/time limits, and deterministic S3 names.

## Verification and release gates

Run behavioral Vitest tests for identity/ACL/credentials, Shortcuts, OAuth, provider failure handling, job recovery, import/reconciliation, and hostile sync parameters. Exercise migrations/transactions on Postgres, actual Electric replication on isolated services, and two-tab browser convergence/optimistic errors/account switching. Build and typecheck the whole migrated runtime. Use synthetic data and provider doubles; never run the legacy live Steam test.

Ship a shared Hono app for local Node and Vercel's supported adapter. Build must have no Convex deployment side effect. Provide separate worker/Electric containers and persistent Electric storage. Measure Vercel streaming/poll limits in staging; move the same proxy to the persistent Hono service if hosting limits fail. Enable Neon replication using supported controls and isolate publication/credentials per environment.

Before production: rehearse complete export/import twice, prove zero unexplained differences and archive retrieval, test backups/restore/Electric resnapshot, then freeze all legacy writers and drain work. Disable legacy direct Convex endpoints before opening replacement writes. Retain recovery artifacts; once Neon accepts writes, prefer fix-forward or verified Neon restore. Any restore that loses acknowledged writes needs explicit approval of the loss window. Actual cloud provisioning, credentials, row counts, live cutover, and observation windows cannot be established by local code tests.

## Primary references

- [Drizzle Postgres driver](https://orm.drizzle.team/docs/get-started-postgresql) and [SQL migration workflow](https://orm.drizzle.team/docs/migrations).
- [Electric HTTP API](https://electric-sql.com/docs/api/http), [authorization](https://electric-sql.com/docs/guides/auth), and [configuration](https://electric-sql.com/docs/api/config).
- [Clerk request verification](https://clerk.com/docs/reference/backend/authenticate-request).

Installed dependency versions are pinned in the lockfile. The Electric image is pinned by the immutable digest verified in local real-service replication/restart tests. Remaining environment gates are recorded in the operations/cutover runbooks rather than claimed as passed.
