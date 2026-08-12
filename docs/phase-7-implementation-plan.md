# Phase 7 — Scenario Planning

Phase 7 turns the read-only Phase 6 projection engine into an auditable decision-planning
system. Scenario families contain live draft revisions with shared assumptions, decision
branches, and one optional level of probability-weighted chance outcomes. Drafts rebase on
current facts; decided revisions and their aggregate result snapshots are immutable.

## Uncertainty and evaluation

Request-time simulations use a stored seed, 250–5,000 runs, exact basis-point probabilities,
triangular low/expected/high inputs, optional event occurrence probabilities, and named risk
factors for understandable correlation. Financial totals remain `BigInt` centavos. Reports
show P10/P50/P90 cash, free cash, net worth, and debt bands alongside guardrail probabilities
and fixed-threshold weighted preferences. No score is presented as a universal winner.

The editor provides job-loss, bonus-delay, emergency-expense, inflation, and rate-increase
risk templates. Scheduled income uncertainty preserves existing goal-funding percentages:
when a bonus or PTU payment is reduced or missed, its contingent earmarks are reduced to the
same extent and never create virtual money.

## Decisions and tracking

Locking requires a reviewed scorecard, evaluated branch, and rationale. The snapshot stores
its source manifest, seed, aggregate bands, schema version, and SHA-256 payload hash, but not
individual runs. Reconsideration copies the model into a new numbered draft while retaining
all prior decisions. A unified activation record selects either a deterministic Phase 6
scenario or a locked Phase 7 decision.

Tracking recalculates current actuals from effective financial history and compares them with
the frozen range. Current-month comparisons are explicitly provisional. Ledger corrections
may change actual tracking but never rewrite the selected forecast.

## Limits and safety

Evaluation supports 12, 36, 60, or 120 months, up to five decisions and five outcomes per
decision, the existing 25,000 normalized-event limit, and a 600,000 month-run work limit.
Everything is server-rendered and on demand. Phase 7 adds no dependencies, worker, scheduler,
queue, cache, automatic posting, or third container.

Database and HTTP coverage verifies tree ownership, probability and weight totals, seeded
sampling, fixed scoring, immutable snapshots and revisions, exclusive activation, CSRF and
origin checks, accessible tables, and the invariant that planning never writes ledger facts.
