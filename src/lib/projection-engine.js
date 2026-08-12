import { monthBounds, shiftMonth } from './dates.js'

const asMoney = (value) => BigInt(value ?? 0)

export function roundDivide(numerator, denominator) {
  const top = BigInt(numerator); const bottom = BigInt(denominator)
  if (bottom <= 0n) throw new Error('Denominator must be positive')
  if (top < 0n) return -roundDivide(-top, bottom)
  return (top + bottom / 2n) / bottom
}

export function applyAnnualGrowth(amountMinor, basisPoints, years) {
  let amount = asMoney(amountMinor)
  if (!Number.isInteger(years) || years < 0) throw new Error('Growth years must be a nonnegative integer')
  const rate = BigInt(basisPoints ?? 0)
  if (rate < -10000n) throw new Error('Annual growth cannot be below -100%')
  for (let index = 0; index < years; index += 1) amount = roundDivide(amount * (10000n + rate), 10000n)
  return amount
}

function yearsCrossed(fromMonth, toMonth) {
  return Math.max(0, Number(toMonth.slice(0, 4)) - Number(fromMonth.slice(0, 4)))
}

export function carriedBudgetMonths({ fromMonth, months, budgetItems, incomeGrowthBasisPoints = 0, expenseGrowthBasisPoints = 0 }) {
  const explicit = new Map()
  for (const item of budgetItems) {
    const month = String(item.month).slice(0, 7)
    if (!explicit.has(month)) explicit.set(month, [])
    explicit.get(month).push({ ...item, month, amountMinor: asMoney(item.amountMinor ?? item.planned_minor) })
  }
  const available = [...explicit.keys()].sort()
  const output = []
  for (let offset = 0; offset < months; offset += 1) {
    const month = shiftMonth(fromMonth, offset)
    const sourceMonth = explicit.has(month) ? month : available.filter((value) => value <= month).at(-1)
    if (!sourceMonth) { output.push({ month, sourceMonth: null, carried: false, items: [] }); continue }
    const carried = sourceMonth !== month
    output.push({ month, sourceMonth, carried, items: explicit.get(sourceMonth).map((item) => ({ ...item,
      month, amountMinor: carried ? applyAnnualGrowth(item.amountMinor,
        item.kind === 'income' ? incomeGrowthBasisPoints : expenseGrowthBasisPoints,
        yearsCrossed(sourceMonth, month)) : item.amountMinor })) })
  }
  return output
}

export function budgetResidualEvents({ today, budgetMonths, activity = [], defaultIncomeAccountId = null,
  defaultExpenseAccountId = null }) {
  const used = new Map()
  for (const item of activity) {
    const key = `${String(item.month).slice(0, 7)}:${item.categoryId}`
    used.set(key, (used.get(key) ?? 0n) + asMoney(item.amountMinor))
  }
  const events = []
  for (const budget of budgetMonths) for (const item of budget.items) {
    const key = `${budget.month}:${item.categoryId ?? item.category_id}`
    const residual = item.amountMinor - (used.get(key) ?? 0n)
    if (residual <= 0n) continue
    const bounds = monthBounds(budget.month)
    const date = item.kind === 'income' ? bounds.through : (bounds.from < today ? today : bounds.from)
    const accountId = item.kind === 'income' ? defaultIncomeAccountId : defaultExpenseAccountId
    events.push({ date, layer: 'planned', kind: item.kind, amountMinor: residual, accountId,
      categoryId: item.categoryId ?? item.category_id, label: `${item.name ?? 'Budget'} residual`, source: 'budget' })
  }
  return events.sort(compareEvents)
}

const eventOrder = Object.freeze({ income: 1, transfer: 2, mortgage_accrual: 3, expense: 4, mortgage_payment: 5, fund_request: 6 })
function compareEvents(left, right) {
  const priorities={high:1,normal:2,low:3}
  return left.date.localeCompare(right.date) || (eventOrder[left.kind] ?? 9) - (eventOrder[right.kind] ?? 9) ||
    (left.fundOrder??1)-(right.fundOrder??1) || (priorities[left.priority]??2)-(priorities[right.priority]??2) ||
    String(left.sourceId ?? left.label ?? '').localeCompare(String(right.sourceId ?? right.label ?? ''))
}

function applyCashEvent(state, event) {
  const amount = asMoney(event.amountMinor)
  const add = (id, value) => {
    if (id === null || id === undefined) state.unassignedMinor += value
    else state.balances.set(String(id), (state.balances.get(String(id)) ?? 0n) + value)
  }
  if (event.kind === 'income') add(event.accountId, amount)
  else if (event.kind === 'expense') add(event.accountId, -amount)
  else if (event.kind === 'transfer') { add(event.accountId, -amount); add(event.destinationAccountId, amount) }
  else if (event.kind === 'mortgage_payment' && event.accountId) add(event.accountId, -amount)
  if (event.mortgageEffectMinor) state.mortgageMinor -= asMoney(event.mortgageEffectMinor)
  if (event.kind === 'mortgage_accrual') state.mortgageMinor += amount
}

function requestFund(state, event, accountTypes) {
  const id = String(event.accountId);let amount=asMoney(event.amountMinor);const goalId=event.goalId&&String(event.goalId)
  if(goalId&&event.targetMinor!==undefined){const remaining=asMoney(event.targetMinor)-(state.goalIntent.get(goalId)??0n);if(remaining<=0n)return;if(amount>remaining)amount=remaining}
  state.intentReserved.set(id, (state.intentReserved.get(id) ?? 0n) + amount)
  if(goalId)state.goalIntent.set(goalId,(state.goalIntent.get(goalId)??0n)+amount)
  const balance = state.balances.get(id) ?? 0n; const reserved = state.feasibleReserved.get(id) ?? 0n
  const available = accountTypes.get(id)?.liquid ? balance - reserved : 0n
  const applied = available <= 0n ? 0n : amount < available ? amount : available
  state.feasibleReserved.set(id, reserved + applied)
  if(goalId)state.goalFeasible.set(goalId,(state.goalFeasible.get(goalId)??0n)+applied)
  if (applied < amount) state.warnings.push({ code: 'deferred_allocation', date: event.date, label: event.label,
    amountMinor: amount - applied, accountId: event.accountId })
}

function snapshot(state, month, accounts) {
  let cash = state.unassignedMinor; let assets = state.unassignedMinor; let accountLiabilities = 0n
  for (const account of accounts) {
    const balance = state.balances.get(String(account.id)) ?? 0n
    if (account.liquid) cash += balance
    if (account.accountClass === 'liability') accountLiabilities += balance < 0n ? -balance : 0n
    else assets += balance
  }
  const intendedReserved = [...state.intentReserved.values()].reduce((sum, value) => sum + value, 0n)
  const feasibleReserved = [...state.feasibleReserved.values()].reduce((sum, value) => sum + value, 0n)
  return { month, cashMinor: cash, intendedReservedMinor: intendedReserved, feasibleReservedMinor: feasibleReserved,
    freeCashMinor: cash - feasibleReserved, assetsMinor: assets, accountLiabilitiesMinor: accountLiabilities,
    mortgageMinor: state.mortgageMinor, liabilitiesMinor: accountLiabilities + state.mortgageMinor,
    netWorthMinor: assets - accountLiabilities - state.mortgageMinor, unassignedMinor: state.unassignedMinor,
    goalIntent:new Map(state.goalIntent),goalFeasible:new Map(state.goalFeasible) }
}

export function runProjection({ today, months, accounts = [], openingMortgageMinor = 0n, openingReservations = [], events = [], maxEvents = 25000 }) {
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new Error('Projection horizon must be from 1 through 120 months')
  if (events.length > maxEvents) throw new Error(`Projection cannot exceed ${maxEvents} events`)
  const accountTypes = new Map(accounts.map((account) => [String(account.id), { liquid: Boolean(account.liquid) }]))
  const startingReservations = new Map(),startingGoalIntent=new Map()
  for (const item of openingReservations){startingReservations.set(String(item.accountId),
    (startingReservations.get(String(item.accountId)) ?? 0n) + asMoney(item.amountMinor))
    if(item.goalId)startingGoalIntent.set(String(item.goalId),(startingGoalIntent.get(String(item.goalId))??0n)+asMoney(item.amountMinor))}
  const initial = { balances: new Map(accounts.map((account) => [String(account.id), asMoney(account.balanceMinor)])),
    unassignedMinor: 0n, mortgageMinor: asMoney(openingMortgageMinor), intentReserved: new Map(startingReservations),
    feasibleReserved: new Map(startingReservations),goalIntent:new Map(startingGoalIntent),goalFeasible:new Map(startingGoalIntent),warnings: [] }
  const calculate = (includePlanned) => {
    const state = structuredClone(initial); const rows = []; const accepted = events.filter((event) => includePlanned || event.layer !== 'planned').sort(compareEvents)
    let index = 0
    for (let offset = 0; offset < months; offset += 1) {
      const month = shiftMonth(today.slice(0, 7), offset); const through = monthBounds(month).through
      while (index < accepted.length && accepted[index].date <= through) {
        const event = accepted[index++]
        if (event.kind === 'fund_request') requestFund(state, event, accountTypes); else applyCashEvent(state, event)
        for (const account of accounts) {
          if (account.accountClass === 'asset' && (state.balances.get(String(account.id)) ?? 0n) < 0n &&
            !state.warnings.some((warning) => warning.code === 'negative_account' && String(warning.accountId) === String(account.id))) {
            state.warnings.push({ code: 'negative_account', date: event.date, accountId: account.id,
              amountMinor: -(state.balances.get(String(account.id)) ?? 0n), label: event.label })
          }
        }
      }
      rows.push(snapshot(state, month, accounts))
    }
    return { rows, warnings: state.warnings, events: accepted }
  }
  return { committed: calculate(false), planned: calculate(true) }
}
