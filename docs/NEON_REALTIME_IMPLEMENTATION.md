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
in place; live cache replacement waits while a note mutation is pending.

The YouTube screens retain their existing independent polling implementation;
now-playing still polls Spotify because it is not a Postgres live query.

## Authorization and data boundaries

`GET /api/live/:resource` authenticates through the existing Clerk middleware,
checks the active Clerk session, verifies the resource's policy, and uses the
official SDK to seal a server-defined query. GET permits read-only capability
issuance during migration maintenance mode. Arbitrary SQL, columns, user IDs,
and other URL query parameters are rejected. Capabilities have `private,
no-store` response caching and stay in memory, never URLs or browser storage.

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
revoked; renewals recheck the session and fail closed. Database role changes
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

Backend: `REALTIME_PROVIDER=neon`, `NEON_REALTIME_URL`, `NEON_REALTIME_SECRET`, and
`NEON_REALTIME_DATABASE=neondb`. Frontend build: `VITE_REALTIME_PROVIDER=neon`.
The URL is supplied with the sealed query, not compiled from a secret-bearing
environment value. `NEON_REALTIME_SECRET` must remain server-only. Keep branch URL,
secret, and database connection configuration together; allow only actual browser
origins in Neon's branch configuration.

Both provider switches default to Electric until explicitly changed. Roll back by
setting both to `electric` and deploying the matching frontend. Keep the existing
Electric service/storage during validation. Once the real preview passes the
read-only checks, stop its Electric deployment before removing the old slot and
volume. Slot/volume deletion is a separate irreversible cleanup operation.

The existing preview now explicitly sets both switches to `neon`. The Electric
service is unused and Railway reports it `SLEEPING`, with `deploymentStopped=true`.
`railway down` reported no running deployment to remove. Its service, persistent
volume, and old inactive replication slot have not been deleted; retire these
rollback resources deliberately before opening long-term replacement writes, so
an unused slot does not accumulate WAL. This deployment does not change the
existing maintenance mode or paused provider jobs.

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
- All four existing Electric-mode browser regression tests still pass.
- Both deployed read-only migration browser scenarios pass. They verify imported
  game/artist values, authenticated owner access to matches/locations/settings,
  successful Neon snapshot frames, and zero Electric HTTP requests.
- A final reconciliation still reports zero differences for all 1,285 migrated
  source records. Personal data was not mutated by the realtime rollout.

The implementation is tracked on `implement/neon-electric-migration`. The legacy
production hostname is not switched. Post-deployment Neon cold-sleep timing and a
long-running beta soak remain operational follow-ups; hidden-tab socket cleanup
is tested, but that is not a claim that active authenticated tabs cost zero.
