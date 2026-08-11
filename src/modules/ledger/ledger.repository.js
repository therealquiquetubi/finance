export async function findOrCreateOpeningEquity(database, userId) {
  const result = await database.query(
    `INSERT INTO ledger_accounts (user_id, account_class, system_code)
     VALUES ($1, 'equity', 'opening_balance_equity')
     ON CONFLICT (user_id, system_code) WHERE system_code IS NOT NULL
     DO UPDATE SET system_code = EXCLUDED.system_code
     RETURNING id`,
    [userId]
  )
  return result.rows[0].id
}

export async function insertPostedJournal(database, journal) {
  const transaction = await database.query(
    `INSERT INTO transactions (
       user_id, kind, transaction_date, description, notes,
       reversal_of_transaction_id, replacement_for_transaction_id
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      journal.userId,
      journal.kind,
      journal.transactionDate,
      journal.description,
      journal.notes,
      journal.reversalOfTransactionId ?? null,
      journal.replacementForTransactionId ?? null
    ]
  )

  for (const entry of journal.entries) {
    await database.query(
      `INSERT INTO ledger_entries (user_id, transaction_id, ledger_account_id, amount_minor)
       VALUES ($1, $2, $3, $4)`,
      [journal.userId, transaction.rows[0].id, entry.ledgerAccountId, BigInt(entry.amountMinor).toString()]
    )
  }

  await database.query(
    `UPDATE transactions SET status = 'posted', posted_at = now() WHERE id = $1`,
    [transaction.rows[0].id]
  )
  return transaction.rows[0].id
}
