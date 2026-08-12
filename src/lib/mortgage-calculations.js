import { monthBounds, shiftMonth } from './dates.js'

function asBigInt(value) { return BigInt(value ?? 0) }

export function divideRoundHalfUp(numerator, denominator) {
  const top = asBigInt(numerator); const bottom = asBigInt(denominator)
  if (bottom <= 0n) throw new Error('Denominator must be positive')
  if (top < 0n) return -divideRoundHalfUp(-top, bottom)
  return (top + bottom / 2n) / bottom
}

export function monthlyInterest(principalMinor, annualRateBasisPoints) {
  return divideRoundHalfUp(asBigInt(principalMinor) * asBigInt(annualRateBasisPoints), 120000n)
}

export function applyMortgagePayment(state, payment) {
  let remaining = asBigInt(payment.amountMinor); const applied = { feesMinor: 0n, interestMinor: 0n, principalMinor: 0n, overpaymentMinor: 0n }
  if (remaining < 0n) throw new Error('Payment must not be negative')
  const apply = (field, output) => { const amount = remaining < state[field] ? remaining : state[field]
    state[field] -= amount; remaining -= amount; applied[output] += amount }
  if (payment.applicationOrder === 'principal_only') apply('principalMinor', 'principalMinor')
  else { apply('accruedFeesMinor', 'feesMinor'); apply('accruedInterestMinor', 'interestMinor'); apply('principalMinor', 'principalMinor') }
  applied.overpaymentMinor = remaining
  return applied
}

function dateParts(value) { return value.split('-').map(Number) }
function utcDate(value) { const [year, month, day] = dateParts(value); return new Date(Date.UTC(year, month - 1, day)) }
function iso(date) { return date.toISOString().slice(0, 10) }
function addDays(value, days) { const date = utcDate(value); date.setUTCDate(date.getUTCDate() + days); return iso(date) }
function clampDay(month, day) { const bounds = monthBounds(month); return day === 'last' ? bounds.through : `${month}-${String(Math.min(Number(day), Number(bounds.through.slice(-2)))).padStart(2, '0')}` }
function active(rule, date) { return rule.effectiveFrom <= date && (!rule.endDate || rule.endDate >= date) }

export function generatePayrollDates({ from, through, cadence, anchorDate, dayOne = 15, dayTwo = 'last' }) {
  const dates = []
  if (cadence === 'weekly' || cadence === 'every_14_days') {
    const step = cadence === 'weekly' ? 7 : 14; let date = anchorDate
    while (date < from) date = addDays(date, step)
    while (date <= through) { dates.push(date); date = addDays(date, step) }
  } else {
    for (let month = from.slice(0, 7); month <= through.slice(0, 7); month = shiftMonth(month, 1)) {
      const candidates = cadence === 'twice_monthly' ? [clampDay(month, dayOne), clampDay(month, dayTwo)] : [clampDay(month, dayOne)]
      for (const date of [...new Set(candidates)].sort()) if (date >= from && date <= through) dates.push(date)
    }
  }
  return dates
}

function applicationMonth(rule, month) {
  if (rule.applicationCadence !== 'bimonthly') return true
  const [year, number] = month.split('-').map(Number); const [anchorYear, anchorNumber] = rule.applicationAnchorMonth.split('-').map(Number)
  return ((year - anchorYear) * 12 + number - anchorNumber) % 2 === 0
}

export function generateMortgageRuleEvents({ from, through, rules = [], scenarioComponents = [] }) {
  const events = []; const payrollAccrued = new Map()
  for (const rule of rules) {
    if (rule.kind === 'employee') {
      for (const date of generatePayrollDates({ from: rule.effectiveFrom > from ? rule.effectiveFrom : from, through,
        cadence: rule.cadence, anchorDate: rule.anchorDate ?? rule.effectiveFrom, dayOne: rule.dayOne, dayTwo: rule.dayTwo })) {
        if (!active(rule, date)) continue
        const month = date.slice(0, 7); payrollAccrued.set(rule.id, (payrollAccrued.get(rule.id) ?? 0n) + asBigInt(rule.amountMinor))
        if (applicationMonth(rule, month)) { const applicationDate = clampDay(month, rule.applicationDay ?? 'last')
          if (applicationDate >= date && applicationDate <= through) { events.push({ date: applicationDate, source: 'employee', ruleId: rule.id, componentId: rule.componentId,
            amountMinor: payrollAccrued.get(rule.id), applicationOrder: rule.applicationOrder ?? 'fees_interest_principal' }); payrollAccrued.set(rule.id, 0n) } }
      }
    } else if (rule.kind === 'employer' || rule.kind === 'voluntary') {
      for (let month = from.slice(0, 7); month <= through.slice(0, 7); month = shiftMonth(month, 1)) {
        const date = clampDay(month, rule.applicationDay ?? 'last'); if (!active(rule, date) || !applicationMonth(rule, month)) continue
        let amount = asBigInt(rule.amountMinor)
        if (rule.amountType === 'salary_percent') amount = divideRoundHalfUp(asBigInt(rule.salaryBaseMinor) * asBigInt(rule.shareBasisPoints) *
          BigInt(rule.applicationCadence === 'bimonthly' ? 2 : 1), 10000n)
        events.push({ date, source: rule.kind, ruleId: rule.id, amountMinor: amount,
          applicationOrder: rule.applicationOrder ?? (rule.kind === 'employer' ? 'principal_only' : 'fees_interest_principal') })
      }
    }
  }
  for (const component of scenarioComponents) {
    if (component.kind === 'lump_sum' && component.date >= from && component.date <= through) events.push({ date: component.date, componentId: component.id,
      source: 'scenario', amountMinor: asBigInt(component.amountMinor), applicationOrder: 'principal_only' })
    if (component.kind === 'monthly_extra') for (let month = (component.startDate ?? from).slice(0, 7); month <= through.slice(0, 7); month = shiftMonth(month, 1)) {
      const date = clampDay(month, component.day ?? 'last'); if (date >= from && (!component.endDate || date <= component.endDate)) events.push({ date, componentId: component.id,
        source: 'scenario', amountMinor: asBigInt(component.amountMinor), applicationOrder: 'principal_only' }) }
    if (component.kind === 'annual_extra') for (let year = Number((component.startDate ?? from).slice(0, 4)); year <= Number(through.slice(0, 4)); year += 1) {
      const month = `${year}-${String(component.month).padStart(2, '0')}`; const date = clampDay(month, component.day ?? 'last')
      if (date >= from && date <= through && (!component.endDate || date <= component.endDate)) events.push({ date, componentId: component.id, source: 'scenario',
        amountMinor: asBigInt(component.amountMinor), applicationOrder: 'principal_only' }) }
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source))
}

export function amortizeMortgage({ asOfDate, principalMinor, accruedInterestMinor = 0n, accruedFeesMinor = 0n,
  ratePeriods, paymentEvents = [], monthlyFeeMinor = 0n, feeRules = [], maxMonths = 600 }) {
  const state = { principalMinor: asBigInt(principalMinor), accruedInterestMinor: asBigInt(accruedInterestMinor),
    accruedFeesMinor: asBigInt(accruedFeesMinor) }
  const rows = []; let totalInterest = 0n; let totalFees = 0n; let totalPayments = 0n; let totalEmployer = 0n; let totalUser = 0n
  let month = asOfDate.slice(0, 7); const startDate = addDays(asOfDate, 1); let eventIndex = 0
  const events = paymentEvents.filter((event) => event.date >= startDate).sort((a, b) => a.date.localeCompare(b.date))
  for (let count = 0; count < maxMonths && state.principalMinor + state.accruedInterestMinor + state.accruedFeesMinor > 0n; count += 1) {
    const close = monthBounds(month).through
    if (close < startDate) { month = shiftMonth(month, 1); count -= 1; continue }
    const rate = [...ratePeriods].filter((item) => item.effectiveFrom <= close && (!item.endDate || item.endDate >= close)).sort((a,b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
    if (!rate) return { rows, state, warning: 'missing_rate', payoffDate: null }
    const interest = monthlyInterest(state.principalMinor, rate.annualRateBasisPoints); state.accruedInterestMinor += interest; totalInterest += interest
    const fee = asBigInt(monthlyFeeMinor) + feeRules.filter((rule)=>active(rule,close)).reduce((sum,rule)=>sum+asBigInt(rule.amountMinor),0n)
    state.accruedFeesMinor += fee; totalFees += fee
    let principalPaid = 0n; let interestPaid = 0n; let feesPaid = 0n; let overpayment = 0n
    while (eventIndex < events.length && events[eventIndex].date <= close) {
      const event = events[eventIndex++]; const applied = applyMortgagePayment(state, event)
      principalPaid += applied.principalMinor; interestPaid += applied.interestMinor; feesPaid += applied.feesMinor; overpayment += applied.overpaymentMinor
      const paid = applied.principalMinor + applied.interestMinor + applied.feesMinor; totalPayments += paid
      if (event.source === 'employer') totalEmployer += paid; else totalUser += paid
    }
    rows.push({ month, closeDate: close, interestChargedMinor: interest, feesChargedMinor: fee, principalPaidMinor: principalPaid,
      interestPaidMinor: interestPaid, feesPaidMinor: feesPaid, overpaymentMinor: overpayment, principalMinor: state.principalMinor,
      accruedInterestMinor: state.accruedInterestMinor, accruedFeesMinor: state.accruedFeesMinor })
    month = shiftMonth(month, 1)
  }
  const paidOff = state.principalMinor + state.accruedInterestMinor + state.accruedFeesMinor === 0n
  return { rows, state, payoffDate: paidOff ? rows.at(-1)?.closeDate ?? asOfDate : null,
    warning: paidOff ? null : 'horizon', totalInterestMinor: totalInterest, totalFeesMinor: totalFees,
    totalPaymentsMinor: totalPayments, totalEmployerMinor: totalEmployer, totalUserMinor: totalUser }
}
