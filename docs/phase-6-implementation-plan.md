# Phase 6 implementation plan

Phase 6 unifies the application’s previously separate forward-looking calculations into
a request-time projection engine. It preserves the distinction between actual ledger
facts, monthly plans, unresolved expectations, virtual allocations, project estimates,
mortgage estimates, and scenario assumptions. Nothing in a projection posts or moves money.

## Trajectories and exact calculation

The engine starts from effective account balances, current fund allocations, and
reconciled mortgage liabilities. A committed trajectory applies unresolved scheduled
transactions and baseline mortgage behavior. A planned trajectory additionally applies
nonduplicated budget residuals, classified project costs, goal funding, expected-income
earmarks, and the active mortgage strategy.

Missing budget months carry the latest explicit plan for projection only. Separate
income and expense growth assumptions apply at January boundaries. Residual expenses
are conservatively placed at the beginning of a month and residual income at month end.
All money remains `BigInt` centavos; growth and ratios use exact basis-point arithmetic.

Virtual funding reports both intended and feasible allocations. Expected receipt shares
are considered before regular goal contributions, which follow goal priority and target
date. Insufficient cash defers the feasible allocation without rewriting the intended
plan. Negative cash projections continue with an explicit first-shortfall warning.

## Source configuration and scenarios

Migration `015_projection_engine.sql` adds projection defaults, project/cost
classification, and mortgage cash-source mappings. Project costs must be budget-covered,
separate, or excluded; unclassified and undated costs remain visible warnings. Mortgage
payments identify tracked-account, scheduled-series, payroll-withheld, employer-funded,
or liability-only behavior so cash and debt are not counted twice.

Migration `016_projection_scenarios.sql` adds named portfolio scenarios and typed,
user-scoped adjustments. Scenarios can replace category or scheduled amounts, change
goal contributions or project costs, select mortgage strategies, and add dated income,
expense, transfer, goal-allocation, or mortgage-payment events. One scenario may be
active for dashboard comparison. Scenarios rebase onto current data on every run.

## Interface and limits

`/projections` provides baseline and three-scenario comparisons over 12, 36, 60, or
120 months. Exact monthly tables accompany accessible CSS graphs, warnings, goal ETAs,
and event drill-down. Settings, scenario, project-classification, and mortgage-source
writes use existing authentication, origin, CSRF, and ownership protections.

The dashboard shows the 12-month baseline and optional active-scenario result. Projection
runs are capped at 25,000 normalized events. Mortgage detail retains its separate
600-month payoff calculation. No dependency, frontend build, scheduler, worker, queue,
cache, or additional container is introduced.

## Verification and definition of done

Unit tests cover budget carry/growth, residual deduplication, account and net-worth
effects, goal feasibility, negative cash, mortgage sources, and bounds. PostgreSQL and
HTTP tests cover scenario shape and ownership, unique activation, CSRF, accessible
reports, cross-user rejection, and read-only behavior. Operational checks cover clean
migrations, regression tests, Compose health, and backup/restore contents.

Phase 6 is complete when a user can explain projected cash and net worth, distinguish
committed expectations from the fuller plan, see how expected bonuses or PTU fund goals
without duplicate income, identify funding and cash shortfalls, and compare live what-if
choices without changing the ledger.
