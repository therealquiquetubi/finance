import assert from 'node:assert/strict'
import test from 'node:test'
import {
  displayAccountBalance,
  formatMoney,
  parseMoney,
  sumMoney
} from '../src/lib/money.js'

test('money parsing and formatting is exact in centavos', () => {
  assert.equal(parseMoney('12.3'), 1230n)
  assert.equal(parseMoney('0.01'), 1n)
  assert.equal(parseMoney('-20.05', { allowNegative: true }), -2005n)
  assert.equal(formatMoney(-2005n), '-20.05')
  assert.equal(formatMoney(1230n, { currency: true }), '$12.30 MXN')
  assert.equal(sumMoney(['100', -25n, 5n]), 80n)
})

test('money validation rejects unsafe forms', () => {
  assert.throws(() => parseMoney('1.001'), /two decimal/)
  assert.throws(() => parseMoney('1,000'), /two decimal/)
  assert.throws(() => parseMoney('-1'), /negative/)
  assert.throws(() => parseMoney('0'), /greater than zero/)
  assert.throws(() => parseMoney('92233720368547758.08'), /too large/)
})

test('account balances follow asset and liability normal signs', () => {
  assert.equal(displayAccountBalance('asset', 1200n), 1200n)
  assert.equal(displayAccountBalance('liability', -1200n), 1200n)
})
