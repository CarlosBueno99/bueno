# Neon Realtime implementation

## Scope and architecture

Replace the separate Electric notification service with branch-native Neon live
SQL. Keep the imported Postgres data, Clerk identity, Hono mutation endpoints,
durable worker, and React Query cache. No source-data import is required.

The first release covers `me`, `dashboard`, `notes`, `settings`, `locations-self`,
`locations-owner`, `matches`, `jobs`, and `admin-users`. Queries stream full typed
rows; shared serializers produce the same DTOs as REST. The browser sets query
cache data directly from each materialized result rather than refetching REST on
every change. Hono remains the write API. Existing optimistic note writes remain
in place; a live result that arrives while a note mutation is pending is deferred,
and the latest one is applied as soon as the last write settles. (The query is
disabled while live, so invalidating it would never refetch.)

The YouTube screens retain their existing independent polling implementation;
now-playing still polls Spotify because it is not a Postgres live query.

## Authorization and data boundaries

`GET /api/live/:resource` authenticates through the existing Clerk middleware,
checks the active Clerk session, verifies the resource's policy, and uses the
official SDK to seal a server-defined query. GET permits read-only capability
issuance during migration maintenance mode. Arbitrary SQL, columns, user IDs,
and other URL query parameters are rejected. Capabilities have `private,
no-store` response caching and stay in memory, never URLs or browser storage.

Anonymous visitors can only obtain the public `dashboard` and `me` queries, which
are identical for everyone. The server therefore shares one sealed capability per
public resource and mints a new one only when less than 30 seconds remain (the
SDK renews 10 seconds before expiry). Issuance is rate-limited per process: 120
requests per minute per signed-in subject and 30 per minute per anonymous client
address (`x-real-ip`, else the last `x-forwarded-for` hop). Excess requests get
429 and the browser falls back to REST polling until the window resets. These
bounds cap issuance cost; they are not a quota, and a holder of a valid
capability can still open subscriptions until it expires.

Every private query binds the verified Clerk subject and joins the current users
table. Note access uses the current role's rank; location and admin queries also
check current roles inside SQL. Public snapshots dynamically join the designated
owner and require its owner role. Existing queries therefore remove access when
the role changes, the account is deleted, or the public owner loses that role.
Passwords, integration credentials, OAuth states, migration archives, and YouTube
account credentials never enter live queries. Shared safe settings expose only
connection flags and public settings values.

Sealed queries are bearer credentials with a 60-second lifetime. An already
issued capability can remain usable until expiry after a Clerk session is
revoked. Renewals recheck the session with Clerk and fail closed; an active result
is reused for up to ten seconds so each tab's renewals do not all call Clerk, and
an inactive result is never cached. Database role changes
revoke rows live, independently of that lifetime. Sign-out closes the browser's
socket and clears session-scoped cache; it cannot recall bytes already received.

## Lifecycle and fallback

`NeonLiveRegistry` multiplexes resources on one SDK connection per session.
Multiple components share one subscription per resource. The official
`QueryRefreshController` renews capabilities before expiry. Final transport errors
close the failed client, enable ordinary authorized REST fallback, and retry a
fresh client after five seconds. An authorization denial closes all live resources
and clears private cache. Account changes replace the registry and query client.
Abort and generation checks discard late capability responses after cleanup.

Hidden tabs stop sockets and renewal timers. Visible tabs obtain new capabilities
and snapshots; no stale capability is reused. Active private tabs still make
authorization-renewal requests to Hono and Postgres, so Neon's transport supporting
scale-to-zero does not mean our entire stack sleeps with active authenticated
tabs. Background workers and Spotify polling are separate sources of activity.

## SDK and beta compatibility

Pin `@neon/realtime` to `0.1.1`; use the current CLI via `npx neon@8.8.0` because
the installed CLI predates the realtime commands. Enablement and mutation tests
ran on the isolated test branch first. After validation the imported-data branch
was enabled for read-only preview subscriptions; no reimport was needed.

The beta engine rejected JSON-building SQL expressions as mutable even though
ordinary Postgres executes them. Queries therefore select explicit typed columns
and build API DTOs using shared TypeScript serializers. This also avoids emitting
a whole JSON array when one row changes. Materialized maps are explicitly sorted
for stable UI ordering. Tests must exercise the real engine; a passing SQL query
against Postgres alone does not establish Neon live-query compatibility.

## Configuration and staged rollout

Backend configuration is `NEON_REALTIME_URL`, `NEON_REALTIME_SECRET`, and
`NEON_REALTIME_DATABASE` (defaults to `neondb`). Neon is the only sync provider;
there are no backend or Vite provider switches. The URL is supplied with each
sealed query. The signing secret remains server-only. Keep the branch URL,
secret, and database configuration together and allow only actual browser origins.
Missing Realtime configuration produces a 503 on capability issuance while the
UI falls back to authenticated REST polling. A failed socket also falls back to
REST and retries Neon; it never contacts a self-hosted sync service.

The retirement release removes the Electric SDK, shape proxy, signed handles,
shape authorization code, container definitions, and associated protocol tests.
Spotify now-playing retains a separate shared visibility-aware poll timer. The
local browser regressions explicitly exercise REST fallback; the separate real
Neon suite remains the transport, two-tab delivery, and live revocation gate.

Migration `0003_retire_electric` drops only `electric_publication_bueno` and keeps
replica identities unchanged. Operational cleanup deletes the preview's Electric
service/cache volume and its exact inactive `electric_slot_bueno` slot on the
imported and former synthetic branches. Other Neon slots are never removed.
Reverting to Electric requires deliberately provisioning and deploying an older
release; it is no longer a runtime configuration option.

The preview remains in maintenance mode with provider jobs paused. Serverless
stays enabled for web and the bounded cron worker. Active authenticated tabs can
still keep compute awake through authorization renewal requests.

## Verification

Local tests cover parity with REST DTOs, forbidden resources, parameter binding,
dynamic role changes, active-session checks, opaque short-lived capabilities,
shared sockets, denied renewal, retry cleanup, StrictMode lifecycle, and hidden
tab pause/resume.

The real synthetic-branch integration tests exercise all nine live queries,
two-client inserts/deletes, immediate role revocation, renewed expiry, and a fresh
snapshot. The browser test uses the actual Neon WebSocket with synthetic Clerk
authentication and a Hono API routed in process. It verifies two tabs see database
edits without REST refetches or Electric traffic, then verifies downgrade and
sign-out clearing. It never mutates the imported personal dataset.

```sh
TEST_NEON_DATABASE_URL=... TEST_NEON_REALTIME_URL=... TEST_NEON_REALTIME_SECRET=... \
  pnpm exec vitest run tests/integration/neon.test.ts
TEST_NEON_DATABASE_URL=... TEST_NEON_REALTIME_URL=... TEST_NEON_REALTIME_SECRET=... \
  pnpm test:e2e:neon
```

Use protected environment files rather than pasting credentials into shell
history. Mutation tests enforce the original synthetic branch hostname.

References: [query authorization](https://neon.com/docs/realtime/guides/queries),
[subscriptions and renewal](https://neon.com/docs/realtime/guides/subscribing),
[SDK](https://neon.com/docs/realtime/sdks/typescript),
[enablement](https://neon.com/docs/realtime/quickstart).

## Deployment evidence — 2026-10-16

The Railway web deployment `73465a30-c2bb-4718-a53a-56ab53b3bd22` reached SUCCESS
with serverless still enabled. Preview:
https://web-production-10186.up.railway.app

- Typecheck and production build pass; the existing bundle-size warning remains
  (main JS about 1.03 MB before gzip with the current SDK and rollback code).
- All 70 ordinary tests pass; seven externally configured integration tests skip
  when no service credentials are supplied.
- Two real Neon integration scenarios pass, exercising all nine query plans,
  insert/delete delivery, current-role authorization, capability renewal beyond
  the initial expiry, and resnapshotting.
- The real-Neon two-tab browser scenario passes with no Electric requests or REST
  refetches on live edits; downgrade and sign-out clear private content.
- All four browser regression tests passed in the earlier Electric-mode release.
  The retirement release migrates these cases to REST fallback.
- Both deployed read-only migration browser scenarios pass. They verify imported
  game/artist values, authenticated owner access to matches/locations/settings,
  successful Neon snapshot frames, and zero Electric HTTP requests.
- A final reconciliation still reports zero differences for all 1,285 migrated
  source records. Personal data was not mutated by the realtime rollout.

The implementation is tracked on `implement/neon-electric-migration`. The legacy
production hostname is not switched. Post-deployment Neon cold-sleep timing and a
long-running beta soak remain operational follow-ups; hidden-tab socket cleanup
is tested, but that is not a claim that active authenticated tabs cost zero.

## Electric retirement validation — 2026-10-17

Neon is now the only application sync provider. The Electric browser SDK, shape
proxy, provider flags, container files, and obsolete protocol tests are removed.
`@electric-sql/pglite` remains a development-only local Postgres test engine; it
is independent of the retired Electric service.

Railway deleted service `23597ecb-557d-4725-9c4c-c1c6a6b2a302` from the preview
project and accepted deletion of its detached cache volume
`244ba210-6bb3-422f-9158-545d18d6f165`. Read-back reports
`isPendingDeletion=true` with permanent deletion scheduled for
`2026-10-19T14:25:06.645Z`; the cache has not yet been physically purged.
The exact inactive `electric_slot_bueno` slot was removed from the imported and
synthetic branches. Both retain Neon's physical slots. Reviewed Drizzle
migrations through `0003_retire_electric` applied on both branches; replica
identities are unchanged. The former schema-only synthetic clone lacked its
Drizzle journal: its original columns, constraints, indexes, publication, and
replica identities were verified before recording the two existing baseline
migrations. No application rows were rewritten by this baseline repair.

Validation: typecheck and production build pass; 64 ordinary tests, four browser
REST-fallback regressions, two actual Neon integration scenarios, four actual
Postgres scenarios, and the real-Neon two-tab browser test pass. The full
Postgres import scenario now has a 120-second timeout for network database
round trips; its initial 20-second local-database budget was exceeded.
The main client bundle is about 808 kB before gzip (249 kB compressed), with the
existing bundle-size warning. The deployed read-only suite additionally requires
Neon snapshot frames, a 404 from the retired sync endpoint, and real-owner
capability issuance for private resources. It revokes its test session in a
finally block. The preview remains read-only with provider jobs disabled.

The committed retirement release is `42fe36c`. Both submitted Railway deployments
reached SUCCESS: web `c9cf5e93-9cee-43f1-902b-c551afe8c1fe` and worker
`5e701f6b-b9d7-46b0-a44a-38318583dc06`. Both retain serverless; the worker keeps
its five-minute cron. Service read-back lists only web and worker. The five old
Electric/provider-switch variables were removed from web configuration while
Neon's URL and signing secret remain configured. Both updated deployed browser
scenarios pass, including real-owner private capability issuance and the retired
endpoint's 404. A final source reconciliation reports zero differences for all
1,285 records. No production hostname or replacement-write fence was changed.

## Review follow-ups — 2026-10-17

A formal review of the branch led to these changes:

- Live notes results that arrive during an optimistic write are deferred and
  applied when the write settles, instead of being dropped until the next change.
- Anonymous visitors share one public capability per resource; capability issuance
  is rate-limited per subject and per anonymous address; Clerk session checks are
  reused for up to ten seconds (active results only).
- OAuth states carry their issuing provider (migration `0004_oauth_state_provider`
  clears existing ten-minute states) and expired states are pruned.
- A YouTube playlist created just before an interrupted run is adopted on resume
  rather than duplicated.
- The legacy GET CS2 job triggers return `Deprecation` and a successor link and log
  each use; profile image URLs are capped at 4096 characters.
- PostHog loads only after analytics consent and framework code is split into
  long-cached vendor chunks. With production-like keys, the entry chunk dropped
  from 973 kB (284 kB gzip) to 323 kB (84 kB gzip); the bundle-size warning is gone.
- `pnpm realtime:soak` is the read-only beta soak and cold-start gate in
  [the cutover runbook](CUTOVER.md#neon-realtime-gate). A short smoke run against
  the Railway preview reached live in 1.3 s, renewed its capability twice, and had
  no outages; the 48-hour staging run is still required before cutover.

Validation: typecheck and production build pass; 75 ordinary tests pass, with the
six externally configured integration tests skipped without credentials; all four
local browser REST-fallback regressions pass. Migration `0004` has not yet been
applied to the preview branches, and the real-Neon suites were not rerun because
these changes do not alter live SQL.

## Production cutover — 2026-12-05

https://carlosbueno.xyz now serves the migrated Hono application and Neon data
from the existing Railway production project, `4a522523-97fb-430f-ac23-f8edcb717bee`.
Its domain and port 8080 were retained. Production web and worker track
`implement/neon-electric-migration`; `main` has not been merged. The separate
preview remains in maintenance mode with its worker disabled.

Convex deployment `hip-malamute-511` was paused at 17:09:05 UTC. A direct query
that previously succeeded then returned a server error. Its jobs and old direct
functions remain paused; do not resume them as a second writer. The final source
export SHA-256 is
`a52f1d989df2f6d90241312246e8a55108295330be8d63c24d378ff41525e144`.
Migration `0004_oauth_state_provider` was applied during this window, followed by
the final import. At 17:10:48 UTC reconciliation reported zero differences for
all **1,285 records**: 1,276 live transformations, five merged permissions, and
four encrypted archive-only records. All five Clerk identities and original roles
were reverified. The retained archives were retrieved successfully. Steam and
Spotify snapshots changed legitimately after the production worker started.

The original importer performed individual WAN reads and writes for every row;
a staging transaction lost its connection before production was changed. Commit
`b9bbd65` batches collision evidence and upserts in groups of 100, preserves
supplied-column semantics, writes parents first, and retains the transaction,
ownership guards, encrypted originals, and full reconciliation. A regression
covers updates across multiple batches and rollback on an unowned target in the
last batch. Two fresh imports after resetting the isolated rehearsal branch
reconciled all 1,285 rows in 30.4 s and 27.5 s, recovered four retained records,
and a further repeated import also reconciled without differences.

### Recovery evidence

- Manual Neon snapshot: `snap-spring-hall-b76zqv5l`, taken before cutover.
- A PostgreSQL custom dump was restored into an isolated branch. Counts and
  hashes matched all 14 application tables, including the migration journal.
- A second full dump of the final imported database was saved before writes
  opened; SHA-256:
  `021cfc3fdc433b6ea05b0708f0e775f6e6b5aaf7d842c1e580f850adee87bf49`.
- Source exports, verified mappings, keyrings, database dumps, and detailed audit
  evidence are retained outside Git in a mode-0700 directory with mode-0600
  sensitive files. No secrets or precise locations are included here.
- Neon reported a six-hour PITR history. Project limits prevented another root
  branch for snapshot restoration and a second saved cloud snapshot. Recovery
  was therefore tested with the dump on the isolated branch; the existing cloud
  snapshot was retained. The rehearsal branch expires on December 12.

### Deployments and live validation

The cutover's web deployments reached SUCCESS:
`f4f7eba9-759c-4c10-a51d-40bbc7c53674` in maintenance mode, followed by
`ce0aa502-bcb1-4437-8453-9211dc8e0162` with writes open. Worker deployment
`c3596318-7841-4084-b641-92fd8b6cd03e` reached SUCCESS with processing enabled.
The five-minute cron's first Spotify and Steam jobs both succeeded on their first
attempt, completing at 17:20:44 and 17:20:45 UTC. No preview worker was enabled.

Validation passed: typecheck, build, 77 ordinary tests, four local browser
regressions, four real Postgres tests, two actual Neon integration scenarios, and
the real-Neon two-tab browser scenario. Both read-only migration browser scenarios
passed against the production hostname and final export. A real-owner production
check then created and deleted a temporary note across tabs, delivered a controlled
SQL title update without a REST refetch, verified the location owner guard and
Spotify OAuth state/callback configuration, and confirmed the disabled archive
endpoint. The note, OAuth state, and test session were cleaned up.

The owner explicitly authorized proceeding after backup/recovery, reconciliation,
and live checks without the original 48-hour wait. This release does not claim
that observation window passed. S3 archival is deferred with
`CS2_ARCHIVE_ENABLED=false`; match discovery/enrichment can run without uploads.
Existing S3 references remain intact. Enable the flag on both API and worker when
the worker's AWS credentials and `CS2_DEMOS_S3_PATH` are configured. YouTube has no
connected accounts or Google OAuth configuration in this release.
