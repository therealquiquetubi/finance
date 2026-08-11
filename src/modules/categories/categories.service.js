import { withTransaction } from '../../db/pool.js'
import { readText } from '../../lib/validation.js'
import { insertLedgerAccount } from '../accounts/accounts.repository.js'
import {
  archiveCategory as archiveCategoryRecord,
  findCategory,
  insertCategory,
  updateCategory
} from './categories.repository.js'

function validateCategoryInput(input) {
  const name = readText(input.name, { label: 'Category name', maxLength: 100 })
  if (!['income', 'expense'].includes(input.kind)) throw new Error('Choose income or expense')
  return { name, kind: input.kind }
}

export function createCategory(pool, { userId, input }) {
  const values = validateCategoryInput(input)
  return withTransaction(pool, async (client) => {
    const ledgerAccountId = await insertLedgerAccount(client, {
      userId,
      accountClass: values.kind
    })
    return insertCategory(client, { userId, ledgerAccountId, ...values })
  })
}

export function editCategory(pool, { userId, categoryId, input }) {
  const values = validateCategoryInput(input)
  return withTransaction(pool, async (client) => {
    const category = await findCategory(client, userId, categoryId, { forUpdate: true })
    if (!category) return null
    if (category.archived_at) throw Object.assign(new Error('Archived categories cannot be edited'), { statusCode: 409 })
    if (category.kind !== values.kind && BigInt(category.entry_count) > 0n) {
      throw Object.assign(new Error('A category with transaction history cannot change between income and expense'), { statusCode: 409 })
    }
    if (category.kind !== values.kind) {
      await client.query('UPDATE ledger_accounts SET account_class = $2 WHERE id = $1', [category.ledger_account_id, values.kind])
    }
    await updateCategory(client, { userId, categoryId, ...values })
    return categoryId
  })
}

export function archiveCategory(pool, { userId, categoryId }) {
  return withTransaction(pool, async (client) => {
    const category = await findCategory(client, userId, categoryId, { forUpdate: true })
    if (!category) return null
    if (!category.archived_at) await archiveCategoryRecord(client, { userId, categoryId })
    return category
  })
}
