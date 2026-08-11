import { withTransaction } from '../../db/pool.js'
import { assertBalancedEntries } from './journal-builders.js'
import { insertPostedJournal } from './ledger.repository.js'

export function postJournal(database, journal) {
  assertBalancedEntries(journal.entries)
  return insertPostedJournal(database, journal)
}

export function postJournalAtomically(pool, journal) {
  return withTransaction(pool, (client) => postJournal(client, journal))
}
