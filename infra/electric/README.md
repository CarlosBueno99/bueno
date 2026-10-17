# Self-hosted Electric

Use the direct Neon hostname (without `-pooler`), `sslmode=require`, and a replication-capable role provisioned through Neon-supported role management. Enable logical replication before starting Electric. Keep its secret server-only and its administrative origin off the public network. Only Hono may reach it. The local Compose port binds loopback; in production use a private service network or an authenticated/TLS protected origin.

Apply `drizzle/0000_initial.sql` and the reviewed publication release migration before subscribing. Set `ELECTRIC_REPLICATION_STREAM_ID=bueno` and `ELECTRIC_MANUAL_TABLE_PUBLISHING=true`. The publication `electric_publication_bueno` explicitly lists eight approved application tables. `integration_credentials`, `oauth_states`, and `migration_rows` are excluded. Set replica identity FULL as specified by Electric's manual mode. Grant the Electric query identity SELECT only on published tables; do not give the runtime API role publication/DDL privileges. Neon may impose broader replication privileges, so isolate those credentials.

Run `docker compose -f infra/electric/compose.yaml up -d electric` with `ELECTRIC_DATABASE_URL`, `ELECTRIC_SECRET`, and optionally `ELECTRIC_IMAGE` supplied through a protected environment. Use the `local` profile for a disposable local Postgres (port 55432); set `LOCAL_POSTGRES_PASSWORD`. Inside Compose, its URL uses hostname `postgres`. Stop any other test container already using 55432 before starting that profile.

The tested service is Electric 1.7.10 at digest `sha256:5758f72b40d2ea9c3ba676b0f6070dd5cd5552975c19b2b8f82206743f47164c`, with client 1.5.28. Compose pins that digest. Local Postgres → Electric → Hono → SDK tests pass for snapshots, ACL removals, inserts, deletes, fresh snapshots, upstream-secret enforcement, stale-role handles, and continuation across an actual service restart with persistent storage. Neon-specific connection and deployed-hosting behavior still require staging validation.

Mount persistent storage at `/var/lib/electric`; preserve the disk and stream ID across restarts. Confirm `/v1/health` readiness on the pinned service. Avoid plaintext database URLs in logs. The proxy uses an eight-second request deadline and four-MiB response bound, signed handles, and no shared caching. Configure Electric's poll timeout below that bound if supported; otherwise the proxy returns a no-change continuation when its live deadline expires. The browser retries and reauthorizes on every poll.

Verify: direct shape requests without the upstream secret fail; mutation notifications reach two authorized clients; viewer/relative isolation holds; downgrade is enforced before buffered bytes are forwarded; update/delete/resnapshot and a service restart work; no excluded table belongs to the publication. Measure disk, retained WAL, replication lag, slot activity, Neon cost, and request/shape counts.

References: [configuration](https://electric.ax/docs/sync/api/config), [manual publication permissions](https://electric.ax/docs/sync/guides/postgres-permissions).

Run the real-service tests only with a disposable database and synthetic service credentials:

```sh
TEST_DATABASE_URL=... TEST_ELECTRIC_URL=http://127.0.0.1:5133 TEST_ELECTRIC_SECRET=... pnpm test:integration
```

Set `TEST_ELECTRIC_RESTART=true` only when the isolated container is named `bueno-migration-electric`; that optional test restarts precisely that test container. The ordinary test run skips real-service suites when their `TEST_*` environment is absent.
