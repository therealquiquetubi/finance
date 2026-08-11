import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { runMigrations } from '../../src/db/migrate.js'

const { Pool } = pg
const TEST_SCHEMA_PATTERN = /^phase0_test_[a-f0-9]{16}$/

function quoteIdentifier(identifier) {
  if (!TEST_SCHEMA_PATTERN.test(identifier)) throw new Error('Refusing unsafe test schema name')
  return `"${identifier}"`
}

export async function createIsolatedTestDatabase(databaseUrl = process.env.TEST_DATABASE_URL) {
  if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for integration tests')

  const schema = `phase0_test_${randomBytes(8).toString('hex')}`
  const adminPool = new Pool({ connectionString: databaseUrl, max: 1 })
  await adminPool.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`)

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    options: `-c search_path=${schema}`
  })

  try {
    await runMigrations(pool)
  } catch (error) {
    await pool.end()
    await adminPool.query(`DROP SCHEMA ${quoteIdentifier(schema)} CASCADE`)
    await adminPool.end()
    throw error
  }

  return {
    pool,
    schema,
    async close() {
      await pool.end()
      await adminPool.query(`DROP SCHEMA ${quoteIdentifier(schema)} CASCADE`)
      await adminPool.end()
    }
  }
}
