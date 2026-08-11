# Phase 1 — Accounts and Ledger implementation plan

Status: implemented and verified on 2026-08-11.

This is the durable implementation reference for Phase 1. The product
requirements in `personal-finance-cockpit-plan.md` remain the source of truth.

## Architecture

- Keep the Phase 0 plain-JavaScript Fastify, Nunjucks, HTMX, PostgreSQL, and
  explicit-SQL architecture. Add no Node.js dependencies or frontend build.
- Use a balanced journal. Ledger-entry amounts are debit-positive and
  credit-negative and every posted transaction sums to zero.
- Store MXN amounts as integer centavos in PostgreSQL `bigint` and JavaScript
  `BigInt`; never calculate money with floating point.
- Derive every account balance and income/expense total from immutable ledger
  entries. Do not store a cached balance.
- Correct posted records through linked reversals and replacements. Physical
  update or deletion of posted transactions and entries is forbidden.
- Support checking, savings, cash, credit card, loan, other asset, and other
  liability accounts; flat income/expense categories; opening balances; split
  income and expense; and account-to-account transfers.
- Start with no seeded categories. Allow nonzero accounts to be archived only
  after an explicit warning. Archived records remain available historically.
- Add host-side PostgreSQL backup and guarded restore scripts, without another
  service or container.

## Schema

Phase 1 adds `ledger_accounts`, `accounts`, `categories`, `transactions`, and
`ledger_entries`. Every relationship is user-scoped. A user-facing account or
category owns an internal ledger account, while one hidden equity account per
user balances opening amounts.

Transactions have the kinds `opening_balance`, `income`, `expense`, `transfer`,
and `reversal`. Draft state exists only inside a posting transaction and cannot
survive commit. Reversal and replacement links preserve the full audit chain.

Entry construction is fixed:

- Expense: account `-amount`; expense categories total `+amount`.
- Income: account `+amount`; income categories total `-amount`.
- Transfer: source `-amount`; destination `+amount`.
- Asset opening amount: account `+amount`; equity `-amount`.
- Liability opening amount: account `-amount`; equity `+amount`.

Asset balances display the ledger sum. Liability balances display its inverse.

## Interfaces

Authenticated server-rendered routes provide account and category CRUD/archive,
transaction creation/detail/history/correction/reversal, and the dashboard.
HTML forms are the baseline. HTMX enhances transaction filters and pagination;
a small local vanilla-JavaScript file manages split rows.

The dashboard displays assets, liabilities, net worth, current-month income and
expense, active account balances, and recent effective transactions. Projects,
merchants, budgets, goals, recurring records, imports, documents, investments,
and projections remain outside Phase 1.

## Operational requirements

- Add and validate `APP_TIMEZONE`, defaulting to `America/Mexico_City` in the
  example deployment.
- Add host-side `POSTGRES_BACKUP_PATH` for backups outside the database dataset.
- Keep exactly one application container and one PostgreSQL container.
- Keep `/health/live`, `/health/ready`, and PostgreSQL `pg_isready` checks.
- Require HTTPS, a correct origin, secure cookies, and a tested database restore
  before treating the installation as the primary financial record.

## Ordered implementation

1. Record this plan and verify the Phase 0 baseline.
2. Add money, date, and validation primitives.
3. Add the Phase 1 schema and database-enforced journal invariants.
4. Implement account management and opening amounts.
5. Implement initially empty income and expense categories.
6. Implement journal construction and atomic posting.
7. Implement income, expense, split, and transfer creation.
8. Implement histories, filtering, correction, and reversal.
9. Populate the dashboard from the journal.
10. Consolidate authentication, ownership, origin, and CSRF protection.
11. Add backup and guarded restore operations.
12. Complete unit, integration, HTTP, Docker, and restore verification and update
    operating documentation.

## Definition of done

Phase 1 is complete when all supported money movements post as balanced,
immutable journals; balances and reports are derived correctly; account and
transaction histories are auditable; security and user ownership are enforced;
development remains build-free; the two-container deployment and health checks
work; all tests pass; and a backup has been restored successfully into a
disposable database.
