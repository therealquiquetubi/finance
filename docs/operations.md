# Operations through Phase 8

## Local development

Requirements: Node.js 24, npm, and either Docker Compose or Podman with podman-compose.

1. Copy `.env.example` to `.env`.
2. Replace `POSTGRES_PASSWORD`, both matching database URLs, and `COOKIE_SECRET`.
   Generate the cookie secret with `openssl rand -base64 32`.
3. Start PostgreSQL: `docker compose up -d postgres`.
4. Apply migrations: `npm run db:migrate`.
5. Create the owner: `npm run user:create -- --email owner@example.com`.
6. Start the watched server: `npm run dev`.
7. Open the configured `APP_ORIGIN`.

Set `APP_TIMEZONE` to the IANA timezone used for financial dates. The application
stores money as MXN centavos and does not support multi-currency accounts.

Phase 8 does not add a scheduler. Visiting budget, dashboard, scheduled, goal, project, mortgage, projection, scenario-planning, and import pages
generates bounded expected occurrences from stored rules; operators do not run a worker.
Portfolio projections use at most 120 months, three comparison scenarios, and 25,000
normalized events per request. Mortgage-only payoff projections remain bounded to 600 months.
Scenario planning uses 250–5,000 seeded runs, up to five selected decisions, and rejects
evaluations above 600,000 branch-month runs. Draft results are not persisted; locked decisions
store aggregate bands and their input manifest only.

JavaScript changes restart Node automatically. Nunjucks and CSS changes require
only a browser refresh. There is no compilation or application image rebuild in
the normal loop.

## Tests

- `npm test` runs database-independent unit and HTTP tests.
- `npm run test:integration` runs only PostgreSQL-backed tests.
- Integration tests create a randomly named schema and remove only that schema.
  Use a disposable development PostgreSQL database role that can create schemas.
- `npm run test:coverage` prints Node's native coverage report.
- `npm run test:all` runs both groups.
- Phase 3 integration coverage additionally includes virtual allocation limits and moves,
  immutable funding templates, expected-income projection, actual-receipt application,
  correction/reversal reconciliation, ownership, CSRF, and authenticated goal workflows.
- Phase 4 coverage adds immutable project baselines, phased estimates, scheduled and actual
  cost allocation, transaction correction/reversal reconciliation, project fund draws,
  credit-payment validation, ownership, CSRF, and authenticated project reports.
- Phase 5 coverage adds immutable mortgage contract/rule history, statement balance
  equations and corrections, payroll-aware payoff calculations, transaction-link
  reconciliation, saved scenarios, dashboard liabilities, ownership, CSRF, and
  authenticated mortgage reports.
- Phase 6 coverage adds exact budget carry/growth, committed/planned separation,
  cash-constrained virtual allocations, project-cost classification, mortgage cash-source
  semantics, live portfolio scenarios, generation bounds, ownership, CSRF, accessible
  comparison reports, and confirmation that projections never write financial history.
- Phase 7 coverage adds seeded triangular sampling, correlated risk factors, chance-outcome
  totals, guardrail and scorecard arithmetic, immutable decisions and revisions, exclusive
  activation, actual-range tracking, and confirmation that simulations never write ledger facts.
- Phase 8 coverage adds bounded CSV parsing, encoding/date/money normalization, deterministic
  hashes, immutable evidence, cross-user constraints, duplicate detection, atomic row
  resolution, exact-balance close, multipart CSRF/origin enforcement, and reversal-driven
  broken reconciliation state.

## Default Docker deployment

The default Compose file keeps PostgreSQL in a Docker-managed volume and binds
the application to `127.0.0.1` unless configured otherwise.

```text
docker compose up -d postgres
docker compose run --rm web npm run db:migrate
docker compose run --rm web npm run user:create -- --email owner@example.com
docker compose up -d web
docker compose ps
```

The same commands work with `podman compose` on the supported Podman installation. The
absence of a separate `docker` executable does not block deployment.

On later deployments, run the migration command between pulling/building the new
image and restarting `web`. It is safe when no migrations are pending.

## TrueNAS deployment

Create `/mnt/tank/apps/finance/postgres` as a dataset and ensure its ACL permits
the PostgreSQL container user to write. Set:

- `POSTGRES_DATA_PATH=/mnt/tank/apps/finance/postgres`
- `POSTGRES_BACKUP_PATH=/mnt/tank/backups/finance` on a separate backup dataset
- `APP_BIND_ADDRESS` to the intended private LAN or Tailscale address
- `APP_ORIGIN` to the exact URL users open
- `DATABASE_URL_DOCKER` with host `postgres`

Then add both Compose files to every command:

```text
docker compose -f compose.yaml -f compose.truenas.yaml up -d postgres
docker compose -f compose.yaml -f compose.truenas.yaml run --rm web npm run db:migrate
docker compose -f compose.yaml -f compose.truenas.yaml run --rm web npm run user:create -- --email owner@example.com
docker compose -f compose.yaml -f compose.truenas.yaml up -d web
```

PostgreSQL port 5432 is never published. Do not expose the application through a
public router port forward.

## Password recovery

Run `npm run user:set-password -- --email owner@example.com`, or the same command
through `docker compose run --rm web`. A password change revokes all sessions.

## Health and troubleshooting

- `GET /health/live` confirms the web process is listening.
- `GET /health/ready` confirms the web process can query PostgreSQL.
- `docker compose ps` shows both container health states.
- The web process intentionally refuses to start when migrations are missing or
  an applied migration file was modified.

## Backups and restore drills

Persistent PostgreSQL storage and TrueNAS snapshots are not substitutes for a
logical database backup. Configure `POSTGRES_BACKUP_PATH` outside
`POSTGRES_DATA_PATH`, then run:

```text
npm run db:backup
```

The script creates a permission-restricted PostgreSQL custom-format dump and
validates its archive listing before publishing the final filename. It never
deletes an older backup. Schedule this command using a TrueNAS task and apply
retention and replication policies to the backup dataset.

Test a dump in a disposable database:

```text
npm run db:restore -- /mnt/tank/backups/finance/finance-TIMESTAMP.dump finance_restore_check
```

The restore command refuses an existing target unless `ALLOW_REPLACE_TARGET=1`.
It refuses the configured production database unless both
`ALLOW_PRODUCTION_RESTORE=1` and `CONFIRM_PRODUCTION_RESTORE` exactly name that
database. A production recovery must stop the web service first and be performed
only from a separately retained, verified backup.

The scripts normally target the Compose `postgres` service. For an operator-run
container outside Compose, set `POSTGRES_CONTAINER` and optionally
`CONTAINER_ENGINE`; this is also useful for isolated restore drills.

At least one restore drill must succeed before using the application as the sole
financial record. Record the last drill date in the NAS operating notes.

After a Phase 6 restore, also verify `funds`, `financial_goals`, allocation events and
entries, scheduled funding versions and occurrence overrides, and source transaction
links alongside the Phase 2 tables. Also verify `projects`, project phases/tasks/cost
items, project status history, scheduled and actual project allocation events, and project
fund draws with their ledger and fund-event links.
Also verify `mortgages`, mortgage rate/rule versions, statement replacement chains,
transaction link events, scenarios, and scenario components.
Also verify `projection_profiles`, project-cost projection settings, mortgage projection
sources, portfolio scenarios, and their typed adjustment records.
Also verify `statement_import_profiles`, account statement/version chains, import batches and
rows, row reviews/actions, reconciliation actions, and their ledger transaction links. Raw CSV
files are intentionally absent from both live storage and backups.

## Security

Private HTTP is for local development only. Before meaningful financial data is
stored, expose the application through an HTTPS endpoint, set
`COOKIE_SECURE=true`, set `APP_ORIGIN` to that exact origin, and scope
`TRUST_PROXY` to the trusted proxy. PostgreSQL remains unpublished.
