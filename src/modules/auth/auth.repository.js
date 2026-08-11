export async function findUserByEmail(database, email) {
  const result = await database.query(
    `SELECT id, email, password_hash, is_active
     FROM users
     WHERE email = $1`,
    [email]
  )
  return result.rows[0] ?? null
}

export async function createUser(database, { email, passwordHash }) {
  const result = await database.query(
    `INSERT INTO users (email, password_hash)
     VALUES ($1, $2)
     RETURNING id, email, is_active, created_at`,
    [email, passwordHash]
  )
  return result.rows[0]
}

export async function replacePasswordAndRevokeSessions(database, { userId, passwordHash }) {
  await withTransaction(database, async (client) => {
    await client.query(
      `UPDATE users
       SET password_hash = $2, updated_at = now()
       WHERE id = $1`,
      [userId, passwordHash]
    )
    await client.query('DELETE FROM sessions WHERE user_id = $1', [userId])
  })
}

export async function createSessionRecord(database, { tokenHash, userId, expiresAt }) {
  await withTransaction(database, async (client) => {
    await client.query('DELETE FROM sessions WHERE expires_at <= now()')
    await client.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, $3)`,
      [tokenHash, userId, expiresAt]
    )
    await client.query(
      `UPDATE users
       SET last_login_at = now(), updated_at = now()
       WHERE id = $1`,
      [userId]
    )
  })
}

export async function findActiveSession(database, tokenHash) {
  const result = await database.query(
    `SELECT
       s.user_id,
       s.expires_at,
       u.email
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1
       AND s.expires_at > now()
       AND u.is_active = true`,
    [tokenHash]
  )
  return result.rows[0] ?? null
}

export function deleteSession(database, tokenHash) {
  return database.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash])
}
import { withTransaction } from '../../db/pool.js'
