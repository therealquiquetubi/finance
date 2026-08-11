import assert from 'node:assert/strict'
import test from 'node:test'
import { amortizeMortgage, applyMortgagePayment, generateMortgageRuleEvents, generatePayrollDates,
  monthlyInterest } from '../src/lib/mortgage-calculations.js'

test('mortgage interest and payment application remain exact', () => {
  assert.equal(monthlyInterest(10000000n, 1045), 87083n)
  const state = { principalMinor: 100000n, accruedInterestMinor: 5000n, accruedFeesMinor: 1000n }
  assert.deepEqual(applyMortgagePayment(state, { amountMinor: 20000n, applicationOrder: 'fees_interest_principal' }),
    { feesMinor: 1000n, interestMinor: 5000n, principalMinor: 14000n, overpaymentMinor: 0n })
  assert.deepEqual(state, { principalMinor: 86000n, accruedInterestMinor: 0n, accruedFeesMinor: 0n })
})

test('payroll dates anchor weekly and clamp twice-monthly dates', () => {
  assert.deepEqual(generatePayrollDates({ from: '2028-02-01', through: '2028-02-29', cadence: 'every_14_days', anchorDate: '2028-02-02' }),
    ['2028-02-02','2028-02-16'])
  assert.deepEqual(generatePayrollDates({ from: '2027-02-01', through: '2027-02-28', cadence: 'twice_monthly', anchorDate: '2027-02-01', dayOne: 15, dayTwo: 31 }),
    ['2027-02-15','2027-02-28'])
})

test('rules generate bimonthly employer payments and composable extras', () => {
  const events = generateMortgageRuleEvents({ from: '2026-01-01', through: '2026-04-30', rules: [{ id: 1, kind: 'employer',
    effectiveFrom: '2026-01-01', applicationCadence: 'bimonthly', applicationAnchorMonth: '2026-02', applicationDay: 17,
    amountType: 'salary_percent', salaryBaseMinor: 2000000n, shareBasisPoints: 500n }], scenarioComponents: [
    { kind: 'lump_sum', date: '2026-03-10', amountMinor: 500000n }, { kind: 'monthly_extra', startDate: '2026-02-01', amountMinor: 10000n, day: 'last' }
  ] })
  assert.equal(events.filter((event) => event.source === 'employer').length, 2)
  assert.equal(events.find((event) => event.source === 'employer').amountMinor, 200000n)
  assert.equal(events.filter((event) => event.source === 'scenario').length, 4)
})

test('amortization flags missing rates and clamps payoff overpayment', () => {
  const result = amortizeMortgage({ asOfDate: '2026-01-31', principalMinor: 100000n,
    ratePeriods: [{ effectiveFrom: '2026-01-01', annualRateBasisPoints: 0 }],
    paymentEvents: [{ date: '2026-02-15', source: 'employee', amountMinor: 120000n, applicationOrder: 'fees_interest_principal' }] })
  assert.equal(result.payoffDate, '2026-02-28'); assert.equal(result.state.principalMinor, 0n)
  assert.equal(result.rows[0].overpaymentMinor, 20000n)
  assert.equal(amortizeMortgage({ asOfDate: '2026-01-31', principalMinor: 1n, ratePeriods: [] }).warning, 'missing_rate')
})

test('effective-dated fee rules charge only covered projection months',()=>{
  const result=amortizeMortgage({asOfDate:'2026-01-31',principalMinor:100000n,maxMonths:3,
    ratePeriods:[{effectiveFrom:'2026-01-01',annualRateBasisPoints:0}],feeRules:[{effectiveFrom:'2026-02-01',endDate:'2026-02-28',amountMinor:500n}]})
  assert.equal(result.rows[0].feesChargedMinor,500n);assert.equal(result.rows[1].feesChargedMinor,0n)
})
