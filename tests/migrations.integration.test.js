import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runMigrations } from '../src/db/migrate.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

if (!process.env.TEST_DATABASE_URL) {
  test('migration integration behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('migrations are repeatable and reject changed applied SQL', async (context) => {
    const database = await createIsolatedTestDatabase()
    context.after(() => database.close())

    assert.deepEqual(await runMigrations(database.pool), [])

    const directory = await mkdtemp(path.join(os.tmpdir(), 'finance-migrations-'))
    await database.pool.query('DROP TABLE sessions, users, schema_migrations CASCADE')
    const migrationPath = path.join(directory, '001_example.sql')
    await writeFile(migrationPath, 'CREATE TABLE example (id bigint PRIMARY KEY);\n')

    assert.deepEqual(await runMigrations(database.pool, { directory }), ['001_example.sql'])
    assert.deepEqual(await runMigrations(database.pool, { directory }), [])

    await writeFile(migrationPath, 'CREATE TABLE example (id text PRIMARY KEY);\n')
    await assert.rejects(
      runMigrations(database.pool, { directory }),
      /has been modified/
    )
  })
}
