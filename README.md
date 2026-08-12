# Personal Finance Cockpit

A self-hosted personal finance application built as server-rendered HTML with
Fastify, Nunjucks, HTMX, and PostgreSQL.

Phase 8 includes the auditable balanced ledger plus independent monthly budgets,
one-time and recurring expected transactions, explicit occurrence reconciliation,
cash-flow forecasts, savings and variance reporting, accessible financial graphs,
financial goals, virtual funds, expected-income earmarks, and phased projects with
baseline/current/expected/actual cost and funding reconciliation, and statement-reconciled
mortgages with payroll-aware payoff scenarios, and a unified projection engine with
committed/planned trajectories, live portfolio scenarios, and seeded scenario-family
decision planning with uncertainty bands, guardrails, immutable decisions, actual tracking,
and reviewed CSV statement import with exact account reconciliation.
Projections and simulations remain read-only.

## Quick start

```text
npm ci
cp .env.example .env
# Edit .env and replace its placeholder secrets.
docker compose up -d postgres
npm run db:migrate
npm run user:create -- --email owner@example.com
npm run dev
```

Open `http://127.0.0.1:3000` unless `APP_ORIGIN` was changed.

See [operations](docs/operations.md) for testing, Docker, TrueNAS, backups,
password recovery, health checks, and security notes. The implementation
references are the [Phase 0 plan](docs/phase-0-implementation-plan.md) and
[Phase 1 plan](docs/phase-1-implementation-plan.md), plus the
[Phase 2 plan](docs/phase-2-implementation-plan.md), and
[Phase 3 plan](docs/phase-3-implementation-plan.md), and
[Phase 4 plan](docs/phase-4-implementation-plan.md), and
[Phase 5 plan](docs/phase-5-implementation-plan.md), and
[Phase 6 plan](docs/phase-6-implementation-plan.md), and
[Phase 7 plan](docs/phase-7-implementation-plan.md), and
[Phase 8 plan](docs/phase-8-implementation-plan.md).

## Statement import and reconciliation

- Reconcile checking, savings, and credit-card accounts using formal statement periods and
  exact opening/activity/closing equations.
- Map generic CSV files through reusable profiles. Uploaded raw files are discarded after
  bounded parsing; normalized immutable evidence and cryptographic hashes remain.
- Review every imported row before matching or posting. Resolve selected reviews atomically,
  pair compatible transfer rows, and keep categorization rules as explicit suggestions.
- Block close until all rows are resolved and the difference is zero. Reversing a linked
  transaction marks the affected statement chain broken for explicit repair.
