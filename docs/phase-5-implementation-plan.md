# Phase 5 implementation plan

Phase 5 adds mortgage tracking and payoff planning without turning projections into
ledger facts. It preserves the plain JavaScript, Fastify, Nunjucks, HTMX, explicit
PostgreSQL, and two-container architecture. There is no automatic payment, scheduler,
worker, queue, frontend build, or new dependency.

## Reconciled mortgage subledger

Migration `012_mortgages.sql` adds user-owned MXN mortgages, effective-dated interest
periods, and immutable versions of employee, employer, voluntary-payment, and fee rules.
A mortgage starts as a draft with an explicit tracking snapshot. Activation requires an
interest rate and payment rule covering that snapshot and freezes the original contract
and opening balances. One active mortgage can be primary; all active reconciled balances
are included as separate dashboard liabilities.

Migration `013_mortgage_history.sql` adds append-only statement periods and cash
transaction link events. Each statement explicitly reconciles opening principal,
interest, fees, unapplied payments, charges, contributions, adjustments, applications,
and closing balances. Database equations validate every centavo. Corrections replace a
period without mutating it. Linked expense or transfer roots follow effective ledger
replacements and expose reversals or amount differences for reconciliation; they never
generate or modify a ledger transaction.

Lifetime employee, employer, voluntary, interest, and fee totals combine optional
brought-forward values with effective statement history. Unknown brought-forward values
remain visibly incomplete rather than being inferred.

## Payroll and payoff projections

Employee rules support weekly, every-14-days, twice-monthly, and monthly payroll dates.
Contributions accumulate until a configured monthly or bimonthly application date.
Employer contributions can be fixed or a percentage of a stored salary base. Payment
application can target principal only or fees, then interest, then principal. Interest,
fees, payments, balances, and totals remain exact `BigInt` centavos.

The bounded projection engine calculates at most 600 months on request. It reports
estimated payoff, future interest and fees, user and employer contributions, contractual
term residual, missing-rate/horizon warnings, and an accessible annualized balance table
and CSS graph. Actual statement balances remain authoritative; projections are clearly
estimates and never write history.

Migration `014_mortgage_scenarios.sql` adds named payoff strategies composed from
payroll increases, monthly extras, annual extras, and lump sums. A scenario can suppress
baseline voluntary payments. Saved strategies are independently editable and comparable;
only one nonarchived strategy is active for a mortgage, and activation changes mortgage
projections only.

## Routes and interface

Authenticated mortgage routes under `/mortgages` cover creation, editing, activation,
primary selection, payoff/archive state, rate periods, rule versions, statement entry and
correction, cash-transaction links, and saved scenarios. Every write uses the existing
origin and CSRF protections. User-scoped foreign keys and reads make cross-user resources
return `404`.

The navigation gains Mortgages. Mortgage detail keeps reconciled actual history,
baseline/strategy projections, linked cash, and contract configuration distinct. The
dashboard adds active mortgage liabilities to net worth and shows the primary mortgage
and estimated payoff without changing ledger income, expense, or savings.

## Verification and definition of done

Unit tests cover exact interest/payment arithmetic, payroll calendars, bimonthly
accumulation, employer matching, scenario extras, leap dates, payoff clamping, and missing
rates. PostgreSQL and HTTP tests cover immutable rules and statements, balance equations,
corrections, effective transaction links, scenario projections, activation, ownership,
authentication, CSRF, dashboard liabilities, and accessible reports. Operational checks
cover clean migrations, all prior-phase regressions, Compose health, and backup/restore.

Phase 5 is complete when the user can reconcile one or more mortgages to statements,
explain actual historical contributions and charges, audit payments against cash
transactions, compare saved payoff strategies including payroll/employer behavior, and
see mortgage liabilities reflected accurately in net worth without confusing estimates
with the ledger.
