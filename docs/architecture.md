# Architecture decisions

These decisions apply through Phase 8. Changes require an intentional documentation
update and, where relevant, a migration.

## Runtime and modules

- Use plain ESM JavaScript on Node.js 24 LTS and Fastify 5.
- Keep modules domain-oriented. Budgets, scheduled expectations, financial goals, and
  virtual funds remain alongside accounts, categories, ledger, and transactions.
- Build the Fastify instance separately from the listening process so tests do
  not require a TCP port.
- Keep the web process stateless except for its PostgreSQL connection pool.

## User interface

- Render HTML on the server with Nunjucks and automatic escaping.
- Serve HTMX 2.0.10 locally from its installed distribution. Do not expose the
  rest of `node_modules`.
- Use vanilla CSS. There is no TypeScript, transpiler, SPA framework, or frontend
  build step.
- Full pages are the default response. Transaction filters and pagination may
  return server-rendered partials to HTMX. Split-row behavior uses a small local
  browser script and no compilation.

## Persistence and migrations

- Use PostgreSQL and explicit parameterized SQL through `pg`.
- Do not introduce an ORM or design tables for later product phases early.
- SQL migration files are forward-only, ordered, checksum-verified, transactional,
  and immutable after application.
- Migrations are an explicit deployment command. The web process verifies schema
  state and refuses to start with pending or altered migrations.
- Store timestamps as `timestamptz` and financial dates as `date`. Determine
  current dates and month boundaries in the validated `APP_TIMEZONE`.

## Ledger and money

- Use a balanced, debit-positive/credit-negative journal with hidden internal
  ledger accounts. Every posted transaction has at least two nonzero entries
  whose sum is zero.
- Store MXN as integer centavos in PostgreSQL `bigint` and JavaScript `BigInt`.
  Never use floating point for financial calculation.
- Derive balances, income, and expense directly from ledger entries. Do not
  store cached account balances.
- Posted transactions and entries are immutable. Correction creates an exact
  linked reversal and a new replacement; deletion means reversal only.
- Opening balances use one hidden equity account per user. Transfers, including
  credit-card payments, contain account entries only and do not create income
  or expense.
- Enforce ownership through user-scoped composite foreign keys as well as
  user-scoped repository queries.
- Accounts and categories may be archived without deleting history. Cross-class
  account type changes and category kind changes are allowed only before use.
- V1 currency is fixed to MXN. Multi-currency behavior is not implied by the
  presence of a currency code column.

## Plans, expectations, and forecasts

- Keep actual ledger entries, monthly plans, and unresolved scheduled expectations in
  separate tables and calculations. Scheduled occurrences never post automatically.
- Treat budget months as independent snapshots. Lock a plan after the application
  timezone advances, while continuing to derive actuals from corrected ledger history.
- Store scheduled rules as immutable effective-dated versions and resolution events as
  append-only actions. Generate occurrences as a pure bounded request-time calculation.
- Forecast active checking, savings, and cash accounts only. Keep transfers neutral to
  income, expense, and savings while applying their account effects to cash projections.
- Render charts with server HTML and CSS accompanied by exact tables. Do not convert
  financial totals to floating point.

## Goals and virtual funds

- A financial goal owns one generic virtual fund. Fund allocation events and entries are
  append-only organizational records, never ledger transactions or account reservations.
- Back funds only with checking, savings, and cash accounts. Enforce available cash when
  adding an allocation, but never block later ledger spending; report any resulting
  allocation shortfall for explicit user repair.
- Support allocate, release, fund-to-fund move, and backing-account rebalance events.
  Backdating cannot predate the fund or create a negative historical fund/account balance.
- Goal state is manual. Meeting the target shows a funded marker but does not silently
  complete the goal. Planned contributions are projections, not scheduled transactions.
- Behavioral ETA uses exact net contribution history over a selectable 3, 6, or 12
  calendar-month window. Both planned and behavioral projections include unresolved
  expected-income earmarks and stop at a bounded ten-year horizon.
- Earmark only scheduled income. Store reusable percentage templates and occurrence
  overrides immutably. Applying a received occurrence uses the actual posted/matched
  amount and requires explicit review; corrections and reversals only raise reconciliation
  state and never rewrite fund allocation history.

## Projects

- Keep project plan, expected scheduled cost, actual ledger cost, and virtual funding as
  separate facts joined by append-only allocation records.
- A project has ordered phases, weighted tasks, and phase- or task-level cost items. Task
  completion progress excludes canceled work and uses exact integer basis points.
- Activating a project snapshots an immutable original estimate and timeline. Subsequent
  edits form the current estimate; new scope after activation has a zero baseline.
- One nonarchived project uses one fund, either shared with an active goal or dedicated.
  Fund balances remain virtual annotations over real liquid account cash.
- Link expected expense occurrences and effective actual expense roots by exact centavos.
  Corrections and reversals remain valid ledger operations and raise reconciliation flags.
- Draw project funds only through an explicit append-only release linked to the cash
  expense or to a transfer paying the liability account used for a credit purchase.
- Render phase and cumulative project charts with accessible HTML/CSS plus exact tables.

## Mortgages

- Keep mortgages as a statement-reconciled subledger, separate from ledger accounts.
  Include active reconciled principal, accrued interest, and fees as explicit net-worth
  liabilities; warn operators not to represent the same debt as a ledger account.
- Treat effective statement periods as actual and immutable. Corrections append a
  replacement for the same period. Enforce principal, interest, fee, payment, and
  unapplied-balance equations in PostgreSQL.
- Link mortgage contributions to expense or transfer transaction roots for audit only.
  Follow effective corrections and expose reversals or link excess for reconciliation;
  never post a mortgage projection or statement into the ledger automatically.
- Store interest and baseline contribution rules as immutable effective-dated versions.
  Payroll deductions can accumulate to monthly or bimonthly application dates; employer
  contributions can be fixed or salary-based.
- Calculate payoff forecasts on request for at most 600 months. Saved scenarios affect
  projections only. Keep all money as `BigInt` centavos and render accessible CSS graphs
  with exact tables.

## Portfolio projections

- Calculate portfolio projections on request from current effective ledger balances,
  unresolved scheduled occurrences, budget plans, virtual funds, project costs, and
  reconciled mortgage state. Projection results are never stored as financial facts.
- Keep a committed trajectory distinct from the complete planned trajectory. Prevent
  duplicate budget activity by subtracting actual and categorized scheduled amounts
  before generating a monthly residual.
- Carry the latest explicit budget into otherwise empty future months for projection
  only. Apply configured income and expense growth once each January using exact
  centavo and basis-point arithmetic.
- Require project costs to be classified as budget-covered, separate, or excluded.
  Omit and flag unclassified or undated costs instead of guessing.
- Give mortgage rules explicit projection cash-source mappings. Payroll-withheld and
  employer-funded payments change debt without reducing tracked cash; linked scheduled
  payments reuse their existing account effect.
- Treat saved portfolio scenarios as live overlays over current facts. They may change
  assumptions or add hypothetical events but never edit referenced plans or post money.
- Support 12-, 36-, 60-, and 120-month portfolio runs, baseline plus three scenarios,
  and at most 25,000 normalized events. Keep the mortgage-only payoff horizon at 600 months.

## Scenario planning

- Keep standalone projection scenarios as deterministic live overlays. A scenario family is
  a separate decision case whose draft revision composes shared, decision, and chance-outcome
  layers over the same projection sources.
- Assign probability only to mutually exclusive chance outcomes, never to controllable choices.
  Correlate typed triangular inputs through named risk factors and a reproducible stored seed.
- Evaluate guardrails as pass probabilities and preferences against fixed unacceptable/ideal
  thresholds. Preserve exact basis-point weights and `BigInt` centavo aggregates.
- Make locked decision revisions and snapshots immutable. Store aggregate percentile bands and
  a hashed input manifest, not individual simulation trajectories or cached financial facts.
- Use one activation record for either a standalone deterministic scenario or a locked decision.
  Revisions rebase on current facts; locked decisions do not.
- Run simulations and actual tracking only on request. They never post transactions, allocate
  funds, change budgets, or require a background service.

## Statement evidence and reconciliation

Statement imports are an evidence subsystem, not another ledger. A streamed multipart
upload is bounded before normalization; the raw bytes are hashed and discarded. Profiles
define deterministic CSV-to-row normalization, including the account-class sign conversion.
Normalized row evidence and resolution actions link to, but never mutate, posted journals.

Statements form a per-account chronological chain. Exact balances are calculated from
`bigint` row effects at request time. Closed evidence is database-locked, and reversal of a
linked transaction invalidates the affected closed chain. This deliberately favors visible,
repairable inconsistency over rewriting an audit history.

Categorization rules are literal, user-authored suggestions. The application has no opaque
classifier and does not train from decisions. Statement import uses the existing journal
preparation and posting services so account/category ownership, split totals, balanced
entries, and transaction immutability retain one implementation.

## Authentication

- Provision users administratively with an interactive CLI; no registration page.
- Use email as the normalized Phase 0 login identifier.
- Hash passwords with Argon2id using 19 MiB memory, two iterations, one lane, and
  a 32-byte hash.
- Use opaque random session tokens, storing only SHA-256 token hashes in PostgreSQL.
- Do not use JWTs or process-memory session storage.
- Use fixed 12-hour sessions, explicit logout revocation, CSRF tokens, origin
  checks, security headers, and single-process login rate limiting.
- Private HTTP is suitable only for development. Before real finance data is
  stored, production requires HTTPS, `Secure` cookies, and a matching origin.

## Deployment

- Run exactly one application service and one PostgreSQL service.
- Publish only the application port, bound to a private interface.
- Use an immutable non-root application image and persistent PostgreSQL storage.
- Default development Compose uses a named volume; TrueNAS uses a configurable
  dataset bind mount.
- Do not add Redis, workers, queues, caches, or application-data volumes without a
  demonstrated later-phase requirement.
- Database dumps are initiated from the host with PostgreSQL tooling already in
  the database container and stored outside the database data path. Restore
  drills are part of production readiness; backups do not add a service.
