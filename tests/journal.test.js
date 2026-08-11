import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildExpenseJournal,
  buildIncomeJournal,
  buildOpeningBalanceJournal,
  buildTransferJournal
} from '../src/modules/ledger/journal-builders.js'

test('expense and income splits balance with opposite category signs', () => {
  assert.deepEqual(buildExpenseJournal({ accountLedgerId: '1', splits: [
    { ledgerAccountId: '2', amountMinor: 700n }, { ledgerAccountId: '3', amountMinor: 300n }
  ]}), [
    { ledgerAccountId: '1', amountMinor: -1000n },
    { ledgerAccountId: '2', amountMinor: 700n },
    { ledgerAccountId: '3', amountMinor: 300n }
  ])
  assert.deepEqual(buildIncomeJournal({ accountLedgerId: '1', splits: [
    { ledgerAccountId: '4', amountMinor: 1000n }
  ]}), [
    { ledgerAccountId: '1', amountMinor: 1000n },
    { ledgerAccountId: '4', amountMinor: -1000n }
  ])
})

test('transfers and asset or liability openings use balanced signs', () => {
  assert.deepEqual(buildTransferJournal({ sourceLedgerId: '1', destinationLedgerId: '2', amountMinor: 500n }), [
    { ledgerAccountId: '1', amountMinor: -500n }, { ledgerAccountId: '2', amountMinor: 500n }
  ])
  assert.deepEqual(buildOpeningBalanceJournal({ accountLedgerId: '1', equityLedgerId: '9', accountClass: 'liability', balanceMinor: 500n }), [
    { ledgerAccountId: '1', amountMinor: -500n }, { ledgerAccountId: '9', amountMinor: 500n }
  ])
})

test('a journal rejects duplicate ledger accounts', () => {
  assert.throws(() => buildTransferJournal({ sourceLedgerId: '1', destinationLedgerId: '1', amountMinor: 500n }), /only once/)
})
