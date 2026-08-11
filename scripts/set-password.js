import { loadConfig } from '../src/config.js'
import { assertMigrationsCurrent } from '../src/db/migration-state.js'
import { createPool } from '../src/db/pool.js'
import {
  findUserByEmail,
  replacePasswordAndRevokeSessions
} from '../src/modules/auth/auth.repository.js'
import { hashPassword, validateEmail } from '../src/modules/auth/password.js'
import { readConfirmedPassword, readEmailArgument } from './cli-helpers.js'

async function main() {
  const config = loadConfig(process.env, { mode: 'database' })
  const pool = createPool(config.database)

  try {
    await assertMigrationsCurrent(pool)
    const email = validateEmail(readEmailArgument())
    const user = await findUserByEmail(pool, email)
    if (!user) throw new Error(`No user exists with email ${email}`)

    const passwordHash = await hashPassword(await readConfirmedPassword())
    await replacePasswordAndRevokeSessions(pool, { userId: user.id, passwordHash })
    console.log(`Updated password and revoked sessions for ${user.email}.`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
