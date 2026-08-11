import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { assertMigrationsCurrent } from './db/migration-state.js'
import { createPool } from './db/pool.js'

async function main() {
  const config = loadConfig()
  const pool = createPool(config.database)
  let app

  try {
    await pool.query('SELECT 1')
    await assertMigrationsCurrent(pool)
    app = await buildApp({ config, pool })

    let stopping = false
    const stop = async (signal) => {
      if (stopping) return
      stopping = true
      app.log.info({ signal }, 'Shutting down')
      await app.close()
      await pool.end()
    }

    process.once('SIGINT', () => void stop('SIGINT'))
    process.once('SIGTERM', () => void stop('SIGTERM'))

    await app.listen({ host: config.app.host, port: config.app.port })
  } catch (error) {
    if (app) await app.close().catch(() => {})
    await pool.end().catch(() => {})
    throw error
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
