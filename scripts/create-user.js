import { loadConfig } from '../src/config.js'
import { assertMigrationsCurrent } from '../src/db/migration-state.js'
import { createPool } from '../src/db/pool.js'
import { createUser, findUserByEmail } from '../src/modules/auth/auth.repository.js'
import { hashPassword, validateEmail } from '../src/modules/auth/password.js'
import { readConfirmedPassword, readEmailArgument } from './cli-helpers.js'

async function main() {
  const config = loadConfig(process.env, { mode: 'database' })
  const pool = createPool(config.database)

  try {
    await assertMigrationsCurrent(pool)
    const email = validateEmail(readEmailArgument())
    if (await findUserByEmail(pool, email)) {
      throw new Error(`A user with email ${email} already exists`)
    }

    const passwordHash = await hashPassword(await readConfirmedPassword())
    const user = await createUser(pool, { email, passwordHash })
    console.log(`Created user ${user.email}.`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
