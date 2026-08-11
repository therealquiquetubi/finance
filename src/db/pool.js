import pg from 'pg'

const { Pool } = pg

export function createPool(config) {
  const pool = new Pool({
    connectionString: config.url,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    query_timeout: config.connectionTimeoutMs,
    idleTimeoutMillis: 30000,
    allowExitOnIdle: false
  })

  pool.on('error', (error) => {
    // The server logger cannot safely be imported here because CLI commands also
    // use this module. This handler prevents an idle-client error from crashing
    // without context.
    console.error('Unexpected PostgreSQL pool error:', error.message)
  })

  return pool
}

export async function withTransaction(pool, callback) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await callback(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
