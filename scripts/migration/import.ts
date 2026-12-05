import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Database } from '../../server/db/client'
import type { Config } from '../../server/config'
import * as schema from '../../server/db/schema'
import {
  encryptCredential,
  decryptCredential,
} from '../../server/security/credentials'
import {
  canonicalHash,
  transformSnapshot,
  type IdentityMap,
  type Transformed,
  type TransformOptions,
} from './transform'
const tableFor = (name: string) =>
  ({
    users: schema.users,
    settings: schema.websiteSettings,
    steam: schema.steamData,
    spotify: schema.spotifyData,
    notes: schema.notes,
    locations: schema.locations,
    matches: schema.matches,
  })[name as 'users'] as any
const pkFor = (name: string) =>
  ['settings', 'steam', 'spotify'].includes(name) ? 'userId' : 'id'
export function expectedHash(row: Transformed) {
  return canonicalHash({
    value: row.value ?? null,
    secrets: row.secrets ?? null,
    disposition: row.disposition,
  })
}
// Group by supplied columns so a missing optional field keeps the same update
// semantics as a single-row upsert. Bound parameters and payloads per request.
async function upsertRows(
  tx: any,
  table: any,
  primaryKey: string,
  rows: Record<string, any>[],
) {
  const groups = new Map<string, Record<string, any>[]>()
  for (const row of rows) {
    const columns = Object.keys(row).filter(key => row[key] !== undefined).sort()
    const shape = JSON.stringify(columns)
    const group = groups.get(shape) ?? []
    group.push(row)
    groups.set(shape, group)
  }
  for (const [shape, values] of groups) {
    const columns = JSON.parse(shape) as string[]
    const set = Object.fromEntries(columns.map(key => [
      key, sql`excluded.${sql.identifier(table[key].name)}`,
    ]))
    for (let offset = 0; offset < values.length; offset += 100)
      await tx.insert(table).values(values.slice(offset, offset + 100))
        .onConflictDoUpdate({ target: table[primaryKey], set })
  }
}
export async function importSnapshot(
  db: Database,
  config: Config,
  dataset: string,
  input: unknown,
  identities: IdentityMap,
  ownerSubject: string,
  options: TransformOptions = {},
) {
  if (!/^[\w-]{1,100}$/.test(dataset))
    throw new Error('Stable dataset name required')
  const transformed = transformSnapshot(input, identities, ownerSubject, options),
    keys = new Set(
      transformed.map((row) => `${dataset}:${row.sourceTable}:${row.sourceId}`),
    )
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(984104)`)
    const existing = await tx
      .select()
      .from(schema.migrationRows)
      .where(eq(schema.migrationRows.dataset, dataset))
    const allMappings = await tx.select().from(schema.migrationRows)
    const deleting = existing.filter((row) => !keys.has(row.sourceKey))
    // No unrelated target content may be deleted by an imported-user cascade.
    for (const old of deleting.filter((row) => row.sourceTable === 'users')) {
      for (const [sourceTable, targetTable] of Object.entries({
        privateNotes: 'notes',
        locations: 'locations',
        cs2Matches: 'matches',
        websiteSettings: 'settings',
        steamData: 'steam',
        spotifyData: 'spotify',
      })) {
        const table = tableFor(targetTable),
          owned = await tx
            .select()
            .from(table)
            .where(eq(table.userId, old.targetId!)),
          known = new Set(
            existing
              .filter((row) => row.sourceTable === sourceTable)
              .map((row) => row.targetId),
          )
        if (owned.some((row) => !known.has(row[pkFor(targetTable)])))
          throw new Error('User deletion would remove unrelated target rows')
      }
      const [job] = await tx
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.userId, old.targetId!))
        .limit(1)
      if (job)
        throw new Error('User deletion has non-imported job relationships')
    }
    // Remove only a dataset's previously live rows that are now quarantined.
    // Do this before parent deletion so invalid/deleted-user children remain
    // recoverable in the archive without retaining stale live relationships.
    for (const row of transformed.filter(row => row.disposition === 'archive')) {
      const previous = existing.find(record => record.sourceKey === `${dataset}:${row.sourceTable}:${row.sourceId}`)
      const tableName = ({ privateNotes: 'notes', locations: 'locations', cs2Matches: 'matches', websiteSettings: 'settings', steamData: 'steam', spotifyData: 'spotify' } as Record<string, string>)[row.sourceTable]
      if (previous?.targetId && tableName) {
        if (allMappings.some(record => record.sourceTable === row.sourceTable && record.targetId === previous.targetId && record.dataset !== dataset))
          throw new Error('Archival conflicts with another dataset')
        const table = tableFor(tableName)
        await tx.delete(table).where(eq(table[pkFor(tableName)], previous.targetId))
        if (tableName === 'settings')
          await tx.delete(schema.credentials).where(eq(schema.credentials.userId, previous.targetId))
      }
    }
    // Children first; merged permissions do not delete their parent user.
    const deletionOrder = [
      'privateNotes',
      'locations',
      'cs2Matches',
      'websiteSettings',
      'steamData',
      'spotifyData',
      'permissions',
      'tasks',
      'cs2Demos',
      'users',
    ]
    for (const sourceTable of deletionOrder)
      for (const old of deleting.filter(
        (row) => row.sourceTable === sourceTable,
      )) {
        const tableName = (
          {
            users: 'users',
            privateNotes: 'notes',
            locations: 'locations',
            cs2Matches: 'matches',
            websiteSettings: 'settings',
            steamData: 'steam',
            spotifyData: 'spotify',
          } as Record<string, string>
        )[sourceTable]
        if (tableName && old.targetId) {
          const table = tableFor(tableName)
          await tx
            .delete(table)
            .where(eq(table[pkFor(tableName)], old.targetId))
          if (tableName === 'settings')
            await tx
              .delete(schema.credentials)
              .where(eq(schema.credentials.userId, old.targetId))
        }
        await tx
          .delete(schema.migrationRows)
          .where(eq(schema.migrationRows.sourceKey, old.sourceKey))
      }
    // Read ownership/collision evidence in bounded batches before writing.
    // A long series of individual WAN queries can lose the transaction.
    const targets = new Map<string, Map<string, any>>()
    const liveRows = transformed.filter(row => row.targetTable && row.value)
    for (const name of new Set(liveRows.map(row => row.targetTable!))) {
      const table = tableFor(name), pk = pkFor(name)
      const ids = liveRows.filter(row => row.targetTable === name).map(row => row.targetId!)
      const found = new Map<string, any>()
      for (let offset = 0; offset < ids.length; offset += 100) {
        const rows = await tx.select().from(table).where(inArray(table[pk], ids.slice(offset, offset + 100)))
        for (const row of rows) found.set(row[pk], row)
      }
      targets.set(name, found)
    }
    const subjects = new Map<string, typeof schema.users.$inferSelect>()
    const clerkIds = liveRows.filter(row => row.targetTable === 'users').map(row => row.value!.clerkUserId)
    for (let offset = 0; offset < clerkIds.length; offset += 100) {
      const rows = await tx.select().from(schema.users)
        .where(inArray(schema.users.clerkUserId, clerkIds.slice(offset, offset + 100)))
      for (const row of rows) subjects.set(row.clerkUserId, row)
    }
    const valuesByTable = new Map<string, Record<string, any>[]>()
    const credentialRows: Record<string, any>[] = []
    const records: Record<string, any>[] = []
    for (const row of transformed) {
      const sourceKey = `${dataset}:${row.sourceTable}:${row.sourceId}`
      if (row.targetTable && row.value) {
        const target = targets.get(row.targetTable)?.get(row.targetId!)
        const ownership = allMappings.find(
          (m) =>
            m.sourceTable === row.sourceTable && m.targetId === row.targetId,
        )
        if (target && (!ownership || ownership.dataset !== dataset))
          throw new Error(
            'Target row collision or unreviewed existing target data',
          )
        if (row.targetTable === 'users') {
          const subject = subjects.get(row.value.clerkUserId)
          if (subject && subject.id !== row.targetId)
            throw new Error(
              'Existing Clerk identity conflicts with deterministic mapping',
            )
        }
        const values = valuesByTable.get(row.targetTable) ?? []
        values.push(row.value)
        valuesByTable.set(row.targetTable, values)
        if (row.targetTable === 'settings') {
          const secrets = Object.fromEntries(
            Object.entries(row.secrets!).map(([field, value]) => [
              field,
              value === undefined
                ? null
                : encryptCredential(
                    value,
                    row.targetId!,
                    field,
                    config.credentialKeys,
                    config.credentialKeyVersion,
                  ),
            ]),
          )
          credentialRows.push({ userId: row.targetId!, ...secrets })
        }
      }
      const record = {
        sourceKey,
        dataset,
        sourceTable: row.sourceTable,
        sourceId: row.sourceId,
        targetId: row.targetId,
        sourceHash: canonicalHash(row.source),
        sourceEncrypted: encryptCredential(
          JSON.stringify(row.source),
          dataset,
          sourceKey,
          config.credentialKeys,
          config.credentialKeyVersion,
        ),
        transformedHash: expectedHash(row),
        disposition: row.disposition,
      }
      records.push(record)
    }
    // Parents must exist before their children, even across shape groups.
    for (const name of ['users', 'settings', 'steam', 'spotify', 'notes', 'locations', 'matches'])
      await upsertRows(tx, tableFor(name), pkFor(name), valuesByTable.get(name) ?? [])
    await upsertRows(tx, schema.credentials, 'userId', credentialRows)
    await upsertRows(tx, schema.migrationRows, 'sourceKey', records)
  })
  return {
    rows: transformed.length,
    live: transformed.filter((r) => r.disposition === 'live').length,
    archived: transformed.filter((r) => r.disposition === 'archive').length,
  }
}
export async function reconcileSnapshot(
  db: Database,
  config: Config,
  dataset: string,
  input: unknown,
  identities: IdentityMap,
  ownerSubject: string,
  options: TransformOptions = {},
) {
  const rows = transformSnapshot(input, identities, ownerSubject, options),
    mappings = await db
      .select()
      .from(schema.migrationRows)
      .where(eq(schema.migrationRows.dataset, dataset)),
    differences: string[] = []
  if (rows.length !== mappings.length)
    differences.push('Source/mapping row count differs')
  // Read target rows in bounded batches. One WAN round trip per source record
  // makes a modest export take minutes to reconcile; every row/hash is still
  // checked below, including decrypted source archives and credential values.
  const targets = new Map<string, Set<string>>()
  for (const row of rows) {
    const name = row.targetTable ?? (row.disposition === 'merged' ? 'users' : undefined)
    if (!name || !row.targetId) continue
    if (!targets.has(name)) targets.set(name, new Set())
    targets.get(name)!.add(row.targetId)
  }
  const actualRows = new Map<string, Map<string, any>>()
  for (const [name, ids] of targets) {
    const table = tableFor(name), pk = pkFor(name), allIds = [...ids]
    const records = new Map<string, any>()
    for (let offset = 0; offset < allIds.length; offset += 500)
      for (const value of await db.select().from(table).where(inArray(table[pk], allIds.slice(offset, offset + 500))))
        records.set(value[pk], value)
    actualRows.set(name, records)
  }
  const secretIds = rows.filter(row => row.secrets && row.targetId).map(row => row.targetId!)
  const actualSecrets = new Map<string, any>()
  for (let offset = 0; offset < secretIds.length; offset += 500)
    for (const value of await db.select().from(schema.credentials).where(inArray(schema.credentials.userId, secretIds.slice(offset, offset + 500))))
      actualSecrets.set(value.userId, value)
  for (const row of rows) {
    const sourceKey = `${dataset}:${row.sourceTable}:${row.sourceId}`,
      mapping = mappings.find((m) => m.sourceKey === sourceKey)
    if (
      !mapping ||
      mapping.sourceHash !== canonicalHash(row.source) ||
      mapping.targetId !== row.targetId ||
      mapping.transformedHash !== expectedHash(row) ||
      mapping.disposition !== row.disposition
    ) {
      differences.push(`Mapping mismatch: ${row.sourceTable}/${row.sourceId}`)
      continue
    }
    const archived = JSON.parse(
      decryptCredential(
        mapping.sourceEncrypted,
        dataset,
        sourceKey,
        config.credentialKeys,
      ),
    )
    if (canonicalHash(archived) !== canonicalHash(row.source))
      differences.push(`Archive mismatch: ${row.sourceTable}/${row.sourceId}`)
    if (row.targetTable && row.value) {
      const actual = actualRows.get(row.targetTable)?.get(row.targetId!)
      if (!actual || canonicalHash(actual) !== canonicalHash(row.value))
        differences.push(
          `Live data mismatch: ${row.sourceTable}/${row.sourceId}`,
        )
      if (row.secrets) {
        const stored = actualSecrets.get(row.targetId!)
        for (const [field, value] of Object.entries(row.secrets)) {
          const encrypted = (stored as any)?.[field],
            plain = encrypted
              ? decryptCredential(
                  encrypted,
                  row.targetId!,
                  field,
                  config.credentialKeys,
                )
              : undefined
          if (plain !== value)
            differences.push(
              `Credential mismatch: ${row.sourceTable}/${row.sourceId}/${field}`,
            )
        }
      }
    }
    if (row.disposition === 'merged') {
      const user = actualRows.get('users')?.get(row.targetId!)
      if (user?.role !== row.value?.role)
        differences.push(`Role mismatch: ${row.sourceId}`)
    }
  }
  return { ok: differences.length === 0, differences, rows: rows.length }
}
export async function retrieveArchives(
  db: Database,
  config: Config,
  dataset: string,
) {
  const records = await db
    .select()
    .from(schema.migrationRows)
    .where(
      and(
        eq(schema.migrationRows.dataset, dataset),
        eq(schema.migrationRows.disposition, 'archive'),
      ),
    )
  return records.map((record) => {
    const source = JSON.parse(
      decryptCredential(
        record.sourceEncrypted,
        dataset,
        record.sourceKey,
        config.credentialKeys,
      ),
    )
    if (canonicalHash(source) !== record.sourceHash)
      throw new Error('Archive checksum mismatch')
    return { table: record.sourceTable, sourceId: record.sourceId, source }
  })
}
