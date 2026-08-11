import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadConfig } from '../config.js'
import { createPool } from './pool.js'
import {
  compareMigrationState,
  ensureMigrationTable,
  readAppliedMigrations,
  readMigrations
} from './migration-state.js'

const MIGRATION_ADVISORY_LOCK = 74100318

export async function runMigrations(pool, options = {}) {
  const client = await pool.connect()
  const appliedNow = []

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK])
    await ensureMigrationTable(client)

    const available = await readMigrations(options.directory)
    const applied = await readAppliedMigrations(client)
    const pending = compareMigrationState(available, applied)

    for (const migration of pending) {
      await client.query('BEGIN')
      try {
        await client.query(migration.sql)
        await client.query(
          `INSERT INTO schema_migrations (version, name, checksum)
           VALUES ($1, $2, $3)`,
          [migration.version, migration.name, migration.checksum]
        )
        await client.query('COMMIT')
        appliedNow.push(migration.fileName)
      } catch (error) {
        await client.query('ROLLBACK')
        throw new Error(`Migration ${migration.fileName} failed: ${error.message}`, { cause: error })
      }
    }
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK])
    } finally {
      client.release()
    }
  }

  return appliedNow
}

async function main() {
  const config = loadConfig(process.env, { mode: 'database' })
  const pool = createPool(config.database)
  try {
    const applied = await runMigrations(pool)
    if (applied.length === 0) {
      console.log('Database is already current.')
    } else {
      for (const fileName of applied) console.log(`Applied ${fileName}`)
    }
  } finally {
    await pool.end()
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : undefined
if (invokedPath === import.meta.url) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
