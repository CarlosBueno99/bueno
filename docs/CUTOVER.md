# Cutover and retained-data runbook

Do not import into a database accepting replacement writes. Use an isolated staging target first, then a bounded production maintenance window after staging evidence is complete.

## Export and mapping

Take a supported complete Convex snapshot export in a protected directory, extract it outside the repository, and keep all ten `<table>/documents.jsonl` files, including measured empty tables. Do not infer missing files are empty. Record deployment identity, export time, baseline commit, row counts, checksums, and any actual Convex storage/S3 objects separately. The exporter builds a manifest from all ten files; unused tasks and parsed demos are retained encrypted rather than discarded.

Prepare a reviewed JSON mapping from each legacy user ID to `{ "clerkUserId": "user_verified_subject", "role": "owner" }` (or its actual role). Verify subjects against Clerk; do not infer subjects from email or tokenIdentifier text. All source permissions must agree with the mapping; absent permissions mean viewer. Set the explicitly approved `OWNER_CLERK_USER_ID`. Unresolved/duplicate identities, orphan relationships, duplicate singleton rows/share codes, unknown roles/fields, and invalid timestamps stop import.

Run from the implementation checkout, with keys and URLs injected through a protected shell/runtime:

```sh
pnpm migration manifest /protected/export /protected/identity-map.json rehearsal-v1
pnpm migration import /protected/export /protected/identity-map.json rehearsal-v1
pnpm migration reconcile /protected/export /protected/identity-map.json rehearsal-v1
pnpm migration archive /protected/export /protected/identity-map.json rehearsal-v1 /protected/retained-archives.json
```

Import additionally requires `MAINTENANCE_MODE=true`, `WORKER_ENABLED=false`, and a direct database URL. These local checks are reminders; separately verify all deployed writers are frozen. Archive retrieval creates a new mode-0600 file and refuses paths inside the repository. Restrict/encrypt export and mapping files at rest. Never print plaintext exports or keys to terminals/logs.

Real-export compatibility and the completed source-data reconciliation are recorded
in [the real-data import report](REAL_DATA_MIGRATION.md). Tagged Convex non-finite
altitudes retain their original encrypted JSON and normalize unavailable SQL
altitude to NULL. Non-finite coordinates remain archive-only. Explicitly enable
`MIGRATION_QUARANTINE_ORPHANS=true` only when retaining unmapped deleted-user
records in the encrypted archive is the reviewed policy; the default still stops
on orphan relationships. Reconciliation must use the same policy as import.

Import uses deterministic IDs, transactionally rewrites relationships, encrypts credentials/source archives with authenticated user/field binding, and records source/target hashes. Repeat the same named dataset safely. A newer full snapshot removes missing source IDs only from that dataset; conflicting existing target rows or unrelated content on a removed user block the transaction. Count/hash/ID-set and decrypted credential/archive reconciliation must yield no unexplained differences. After the final import, reconciliation is a cutover check; subsequent legitimate runtime writes naturally change hashes.

## Neon Realtime gate

Release decision, 2026-12-05: the owner explicitly authorized proceeding after
backup/recovery, reconciliation, and live browser checks without waiting for the
48-hour observation below. This exception applies to this cutover only. S3 demo
archiving is deferred (`CS2_ARCHIVE_ENABLED=false`); AWS credentials are not a
release dependency. Apply migration `0004` during the cutover window.

`@neon/realtime` is a pinned beta (`0.1.1`), so live delivery is a hard release gate, not a follow-up. Run the read-only soak against the staging deployment with production-equivalent configuration:

```sh
SOAK_API_URL=https://<staging-host> SOAK_OUTPUT=/protected/realtime-soak.jsonl pnpm realtime:soak
```

It subscribes to the public dashboard exactly as an anonymous browser does, renews capabilities through the SDK's refresh controller, and reconnects after errors as the browser does. Every six hours it disconnects for ten minutes so compute can suspend, then measures time to the first live snapshot. It never writes data and never records capabilities. The default run is 48 hours and fails when any time-to-first-live exceeds 15 seconds, any outage exceeds 60 seconds, or capability refresh is exhausted (`SOAK_HOURS`, `SOAK_SEGMENT_HOURS`, `SOAK_IDLE_MINUTES`, `SOAK_MAX_COLD_START_MS` and `SOAK_MAX_OUTAGE_MS` tune it).

The gate passes only when the process exits 0 and the report's final `soak_finished` line has `passed: true`; attach the report to the release evidence. The worker cron and other visitors can keep compute awake, so also record from the Neon console whether the branch actually suspended during the idle windows. A failure blocks cutover: REST fallback keeps pages usable but does not replace live delivery.

## Release window

1. Pass the Neon Realtime gate above. Complete two fresh staging imports (including interruption and final-snapshot deletion tests), actual realtime isolation/revocation/delete/restart tests, worker recovery, provider checks, route/subscription rehearsal, and backup restore/resnapshot. Agree measured downtime and RPO/RTO.
2. Freeze every legacy backend writer, OAuth callback, location ingress, admin operation and cron; drain in-flight GC/archive work. The branch retains Convex source as recovery material, not as a second live writer. Before new writes open, disable/retire its deployed functions or deployment so old public URLs reject both reads and writes. Verify with old direct clients, particularly location endpoints. UI import removal alone is not retirement.
3. Take the final consistent export, record the write fence, and run deterministic import/deletion reconciliation into the frozen target. Stop on any difference. Preserve source artifacts and mappings.
4. Enable managed Neon Realtime on the finalized branch with the deployed browser origin and matching server-only signing configuration. Verify authorized/public snapshots and private isolation. Deploy the prepared API/frontend in maintenance mode; smoke-test identity, notes, locations, settings, jobs and provider snapshots. Take and verify a Neon backup.
5. Confirm old endpoints remain unavailable, switch traffic as one release boundary, open Hono writes, and enable exactly one worker. Check freshness, convergence, Shortcuts responses, credential status, retry behavior and safe logs immediately.
6. Retain protected exports, keys, legacy artifacts and inaccessible source data for the agreed recovery window (proposed minimum seven days); retain data archives/mappings for their retention lifetime. Remove legacy source/CLI dependencies only after parity/retention sign-off.

Before replacement writes open, a controlled return to legacy is possible only after correcting its location authorization/ingestion defects and restoring deliberate endpoint configuration. After new writes begin, use fix-forward or a verified Neon restore. Preserve an incident snapshot and acknowledged writes, reconcile external effects, resnapshot Neon subscriptions, and restart one worker. Any acknowledged-write loss requires explicit approval of the recovery point and known loss window. No reverse migration of newly created users is implemented or promised.
