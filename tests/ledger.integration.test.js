import assert from 'node:assert/strict'
import test from 'node:test'
import { archiveAccount, createAccount, editAccount } from '../src/modules/accounts/accounts.service.js'
import { listAccounts } from '../src/modules/accounts/accounts.repository.js'
import { archiveCategory, createCategory, editCategory } from '../src/modules/categories/categories.service.js'
import { createTransaction, correctTransaction, reverseTransaction } from '../src/modules/transactions/transactions.service.js'
import { createIsolatedTestDatabase } from './helpers/test-database.js'

const timeZone = 'America/Mexico_City'
const transactionDate = '2026-08-01'

async function createUser(pool, email = 'owner@example.com') {
  const result = await pool.query(
    `INSERT INTO users (email, password_hash) VALUES ($1, 'test-hash') RETURNING id`, [email]
  )
  return result.rows[0].id
}

async function balances(pool, userId) {
  return Object.fromEntries((await listAccounts(pool, userId)).map((account) => [account.name, BigInt(account.balance_minor)]))
}

async function categoryTotals(pool, userId) {
  const result = await pool.query(
    `SELECT c.kind, COALESCE(sum(le.amount_minor), 0) AS amount
     FROM categories c LEFT JOIN ledger_entries le ON le.ledger_account_id = c.ledger_account_id
     WHERE c.user_id = $1 GROUP BY c.kind`, [userId]
  )
  return Object.fromEntries(result.rows.map((row) => [row.kind, BigInt(row.amount)]))
}

if (!process.env.TEST_DATABASE_URL) {
  test('ledger integration behavior', { skip: 'TEST_DATABASE_URL is not configured' }, () => {})
} else {
  test('balances, splits, transfers, credit card payments, corrections, and reversals are correct', async (context) => {
    const database = await createIsolatedTestDatabase()
    context.after(() => database.close())
    const userId = await createUser(database.pool)
    const checking = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Checking', type: 'checking', openingBalance: '1000.00', openingDate: transactionDate
    } })
    const savings = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Savings', type: 'savings', openingBalance: '0', openingDate: transactionDate
    } })
    const card = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Card', type: 'credit_card', openingBalance: '0', openingDate: transactionDate
    } })
    const materials = await createCategory(database.pool, { userId, input: { name: 'Materials', kind: 'expense' } })
    const fees = await createCategory(database.pool, { userId, input: { name: 'Fees', kind: 'expense' } })
    const salary = await createCategory(database.pool, { userId, input: { name: 'Salary', kind: 'income' } })

    const expense = await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'expense', transactionDate, description: 'Hardware', notes: '', accountId: checking,
      totalAmount: '120.00', categoryId: [materials, fees], splitAmount: ['100.00', '20.00']
    } })
    await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'income', transactionDate, description: 'Pay', notes: '', accountId: checking,
      totalAmount: '500.00', categoryId: salary, splitAmount: '500.00'
    } })
    await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'transfer', transactionDate, description: 'Save', notes: '', sourceAccountId: checking,
      destinationAccountId: savings, totalAmount: '300.00'
    } })
    await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'expense', transactionDate, description: 'Card purchase', notes: '', accountId: card,
      totalAmount: '50.00', categoryId: materials, splitAmount: '50.00'
    } })
    await createTransaction(database.pool, { userId, timeZone, input: {
      kind: 'transfer', transactionDate, description: 'Card payment', notes: '', sourceAccountId: checking,
      destinationAccountId: card, totalAmount: '50.00'
    } })

    assert.deepEqual(await balances(database.pool, userId), {
      Card: 0n, Checking: 103000n, Savings: 30000n
    })
    assert.deepEqual(await categoryTotals(database.pool, userId), { expense: 17000n, income: -50000n })

    await correctTransaction(database.pool, { userId, transactionId: expense, timeZone, input: {
      kind: 'expense', transactionDate, description: 'Hardware corrected', notes: '', accountId: checking,
      totalAmount: '100.00', categoryId: materials, splitAmount: '100.00'
    } })
    assert.equal((await balances(database.pool, userId)).Checking, 105000n)
    assert.equal((await categoryTotals(database.pool, userId)).expense, 15000n)

    const income = await database.pool.query(`SELECT id FROM transactions WHERE user_id = $1 AND kind = 'income'`, [userId])
    await reverseTransaction(database.pool, { userId, transactionId: income.rows[0].id })
    assert.equal((await balances(database.pool, userId)).Checking, 55000n)
    assert.equal((await categoryTotals(database.pool, userId)).income, 0n)

    await editAccount(database.pool, { userId, accountId: savings, input: { name: 'Rainy day', type: 'checking' } })
    await assert.rejects(editAccount(database.pool, { userId, accountId: checking,
      input: { name: 'Checking', type: 'credit_card' } }), /cannot change between asset and liability/)
    await assert.rejects(editCategory(database.pool, { userId, categoryId: materials,
      input: { name: 'Materials', kind: 'income' } }), /cannot change between income and expense/)
    await archiveAccount(database.pool, { userId, accountId: checking, confirmed: true })
    await archiveCategory(database.pool, { userId, categoryId: materials })
    assert.equal((await listAccounts(database.pool, userId, { includeArchived: false })).some((row) => row.id === checking), false)
  })

  test('database rejects unbalanced posting and mutation of posted history', async (context) => {
    const database = await createIsolatedTestDatabase()
    context.after(() => database.close())
    const userId = await createUser(database.pool)
    const account = await createAccount(database.pool, { userId, timeZone, input: {
      name: 'Cash', type: 'cash', openingBalance: '10.00', openingDate: transactionDate
    } })
    const posted = await database.pool.query(`SELECT id FROM transactions WHERE user_id = $1`, [userId])
    await assert.rejects(database.pool.query(`UPDATE transactions SET description = 'changed' WHERE id = $1`, [posted.rows[0].id]), /immutable/)

    const client = await database.pool.connect()
    try {
      await client.query('BEGIN')
      const draft = await client.query(`INSERT INTO transactions (user_id, kind, transaction_date, description) VALUES ($1, 'transfer', $2, 'Bad') RETURNING id`, [userId, transactionDate])
      const ledger = await client.query(`SELECT ledger_account_id FROM accounts WHERE id = $1`, [account])
      await client.query(`INSERT INTO ledger_entries (user_id, transaction_id, ledger_account_id, amount_minor) VALUES ($1, $2, $3, 100)`, [userId, draft.rows[0].id, ledger.rows[0].ledger_account_id])
      await assert.rejects(client.query(`UPDATE transactions SET status = 'posted', posted_at = now() WHERE id = $1`, [draft.rows[0].id]), /balanced/)
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })
}
