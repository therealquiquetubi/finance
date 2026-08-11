import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MIGRATION_FILE_PATTERN = /^(\d{3})_([a-z0-9_]+)\.sql$/
const DEFAULT_MIGRATIONS_DIRECTORY = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'migrations'
)

export async function readMigrations(directory = DEFAULT_MIGRATIONS_DIRECTORY) {
  const fileNames = (await readdir(directory))
    .filter((name) => name.endsWith('.sql'))
    .sort((left, right) => left.localeCompare(right))

  const migrations = []
  const versions = new Set()

  for (const fileName of fileNames) {
    const match = MIGRATION_FILE_PATTERN.exec(fileName)
    if (!match) {
      throw new Error(`Invalid migration file name: ${fileName}`)
    }

    const [, version, name] = match
    if (versions.has(version)) {
      throw new Error(`Duplicate migration version: ${version}`)
    }
    versions.add(version)

    const sql = await readFile(path.join(directory, fileName), 'utf8')
    migrations.push({
      version,
      name,
      fileName,
      sql,
      checksum: createHash('sha256').update(sql).digest('hex')
    })
  }

  return migrations
}

export async function ensureMigrationTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      checksum char(64) NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `)
}

export async function readAppliedMigrations(client) {
  const result = await client.query(`
    SELECT version, name, checksum, applied_at
    FROM schema_migrations
    ORDER BY version
  `)
  return result.rows
}

export function compareMigrationState(available, applied) {
  const availableByVersion = new Map(available.map((migration) => [migration.version, migration]))

  for (const recorded of applied) {
    const migration = availableByVersion.get(recorded.version)
    if (!migration) {
      throw new Error(`Applied migration ${recorded.version} is missing from the repository`)
    }
    if (migration.name !== recorded.name) {
      throw new Error(`Applied migration ${recorded.version} was renamed`)
    }
    if (migration.checksum !== recorded.checksum.trim()) {
      throw new Error(`Applied migration ${recorded.version} has been modified`)
    }
  }

  const appliedVersions = new Set(applied.map((migration) => migration.version))
  const pending = available.filter((migration) => !appliedVersions.has(migration.version))
  const highestApplied = applied.at(-1)?.version
  if (highestApplied && pending.some((migration) => migration.version < highestApplied)) {
    throw new Error('A migration was inserted before an already applied migration')
  }

  return pending
}

export async function assertMigrationsCurrent(pool, options = {}) {
  const client = await pool.connect()
  try {
    const tableResult = await client.query(`SELECT to_regclass('schema_migrations') AS table_name`)
    if (!tableResult.rows[0].table_name) {
      throw new Error('Database migrations have not been initialized; run npm run db:migrate')
    }

    const available = await readMigrations(options.directory)
    const applied = await readAppliedMigrations(client)
    const pending = compareMigrationState(available, applied)
    if (pending.length > 0) {
      throw new Error(`Database has ${pending.length} pending migration(s); run npm run db:migrate`)
    }
  } finally {
    client.release()
  }
}
