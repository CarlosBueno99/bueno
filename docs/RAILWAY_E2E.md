# Railway migration preview and end-to-end tests

Historical Electric-era evidence below. The current application uses managed Neon
Realtime only; the self-hosted sync resources are retired by the 2026-10-17
release. See [current architecture and operations](NEON_REALTIME_IMPLEMENTATION.md).

The evidence below describes the earlier synthetic rehearsal. On 2026-10-15 the
preview was reconfigured for the [real Convex data import](REAL_DATA_MIGRATION.md).
Use the separate read-only migration suite for that deployment. The synthetic
suite now checks its deployed owner before any fixture mutations or restarts and
refuses to operate on the real-data preview. Its original Neon branch and cache
remain separate recovery/test resources.

The migration preview is isolated from the legacy public site. Railway project
`bueno-hono-preview` (`1a7f0959-e76d-46a2-af3f-c1c13ad8f94e`) uses the schema-only
Neon branch `railway-migration-e2e` (`br-nameless-term-b7rm3hk9`). Its three Clerk
development accounts and all imported rows are synthetic. This is a deployment
rehearsal, not the production Convex export or cutover.

All three services have Railway serverless enabled. The web service runs
`node dist/server.js` with `/api/health` as its deployment health check. Electric
uses the pinned image in `infra/railway/Electric.Dockerfile` and a private domain,
with `/var/lib/electric` on a persistent volume. Its supported
`ELECTRIC_REPLICATION_IDLE_TIMEOUT=60s` closes database connections when shape
requests stop; new requests reconnect. Active browser subscriptions keep the
services awake. The volume remains allocated while the service sleeps.

The worker uses `infra/worker/Dockerfile`, `WORKER_ENABLED=true`,
`WORKER_MODE=once`, `WORKER_MAX_JOBS=25`, and `WORKER_MAX_SECONDS=240`. Its Railway
cron is `*/5 * * * *`, with restart policy `NEVER`. Each invocation obtains the
existing leadership lock, recovers interrupted jobs, schedules due work, processes
a bounded batch, and exits. Future retries remain in Postgres for the next run.
Manual work may wait up to five minutes for the next invocation. A deadline guard
terminates stuck batches so the next invocation can recover persisted work.

Do not upload environment files in deployment archives. Runtime credentials are
stored in Railway variables; local test credentials and fixture files must stay
outside the repository with mode 0600. The frontend receives only public Vite
configuration. Analytics are disabled for this preview. The test runner disables
traces, screenshots, and video because recordings can retain session credentials.

`scripts/e2e/prepare.ts` requires an empty isolated branch and Clerk development
keys. It creates synthetic owner/editor/viewer accounts, imports all ten source
tables twice, checks reconciliation, and verifies recovery of the two retained
archives. The generated protected environment is used for the deployed suite:

```sh
node --env-file=/protected/railway-e2e.env node_modules/@playwright/test/cli.js \
  test --config playwright.deployed.config.ts
```

The suite checks public snapshots, anonymous denial, actual Clerk sign-in, note
creation/deletion across two tabs, persistence in Neon, observed Electric insert
and delete notifications, encrypted credential writes, blank secret inputs,
location ingestion with zero coordinates, viewer isolation, stale feed handles
after downgrade, sign-out, and the actual cron worker's interrupted-job recovery
and bounded failure path. Its final scenario restarts only the preview Electric
service, verifies a new startup in Railway logs, checks that the persisted shape
handle survives, and verifies a subsequent database update through the old feed
continuation. It requires a locally authenticated Railway CLI and is restricted
to the project/environment IDs above. It does not contact live Spotify/Steam/S3 providers.
After a run it closes subscriptions, removes tracked runtime test rows, restores
the editor role, and restores the credential fixture. The synthetic imported
dataset and accounts remain available for another rehearsal.

On 2026-10-13, Neon logical replication was enabled with explicit user approval.
Both the original database and the isolated branch returned `wal_level=logical`.
This project-wide change restarts computes and cannot be reverted. A connected
replication subscriber prevents Neon from idling; monitor slot activity and WAL
retention along with Railway's sleep state before claiming scale-to-zero behavior.

## Deployment and cloud validation, 2026-10-14

All three submitted deployments reached `SUCCESS`:

| Service | Deployment ID | Configuration |
| --- | --- | --- |
| Web | `91857001-5bcc-4f88-8913-931ff3ee1f36` | Serverless, API/static frontend |
| Electric | `bf4931eb-8dda-4194-866f-0e1ffb27633d` | Serverless, private network, persistent volume, 60-second replication idle timeout |
| Worker | `9bb99ac7-fa5b-467c-ae83-d0a23a7b26af` | Serverless, five-minute cron, bounded batch, restart policy NEVER |

Preview: https://web-production-10186.up.railway.app

All six deployed scenarios passed against real Clerk development sessions, Neon,
Railway, and Electric. The first run passed the first three scenarios; sign-out's
test helper initially assumed Clerk existed during a page reload. After making
that access optional, the affected role/sign-out scenario and cron recovery
scenario passed. The cron scenario took about four minutes because it waited
for a real scheduled invocation. Electric's restart scenario passed after making
its test verify new startup logs rather than depend on the restart command's
watch stream exiting. No API/frontend changes were needed for those helper fixes.

Electric restored 12 shapes from its volume after restart. Its replication slot
was observed inactive with 976 bytes of retained WAL before the browser suite;
the subsequent suite successfully resumed replication. Worker logs show actual
scheduled executions, and Railway reports zero running worker replicas between
invocations. Serverless was read back as enabled on all three services.

Local validation also passes: typecheck, production build, 40 behavioral tests,
and four browser tests. The production build retains the previously documented
large client bundle warning. Cloud tests use only synthetic provider data; live
Spotify/Steam/S3 operations, a real Convex export, and production cutover remain
outside this rehearsal. The migration checkout is still uncommitted for review.

At 2026-10-15 00:09 UTC (2026-10-14 in America/Sao_Paulo), Railway reported both
web and Electric as `SLEEPING` with `deploymentStopped=true`; the cron worker had
zero running replicas. The public dashboard scenario was then rerun from that
confirmed sleeping state and passed in 9.1 seconds, verifying the web service,
private Electric connection, imported snapshot, feed headers, and rendered UI
after wake-up. Readiness assertions retry within a bounded window because the
first Railway cold request can return a transient gateway response. Browser and
database connections were closed again after the check so the services can idle.

Railway normally sleeps services 5–10 minutes after their last outbound traffic.
The persistent Electric volume remains allocated during sleep. See
[Railway serverless behavior](https://docs.railway.com/deployments/serverless) and
[Electric idle replication configuration](https://electric.ax/docs/sync/api/config#electric-replication-idle-timeout).
