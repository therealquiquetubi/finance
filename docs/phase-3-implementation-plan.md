# Phase 3 implementation plan

Phase 3 adds financial goals, reusable virtual funds, contribution projections, and
expected-income earmarks while preserving the existing ledger/budget/schedule separation.
It keeps plain JavaScript, Fastify, Nunjucks, HTMX, explicit PostgreSQL, two containers,
and no automatic scheduler.

## Goals and funds

Migration `007_goals_and_funds.sql` adds one generic fund per financial goal plus
append-only allocation events and entries. A goal has a positive target, optional target
date and planned monthly contribution, priority, and manual active/paused/completed state.
Meeting a target displays “funded” but does not change state automatically.

Only checking, savings, and cash accounts can back a fund. Allocation checks ledger cash
minus all virtual allocations as of the effective date. Allocation never changes the
ledger. Later real spending remains valid even when it causes a shortfall, which the fund
and account views expose. Users can allocate, release, move between funds using the same
account, or rebalance one fund between liquid accounts. Historical movements may be
backdated but cannot predate the fund, exceed historical cash, or make a fund/account
timeline negative. Account archival and non-liquid type changes require zero allocation.

Goal archiving requires a zero fund and no current future funding template or occurrence
override. Fund history remains visible and immutable.

## Contribution and ETA projections

Planned contributions are projection inputs only; they do not post, notify, or create a
scheduled transaction. Behavioral pace is exact net fund movement over 3, 6, or 12
calendar months, including the current partial month, with six months as the default.
The UI shows planned ETA, behavioral ETA, target-date monthly requirement, progress, and
expected earmarked injections. Projection is bounded to 120 months.

## Expected cash injections

Migration `008_scheduled_goal_funding.sql` adds immutable effective-dated percentage
templates for scheduled income and append-only custom/excluded occurrence overrides.
Migration `009_goal_funding_integrity.sql` validates actual income sources and active
override targets. Examples include a Christmas bonus, PTU, profit sharing, and a company
savings-box payout or match.

Unresolved scheduled income can be split across goals by exact basis points, up to 100%.
The expected amount influences goal projections but creates no allocation and never enters
the ledger. After an occurrence is posted or matched, a separate review calculates
suggestions from the actual received amount. The user may adjust and explicitly apply
positive allocations whose total is no greater than the receipt and currently unallocated
receiving-account cash. One occurrence can be realized only once.

If the linked transaction is corrected or reversed after application, the immutable fund
event is retained and the review shows reconciliation needed. The user repairs the
difference with normal release or allocation events; nothing is silently rewritten.

## Routes and interface

Goals use `/goals`, `/goals/new`, `/goals/:id`, edit/status/archive actions, and fund
contribution/release/transfer/rebalance actions. `/funds` is the liquid-account allocation
overview. Scheduled income adds funding-version, occurrence override/exclusion,
funding-review, and funding-apply actions. Every route uses the existing authentication,
origin, CSRF, and user-scoped ownership protections.

Goals appear in primary navigation and the dashboard. Goal detail shows backing accounts,
history, expected injections, projection windows, and fund operations. Account detail
shows its fund breakdown, available cash, and shortfall warning.

## Verification and definition of done

Unit tests cover exact progress, share, behavioral-rate, target requirement, and bounded
ETA calculations. PostgreSQL and HTTP tests cover virtual-only allocation, available-cash
limits, moves and releases, append-only history, cross-user rejection, CSRF, funding
templates, explicit actual receipt application, duplicate prevention, and reversal
reconciliation. Operational verification covers forward migrations, Compose health, and
the existing backup/restore process with the new tables.

Phase 3 is complete when a user can organize real liquid cash among goals without changing
the ledger, see credible planned and behavioral completion projections, earmark expected
income such as bonus/PTU payouts, explicitly distribute actual receipts, and understand
and repair any cash or reconciliation shortfall.
