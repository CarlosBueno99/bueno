import { readFile, writeFile, realpath } from 'node:fs/promises'
import { createDatabase } from '../../server/db/client'
import { readConfig } from '../../server/config'
import { readExport, exportManifest } from './export-manifest'
import { importSnapshot, reconcileSnapshot, retrieveArchives } from './import'
import { resolve, dirname, basename } from 'node:path'
async function main() {
  const [command, directory, mappingFile, dataset, outputFile] =
    process.argv.slice(2)
  if (
    !directory ||
    !mappingFile ||
    !dataset ||
    !['manifest', 'import', 'reconcile', 'archive'].includes(command)
  )
    throw new Error(
      'Usage: tsx scripts/migration/cli.ts manifest|import|reconcile|archive EXPORT_DIRECTORY IDENTITY_MAP_JSON DATASET',
    )
  const config = readConfig(),
    input = await readExport(directory),
    identities = JSON.parse(await readFile(mappingFile, 'utf8')),
    options = { quarantineOrphans: process.env.MIGRATION_QUARANTINE_ORPHANS === 'true' }
  if (command === 'manifest') {
    const manifest = exportManifest(input, {
      deployment: process.env.SOURCE_DEPLOYMENT ?? 'unspecified',
      sourceCommit: 'ed3b778096e91276d023b0e77efc99f5785a0262',
    })
    await writeFile(
      `${directory}/manifest.json`,
      JSON.stringify(manifest, null, 2),
      { mode: 0o600 },
    )
    console.log(
      JSON.stringify({
        tables: manifest.tables,
        snapshotHash: manifest.snapshotHash,
      }),
    )
  } else {
    if (!process.env.DATABASE_DIRECT_URL)
      throw new Error('DATABASE_DIRECT_URL required')
    const { db, pool } = createDatabase(process.env.DATABASE_DIRECT_URL)
    try {
      if (command === 'import') {
        if (
          process.env.MAINTENANCE_MODE !== 'true' ||
          process.env.WORKER_ENABLED === 'true'
        )
          throw new Error(
            'Import requires maintenance mode and worker disabled; verify all deployed writers separately',
          )
        console.log(
          JSON.stringify(
            await importSnapshot(
              db,
              config,
              dataset,
              input,
              identities,
              config.ownerClerkId,
              options,
            ),
          ),
        )
      } else if (command === 'reconcile') {
        const result = await reconcileSnapshot(
          db,
          config,
          dataset,
          input,
          identities,
          config.ownerClerkId,
          options,
        )
        console.log(JSON.stringify(result))
        if (!result.ok) process.exitCode = 1
      } else {
        const repository = await realpath(process.cwd())
        const destination = outputFile
          ? resolve(await realpath(dirname(outputFile)), basename(outputFile))
          : ''
        if (
          !destination ||
          destination === repository ||
          destination.startsWith(repository + '/')
        )
          throw new Error(
            'Archive requires a protected output file outside the repository',
          )
        const archive = await retrieveArchives(db, config, dataset)
        await writeFile(destination, JSON.stringify(archive, null, 2), {
          mode: 0o600,
          flag: 'wx',
        })
        console.log(JSON.stringify({ archivedRows: archive.length }))
      }
    } finally {
      await pool.end()
    }
  }
}
main().catch((error) => {
  console.error(
    JSON.stringify({
      event: 'migration_failed',
      name: error instanceof Error ? error.name : 'Error',
      message:
        'Migration command failed; inspect configuration and protected input files',
    }),
  )
  process.exitCode = 1
})
