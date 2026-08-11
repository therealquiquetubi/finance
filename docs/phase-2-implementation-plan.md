# Phase 2 implementation plan

Phase 2 adds independent monthly budgets, expected one-time and recurring transactions,
cash-flow forecasts, budget-versus-actual reporting, savings rates, and accessible
financial graphs. It retains plain JavaScript, Fastify, Nunjucks, HTMX, explicit
PostgreSQL SQL, and the existing application and PostgreSQL containers.

## Financial model

- **Actual** values come only from immutable posted ledger entries.
- **Planned** values are positive category amounts belonging to one independent month.
- **Expected** values are unresolved generated occurrences. They never enter the ledger
  without an explicit post or match action.
- Savings is income minus expenses. Transfers and credit-card payments are neutral.
- All stored and calculated money remains integer MXN centavos; rates use exact basis
  points before display formatting.

## Monthly budgets and reports

Migration `005_monthly_budgets.sql` adds user-scoped budgets and category items. A
current or future month can be edited, and the immediately previous month can be copied
only into an empty target. Archived categories are skipped and reported. Once the
application timezone enters the next month, that plan is read-only even though valid
ledger corrections may still change its actual values.

The monthly report presents Plan, Expected, and Actual income, expense, savings, and
savings rate; category remaining amounts and variances; split-category allocation;
unbudgeted actual spending; and cash-account opening/closing projections. Historical
cash is ledger-derived at month end. Current cash shows today and projected close;
future cash shows projected opening and close.

Tables accompany CSS bar charts for twelve-month income versus spending, selected-month
category plan versus actual, and twelve-month savings rates. The tables are the exact,
accessible representation of every chart.

## Scheduled transactions

Migration `006_scheduled_transactions.sql` adds stable series, immutable effective-dated
versions, category splits, and append-only occurrence actions. It supports one-time,
weekly, every-14-days, twice-monthly, monthly, and yearly schedules. Weekly schedules
are anchored to the series start; short months clamp selected days; `32` represents the
last day; yearly leap-day occurrences clamp when needed.

Occurrence generation is pure and request-bounded to 24 months and 1,000 results. No
worker, queue, scheduler, or automatic posting exists. Database constraints enforce
user ownership, rule shape, positive amounts, active resources at version creation, and
split totals at transaction commit. Historical versions remain intact when accounts or
categories are later archived.

An occurrence may be posted as planned, adjusted and posted, matched to a compatible
effective ledger transaction, skipped with a note, or reopened after a skip or an
unreplaced reversal. Resolution history is append-only. Posting and its action commit in
one database transaction. Reports follow correction chains to the effective replacement
and expose a final unreplaced reversal for reopening.

## HTTP and navigation

Budget routes are `/budgets`, `/budgets/:month`, the monthly write route, and
`copy-previous`. Scheduled routes provide list, create, detail, immutable versioning,
ending, and review/post/match/skip/reopen actions for generated occurrence dates. Every
route uses existing authentication, CSRF, origin, and user-scoped `404` protections.

The primary navigation includes Budget and Scheduled. The dashboard includes current
planned, expected, and actual savings and rates, expense variance, and upcoming or
overdue unresolved occurrences, with links to full reports.

## Verification and definition of done

Unit tests cover exact savings/variance/rate calculations, calendar boundaries, all
cadences, leap and short months, generation bounds, and account forecast effects.
PostgreSQL and HTTP integration tests cover independent months, copy and history locks,
ledger actuals, immutable rule storage, atomic posting, matching, skipping, reopening,
correction/reversal chains, authentication, CSRF, and rendered Plan/Expected/Actual
reports. Operational verification includes forward migrations, Compose configuration,
service health, and backup/restore drills.

Phase 2 is complete when a user can create an independent monthly plan, understand plan
versus expected versus actual outcomes, review and safely reconcile expected money
movements, inspect cash and savings forecasts, and trace every actual value back to the
ledger without introducing cached totals or automatic financial actions.
