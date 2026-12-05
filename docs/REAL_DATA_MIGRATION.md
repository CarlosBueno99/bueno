# Real Convex data import — 2026-10-15

Production update, 2026-12-05: a final export was taken after pausing Convex,
imported, and reconciled with zero differences across all 1,285 source records.
Production traffic now uses Hono and Neon. The October preview-only status below
is historical; see the [production cutover evidence](NEON_REALTIME_IMPLEMENTATION.md#production-cutover--2026-12-05).

Realtime transport update, 2026-10-16: the same imported database now serves
managed Neon live queries. Read-only browser tests still pass and all 1,285 source
records reconcile unchanged. See [the Neon Realtime implementation](NEON_REALTIME_IMPLEMENTATION.md).
The Electric deployment details below describe the original import's transport.

The real source data has been imported into the originally supplied Neon target,
`ep-green-voice-b7vbkno1.c-13.us-east-1.aws.neon.tech`. This is separate from the
synthetic `railway-migration-e2e` branch used for the earlier deployment rehearsal.
The Railway preview now reads this real dataset.

## Source and identity verification

The live `carlosbueno.xyz` frontend and Railway configuration both identify
`hip-malamute-511` as the production Convex deployment. The local development
configuration points elsewhere and was not used as the source. A complete Convex
snapshot was exported with file storage included. All ten application tables
were present; `_storage` contained zero files. Existing S3 object references in
match records were retained.

Archive SHA-256: `fd1499ad1fa10f8920c677a5448555f710ab7142246cf265b904095eda605756`.
Snapshot hash: `c22399231c9493a01e4c21b605593f8a750b18eeef7b14e3c61e7ceebe6fabab`.
Dataset: `convex-production-hip-malamute-511-v1`.

All five source identities were matched to existing Clerk users by constructing
canonical issuer/subject identifiers from verified Clerk records and comparing
them exactly with the source identities. All five email addresses also matched.
The original roles were retained: one owner and four relatives. No accounts or
privileges were inferred from signup order or granted to synthetic test users.

## Reconciled records

| Source table | Source rows | Result |
| --- | ---: | --- |
| users | 5 | 5 live users |
| permissions | 5 | Merged into the verified users' roles |
| tasks | 0 | Measured empty |
| steamData | 2 | 1 live owner snapshot, 1 orphan retained encrypted |
| spotifyData | 1 | 1 live owner snapshot |
| privateNotes | 0 | Measured empty |
| locations | 1,214 | 1,211 live points, 3 retained encrypted |
| websiteSettings | 1 | Live settings and encrypted integration credentials |
| cs2Demos | 0 | Measured empty |
| cs2Matches | 57 | 57 live matches |

All **1,285 source records** have encrypted source archives and mappings: 1,276
live transformations, five merged permissions, and four archive-only records.
The owner dashboard snapshot includes two Steam games and ten Spotify artists.
Reconciliation returned `{ "ok": true, "differences": [], "rows": 1285 }`, checking
target values, identities, roles, source hashes, decrypted source archives, and
decrypted credential values. Raw secrets and personal location values are not
included in this document or committed test fixtures.

## Source data compatibility and retention

Convex's JSON snapshot represents NaN/infinities/negative zero as a tagged
little-endian `$float` value. The source contains 1,027 unavailable altitude
readings encoded as NaN. Their original tagged JSON is preserved in the encrypted
source archive; live altitude is SQL NULL for unavailable measurements. Finite
and zero measurements remain numeric.

Two source locations have NaN longitude and cannot be plotted safely. One other
location and one Steam snapshot refer to a user absent from the source users
table. These four records are kept encrypted with their original IDs/content;
they are not silently discarded or assigned to a different account. Orphan
quarantine requires the explicit `MIGRATION_QUARANTINE_ORPHANS=true` policy;
imports remain strict by default. Invalid-coordinate records are archive-only.
Repeated imports remove a previously live, dataset-owned row if it transitions
to quarantine, while unrelated runtime rows remain protected.

The import ran in one transaction into an empty target with no app writers.
Serial WAN round trips made the import slow; reconciliation now fetches target
rows in bounded batches while retaining all per-record integrity checks.
Eleven migration tests and typecheck pass, including unavailable heights, invalid
coordinates, deleted-user archives, source recovery, and quarantine transitions.

Protected source ZIP, extracted files, identity evidence, target configuration,
quarantined originals, and the audit report are stored outside Git under
`/private/tmp/bueno-real-migration-20261015/`, with directory mode 0700 and file
mode 0600. The database retains the encrypted originals; the required keyring is
configured on the Railway services. Retain protected recovery material according
to the migration retention policy; do not publish these files or copy them into
deployment archives.

## Preview deployment and verification

The preview is `https://web-production-10186.up.railway.app`. It uses the verified
real owner and original Neon database. Electric uses a separate directory,
`/var/lib/electric/real-data-20261015`, under its existing persistent volume, so
the previous synthetic shape cache is preserved separately. Serverless and the
60-second replication idle timeout remain enabled.

The real-data preview is deliberately read-only (`MAINTENANCE_MODE=true`) and
provider jobs are paused (`WORKER_ENABLED=false`) while the original live site
still accepts writes. This is a reconciled point-in-time copy, not an ongoing
Convex-to-Neon replication stream or a production hostname cutover. Before opening
replacement writes, follow the writer fence, final export/reconciliation, legacy
retirement, and traffic switch in [the cutover runbook](CUTOVER.md).

The original synthetic E2E suite now refuses to mutate fixtures or restart a
service unless the deployed owner matches its synthetic fixture. Actual imported
data is verified using a separate read-only browser suite, whose expectations are
loaded from the protected source export rather than fake in-repository data:

```sh
node --env-file=/private/tmp/bueno-real-migration-20261015/target.env \
  node_modules/@playwright/test/cli.js test --config playwright.migration.config.ts
```

All three real-data deployments reached SUCCESS, with serverless still enabled:

| Service | Deployment |
| --- | --- |
| Web | `1c07249a-5c0a-4ced-82fb-220108c9e88b` |
| Electric | `cf60f4d4-bcb4-4aa9-843b-9e15655f1458` |
| Paused worker | `ad7921fd-e38c-4942-b815-af0341139ce4` |

Both real-data browser scenarios passed in 10.8 seconds. The public page rendered
the actual exported game and artist names; API snapshots matched the exported
arrays exactly. Anonymous callers were denied settings/location access. A newly
created session for the verified real owner could read all 57 matches and 1,211
valid locations, and connection settings exposed flags without returning secrets.
That test session was revoked after verification. A second full reconciliation
after browser verification again reported zero differences across all 1,285 rows.
Typecheck and migration tests pass. The source changes remain uncommitted for review.
