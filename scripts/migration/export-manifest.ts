import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  sourceTables,
  validateSnapshot,
  canonicalHash,
  type Snapshot,
} from './transform'
export async function readExport(directory: string): Promise<Snapshot> {
  const snapshot: any = {}
  for (const table of sourceTables) {
    const contents = await readFile(
      join(directory, table, 'documents.jsonl'),
      'utf8',
    )
    snapshot[table] = contents
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
  }
  return validateSnapshot(snapshot)
}
export function exportManifest(
  snapshot: Snapshot,
  metadata: { deployment: string; sourceCommit: string },
) {
  return {
    version: 1,
    ...metadata,
    createdAt: new Date().toISOString(),
    tables: Object.fromEntries(
      sourceTables.map((table) => [
        table,
        {
          count: snapshot[table].length,
          hash: canonicalHash(
            [...snapshot[table]].sort((a, b) => a._id.localeCompare(b._id)),
          ),
        },
      ]),
    ),
    snapshotHash: canonicalHash(snapshot),
  }
}
