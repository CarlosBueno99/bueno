# Migration validation

Historical Electric-era evidence below. The current application uses managed Neon
Realtime only; the self-hosted sync resources are retired by the 2026-10-17
release. See [current architecture and operations](NEON_REALTIME_IMPLEMENTATION.md).

The preview moved to managed Neon Realtime on 2026-10-16. The
[Neon Realtime specification and deployment evidence](NEON_REALTIME_IMPLEMENTATION.md)
records 70 passing local tests, real live-query and browser tests, the successful
preview deployment, and a final unchanged 1,285-row reconciliation. Electric's
historical evidence below remains the tested rollback baseline.

The real production Convex snapshot was imported on 2026-10-15. All 1,285 source
records reconcile with zero differences; five real Clerk identities and their
roles were verified, 1,211 valid locations and 57 matches are live, and four
invalid/deleted-user records remain encrypted in quarantine. The Railway preview
now reads the original Neon target in maintenance mode, with provider jobs paused.
Two additional read-only browser tests passed against actual exported game/artist
data and the real owner's private reads. See [the real-data migration report](REAL_DATA_MIGRATION.md)
for exact counts, retention decisions, deployment IDs, and remaining cutover scope.

Cloud rehearsal evidence was added on 2026-10-14 in
[Railway preview and E2E results](RAILWAY_E2E.md): all three preview deployments
reached SUCCESS, six deployed scenarios passed with real Clerk/Neon/Electric,
the scheduled worker recovered interrupted work, and Electric retained its
shape handle and continued replication after a real Railway restart. Railway
subsequently reported web and Electric SLEEPING; a cold-wake dashboard/feed test
passed from that state. The
expanded local suite has 40 passing behavioral tests plus four passing browser
tests. The dated local results below remain historical evidence. Live third-party
integrations and final production traffic cutover still require their separate release gates.

Verified locally on 2026-10-06 in branch `implement/neon-electric-migration`, based on planning commit `53e85e1`. The implementation checkout is `.worktrees/neon-electric-migration` under the main repository. Changes remain uncommitted for review; the main checkout's tracked files are unchanged.

## Passed checks

| Check                  | Evidence                                                                                                                                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frozen dependencies    | `pnpm install --frozen-lockfile` succeeds, including in the Linux worker image. Local and CI virtual-store settings are explicit.                                                                                                                                                   |
| Types                  | `pnpm typecheck` passes for client, API, worker, migration tooling and test fixtures.                                                                                                                                                                                               |
| Production build       | `pnpm build` produces static client, shared Hono server and standalone worker artifacts with synthetic public Clerk configuration. No deployment occurs during build.                                                                                                               |
| Behavioral tests       | 37 Vitest tests pass. Five real-service tests are intentionally skipped without their explicit `TEST_*` environment.                                                                                                                                                                |
| Real integration suite | Seven tests pass with isolated Postgres and Electric configured: four Postgres tests, actual Electric replication/restart, pinned SDK protocol, and Vercel fetch-export behavior. Two of these also run in the ordinary behavioral suite.                                           |
| Browser behavior       | Four Playwright/Chrome tests pass: public dashboard loading, two-tab note convergence, optimistic feedback/rollback, secret-input clearing, sign-out/account isolation and role-change clearing. Browser Clerk/provider notifications use synthetic adapters.                       |
| Migration consistency  | Drizzle generation reports no schema changes. Final SQL migrations run on a fresh disposable Postgres database. All ten source tables round-trip through two imports with zero differences; controlled deletion retains unrelated runtime rows; credentials and archives reconcile. |
| CLI rehearsal          | The documented schema-migration command succeeds. Manifest → import → repeated import → reconcile → archive commands succeed against temporary synthetic export files. Reconciliation reports no differences; retrieved archives use mode 0600 outside the repository.              |
| Worker packaging       | Digest-pinned Linux image builds with production dependencies and no Convex runtime package. It starts as user `node` with dispatch disabled; a second worker refuses leadership. Database tests verify lock transfer and interrupted-job retry bounds.                             |

The real service test uses Postgres 17.6 and Electric 1.7.10, client 1.5.28. Electric is pinned to `sha256:5758f72b40d2ea9c3ba676b0f6070dd5cd5552975c19b2b8f82206743f47164c`; the Node worker base is pinned to `sha256:4660b1ca8b28d6d1906fd644abe34b2ed81d15434d26d845ef0aced307cf4b6f`.

Real replication verifies approved metadata snapshots, private-row exclusion, ACL removal, insert/update/delete notifications, fresh snapshots, upstream-secret enforcement, stale-role handle rejection, continuation after the eight-second idle deadline, and continued delivery with the same upstream shape handle after an actual Electric restart using persistent storage. Separate security tests reject browser-controlled shapes, oversized bodies and cross-context handles, and drop buffered rows after a role change. Upstream credential failure becomes a service error rather than a caller-denial/cache-reset loop.

Provider doubles verify token rotation, last-good Spotify/Steam snapshots, empty/204 behavior, partial CS2 discovery, cursor edits during discovery, preservation of each match's Steam identity, specific-code manual jobs, and recovery using a saved demo URL when coordinator lookup is unavailable. Archive identity and Valve destination restrictions are checked; actual Steam/Spotify/S3 credentials have not been exercised.

## Release evidence still required

Local checks establish repository behavior. They do not establish Neon replication settings/privileges, production connection limits, Clerk tenant configuration, a Vercel preview's route/poll behavior, live provider/S3 operations, actual source row counts and reviewed subjects, complete staging imports from the real export, Neon restore/resnapshot, monitoring delivery, or the staging/production observation windows. Follow [operations](NEON_ELECTRIC_OPERATIONS.md) and [cutover/recovery](NEON_ELECTRIC_CUTOVER.md) before enabling replacement writes.

The missing historical `app/demo.json` is resolved as an optional configured artifact: `/api/cs` returns a tested 404 when `DEMO_JSON_PATH` is absent. It is not represented as migrated demo data. Convex source and its development-only CLI remain for controlled legacy shutdown/recovery; active application modules have no Convex imports.

The build emits a non-failing warning for the main client bundle exceeding 500 kB (about 895 kB before gzip). The migration does not claim a bundle-size optimization. No production export, import, deployment, traffic switch, credential read, or live Steam test was performed.

Test containers and synthetic export files are disposable local resources; they are stopped/removed after verification. The pinned images remain available locally for reproduction.
