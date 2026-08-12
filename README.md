# Personal Finance Cockpit

A self-hosted personal finance application built as server-rendered HTML with
Fastify, Nunjucks, HTMX, and PostgreSQL.

Phase 6 includes the auditable balanced ledger plus independent monthly budgets,
one-time and recurring expected transactions, explicit occurrence reconciliation,
cash-flow forecasts, savings and variance reporting, accessible financial graphs,
financial goals, virtual funds, expected-income earmarks, and phased projects with
baseline/current/expected/actual cost and funding reconciliation, and statement-reconciled
mortgages with payroll-aware payoff scenarios, and a unified projection engine with
committed/planned trajectories and live portfolio scenarios. Projections remain read-only.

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
[Phase 6 plan](docs/phase-6-implementation-plan.md).
