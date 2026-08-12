# Phase 8 — Statement Import and Account Reconciliation

Phase 8 adds reviewed CSV statement import and formal reconciliation for checking,
savings, and credit-card accounts. Imported evidence is never a ledger fact: every row
is normalized, reviewed, then explicitly matched, posted, transferred, marked duplicate,
or ignored with an audit record. A selected batch of reviewed rows resolves atomically.

## Data and trust boundaries

- `statement_import_profiles` stores reusable generic CSV mappings by asset or liability
  account class. UTF-8 and Windows-1252, comma/semicolon/tab delimiters, three date formats,
  signed or debit/credit amounts, and transaction/posting ledger dates are supported.
- Uploads are limited to 5 MiB, 10,000 rows, 100 columns, and 4 KiB per cell. The application
  stores a SHA-256 file hash, headers, immutable normalized fields, source-field evidence,
  and row fingerprints. It deliberately does not retain the raw file.
- Exact file hashes are rejected within a statement. External transaction IDs are unique
  per user/account. Fingerprints support review but never discard a row automatically.
- Statements have immutable effective versions containing period and opening/closing
  balances. Periods form a strict chronological chain and a new opening must equal the
  preceding closing balance.
- Review choices are mutable while open; resolution and reconciliation actions are
  append-only. Closed evidence is database-locked.

## Review and reconciliation

- Ledger match candidates require the same user, effective posted transaction, exact
  account effect, no existing statement link, and a date within seven days.
- New income and expense transactions reuse the existing category-split journal validation.
  Manual transfers reuse the existing balanced transfer builder. Compatible staged rows
  from another statement/account can be paired into one transfer.
- Reusable literal contains/prefix categorization rules make one-category suggestions only.
  They never post, learn, or change a review without user action.
- Statement reconciliation uses `opening + unique imported activity = closing`, all in
  exact `bigint` centavos. Every row must be resolved and the difference must be zero before
  close. Duplicate evidence is excluded from activity; an ignored bank row remains part of
  the statement activity.
- Reversing a transaction linked to a closed statement marks that statement and later
  closed statements for the account broken. Repair requires an explicit reopen and review.

## HTTP and operations

Authenticated routes under `/imports` manage statements, uploads, row review, profiles,
rules, atomic resolution, close, and reopen. Every write enforces the existing origin and
CSRF controls; ownership is reinforced with composite PostgreSQL foreign keys. Dashboard,
account, and transaction pages expose reconciliation status and evidence.

The only new dependency is pinned `@fastify/multipart@10.1.0`. There is no worker,
scheduler, queue, raw-upload volume, or additional container. Application version is 0.9.0.

Phase 8 is complete when statement evidence can be imported without silently changing the
ledger, reviewed and resolved safely, closed only at an exact balance, traced from ledger
transactions, and invalidated visibly after a linked correction or reversal.
