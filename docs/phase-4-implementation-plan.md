# Phase 4 implementation plan

Phase 4 adds project planning and project-cost reconciliation while preserving the
separation between planned, expected, actual, and funded money. It keeps the existing
plain JavaScript, Fastify, Nunjucks, HTMX, explicit PostgreSQL, and two-container
architecture. There is no project scheduler, worker, queue, or new dependency.

## Project plans and baselines

Migration `010_projects.sql` adds projects, phases, weighted tasks, cost items, and an
append-only status history. Projects move manually through planning, active, paused,
completed, canceled, and archived states. Activation requires every non-canceled cost
item to have an estimate, snapshots the original budget and each item’s estimate and
planned date, and makes that baseline immutable. Later estimate and timeline changes
remain visible as the current plan. Cost items added after activation have a zero
baseline, so scope growth is explicit.

Each project either reuses one active goal fund or creates a dedicated fund. A fund can
belong to only one nonarchived project. Archiving requires completion or cancellation,
zero future expected project allocations, and a zero dedicated-fund balance. A shared
goal fund remains a goal fund; a dedicated fund is archived with its project.

Project progress is the completed share of non-canceled task weights. Project cost
reports show original baseline, current estimate, unresolved expected expenses, actual
posted expenses, remaining estimate, and estimate/actual variances. Overspending is
reported and never blocks a valid ledger transaction.

## Expected and actual cost allocation

Migration `011_project_allocations.sql` adds append-only allocation events and entries for
scheduled expense occurrences and actual expense transaction roots. Exact centavo
amounts can be distributed across multiple projects and cost items, with an unplanned
project bucket. Database constraints validate ownership, nonnegative running balances,
and aggregate limits against the scheduled or effective actual expense.

Transaction creation and correction forms can assign an expense directly to projects.
Allocations follow a transaction’s effective replacement. A later correction or reversal
is never blocked; instead the project report identifies allocations that need explicit
reconciliation. Scheduled project allocations remain expected until the occurrence is
posted or matched and the user explicitly converts them to actual allocation.

## Project funding and credit purchases

Project funding remains a virtual organization of real liquid cash. The default funding
need is the current estimate still unspent plus allocated credit-card costs whose payment
has not yet drawn the project fund. A project may override that target without changing
its cost estimate.

A fund draw is explicit and append-only. For a cash purchase, the payment and project
expense must be the same effective transaction. For a credit purchase, the selected
transfer must pay the liability account used by the project expense. The draw releases
the fund allocation from the real backing account and cannot exceed either its available
fund balance or the actual project allocation. Corrected or reversed linked payments are
shown for reconciliation rather than silently rewriting fund history.

## Routes and interface

Projects use `/projects`, `/projects/new`, `/projects/:id`, edit and status actions, and
nested phase, task, cost-item, expected-allocation, actual-allocation, and fund-draw
actions. All reads require authentication; every write uses existing origin, CSRF, and
user-ownership protections. Cross-user project resources return `404`.

Primary navigation and the dashboard show projects. Project detail includes exact tables
and dependency-free accessible CSS charts for phase comparisons and cumulative baseline,
current, and actual costs. Transaction detail and scheduled-occurrence review link back
to project allocations. Funds and account views identify project-backed funds.

## Verification and definition of done

Unit tests cover weighted progress, baseline/current/actual cost arithmetic, funding
targets, unpaid credit commitments, and cumulative series. PostgreSQL and HTTP tests
cover activation snapshots, immutable history, scheduled and actual allocation,
correction/reversal behavior, explicit draws, ownership, CSRF, transaction integration,
dashboard integration, and rendered reports. Operational verification covers clean
migrations, all prior-phase regression tests, Compose startup/health, and backup contents.

Phase 4 is complete when a user can plan a phased project, preserve its approved baseline,
track task progress and changing estimates, connect expected and actual expenses, reserve
and explicitly draw real cash (including delayed card payments), and see where scope,
cost, funding, or corrected ledger history needs attention.
