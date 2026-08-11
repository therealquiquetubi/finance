# Personal Finance Cockpit

## 1. Purpose

Build a self-hosted personal finance application that runs on TrueNAS and becomes the central place to understand, plan, and project personal finances.

The application should answer four different questions clearly:

1. **What happened?**  
   The ledger records real money movements.

2. **What did I intend to happen?**  
   Budgets define planned spending and saving.

3. **What do I want to happen?**  
   Goals, funds, projects, and mortgage strategies define desired outcomes.

4. **What is likely to happen?**  
   Projection tools estimate future balances, project completion dates, savings goals, mortgage payoff, and long-term outcomes based on actual behavior.

The application is intended to replace scattered spreadsheets, notes, mental arithmetic, and one-off financial calculations with one coherent system.

---

# 2. Primary Goals

## 2.1 Personal finance tracking

Track:

- Income
- Expenses
- Transfers
- Cash flow
- Account balances
- Credit cards and liabilities
- Savings
- Net worth
- Spending categories
- Recurring transactions

The system should avoid double-counting transfers and credit-card payments as expenses.

---

## 2.2 Monthly budgeting

Allow each month to have its own budget.

The user should be able to compare:

- Planned income vs actual income
- Planned expenses vs actual expenses
- Planned savings vs actual savings
- Category budgets vs actual category spending
- Expected month-end balance vs actual balance
- Savings rate

Budgets must not overwrite historical months.

---

## 2.3 Goals and sinking funds

Support financial goals such as:

- Trips
- Emergency fund
- Furniture
- Electronics
- Home improvements
- Large purchases
- Long-term savings
- Retirement

Each goal may have:

- Name
- Description
- Target amount
- Current allocated amount
- Target date
- Planned contribution
- Priority
- Status
- Linked account(s)
- Optional automatic contribution rules

The application must support **virtual funds**.

Example:

A savings account may contain MXN 50,000, but internally that money may be allocated as:

- Emergency fund: MXN 25,000
- Vacation: MXN 10,000
- Curtains: MXN 10,000
- Unallocated: MXN 5,000

The application should distinguish the real bank balance from how the user has assigned that money.

---

# 3. Project Planning and Tracking

Projects are financial objects with planning information.

Examples:

- Living room renovation
- Office renovation
- Bedroom redesign
- NAS upgrades
- Future home improvements

A project may contain:

- Name
- Description
- Status
- Original budget
- Current estimated total
- Funding target
- Current funding
- Start date
- Target completion date
- Actual completion date
- Notes

Projects may have:

### Phases

Examples:

- Planning
- Materials
- Construction
- Furniture
- Decoration

### Tasks

Tasks should support:

- Name
- Status
- Expected cost
- Actual cost
- Due date
- Notes

### Planned expenses

Examples:

- Contractor: MXN 17,650
- Curtains: MXN 15,000
- Furniture: MXN 13,000
- Paint: MXN 1,640

### Actual expenses

Actual project expenses should link to real ledger transactions.

The application must avoid entering the same expense twice.

A transaction should be able to reference:

- Category
- Project
- Project item or task

This allows the system to calculate:

- Original budget
- Current estimate
- Actual spending
- Remaining estimated cost
- Budget variance
- Percentage complete
- Funding progress

---

# 4. Mortgage Module

The application needs a dedicated mortgage module rather than treating the mortgage as only a recurring expense.

The mortgage model must support the Infonavit-style cash flow where mortgage reduction can come from more than one source.

At minimum, model:

1. **Payroll deduction**
   - Amount deducted from the user's pay.
   - Frequency may be biweekly or configurable.

2. **Employer contribution**
   - Contribution made by the employer.
   - Applied separately from the employee payroll deduction.
   - Must be represented explicitly because it affects principal reduction even though it does not appear as spendable income in the user's bank account.

3. **Interest**
   - Annual interest rate.
   - Configurable interest calculation rules.
   - Interest portion and principal portion must be distinguishable.

4. **Voluntary extra payments**
   - One-time payments.
   - Recurring additional principal payments.
   - Scenario-based extra payments.

5. **Mortgage balance**
   - Original principal
   - Current principal
   - Accrued interest where applicable
   - Historical payments
   - Principal paid
   - Interest paid

6. **Mortgage projection**
   - Expected payoff date
   - Remaining number of payments
   - Expected future interest
   - Expected total remaining cost
   - Estimated lifetime interest
   - Estimated total amount paid over the life of the loan

The application should answer:

> How much will this house really cost me if I continue with the current payment behavior?

and:

> How much time and interest would I save if I contribute an additional amount every year?

---

## 4.1 Mortgage payment representation

Mortgage-related money movements should be represented separately from normal expenses where necessary.

Conceptually, a payment can contain:

```text
Mortgage payment
├── employee payroll deduction
├── employer contribution
├── voluntary contribution
├── interest charged
└── principal reduction
```

The exact implementation should preserve the ability to audit how the mortgage balance changed.

---

## 4.2 Mortgage scenarios

Support scenarios such as:

- Current behavior
- No voluntary contributions
- MXN X extra per month
- MXN X extra per year
- Lump-sum payment
- Increased biweekly contribution

For every scenario calculate:

- Payoff date
- Months or years saved
- Total interest paid
- Interest saved
- Total cash paid by the user
- Total employer contribution
- Total principal reduction
- Remaining balance over time

Graphs should make scenarios easy to compare.

---

# 5. Projection Engine

The projection engine is a major feature of the application.

It should support two kinds of projections.

## 5.1 Planned projection

Uses explicitly configured future behavior.

Examples:

- Save MXN 3,000 every paycheck.
- Put MXN 2,000/month into the trip fund.
- Pay MXN 50,000 extra toward the mortgage every December.

This answers:

> If I follow the plan, when will I reach the goal?

---

## 5.2 Behavioral projection

Uses actual historical behavior.

Examples:

- Average monthly spending over the last 3, 6, or 12 months.
- Average monthly savings.
- Average contribution to a specific goal.
- Typical discretionary spending.
- Real project spending velocity.

This answers:

> At the rate I am actually going, when am I likely to reach the goal?

The system should clearly distinguish planned values from observed behavior.

---

# 6. Scenario Planning

Allow temporary financial scenarios without modifying real financial data.

Examples:

- What if I buy a MXN 45,000 TV today?
- What if I save MXN 8,000/month instead of MXN 5,000?
- What if I postpone a house project by three months?
- What if I make a MXN 80,000 mortgage payment this year?
- What if my monthly expenses increase by 10%?
- What if I receive a bonus?

Scenario output may include:

- Future cash balance
- Goal dates
- Emergency-fund impact
- Mortgage payoff impact
- Project completion impact
- Savings impact
- Net-worth projection

Scenarios are planning tools and must never silently modify real ledger records.

---

# 7. Dashboard

The dashboard should provide useful information immediately without becoming visually noisy.

Suggested sections:

## Financial overview

- Net worth
- Cash available
- Current liabilities
- This month's income
- This month's spending
- This month's savings
- Savings rate

## Goals

For each active goal:

- Current amount
- Target
- Progress %
- Planned completion date
- Behavioral completion estimate

## Projects

For each active project:

- Budget
- Actual spending
- Remaining estimate
- Funding status
- Budget variance

## Mortgage

- Current principal
- Principal paid
- Interest paid
- Current estimated payoff date
- Expected remaining interest
- Next contribution
- Difference between current behavior and selected payoff strategy

---

# 8. Useful Graphs

Only add graphs that answer meaningful questions.

## Financial graphs

- Net worth over time
- Monthly income vs expenses
- Monthly savings
- Savings rate
- Spending by category
- Account balances over time

## Goal graphs

- Goal balance over time
- Planned vs actual contributions
- Expected goal completion trajectory

## Project graphs

- Planned vs actual spending
- Project cumulative spending
- Budget variance over time

## Mortgage graphs

- Principal balance over time
- Principal vs interest paid
- Baseline payoff vs accelerated payoff
- Cumulative interest
- Mortgage balance by scenario

---

# 9. Architecture

## 9.1 Development constraint

Development should be lightweight.

The application should **not require TypeScript** and should avoid a frontend compilation/build cycle during normal development.

The preferred workflow is:

```text
edit JavaScript / HTML / CSS
        ↓
save
        ↓
server reload or browser refresh
        ↓
continue
```

Production may have a Docker image build step. Normal day-to-day development should not require manually rebuilding the application.

---

## 9.2 Proposed stack

### Backend

**Node.js using plain JavaScript**

Recommended framework:

**Fastify**

Reasons:

- Lightweight
- Fast
- Good plugin ecosystem
- Straightforward routing
- Good schema support
- Works naturally with normal JavaScript
- No required compilation

Express is acceptable if simplicity or familiarity becomes more important.

---

### Frontend

Use **server-rendered HTML** rather than a large SPA framework initially.

Recommended:

- Nunjucks or EJS templates
- HTMX
- Alpine.js where lightweight client-side state is useful
- Standard CSS or a lightweight CSS framework
- Chart.js or ECharts for graphs

This provides interactive interfaces without maintaining a separate React build system.

HTMX can handle operations such as:

- Add transaction
- Edit transaction
- Filter transactions
- Update budget
- Recalculate goal projection
- Change mortgage scenario
- Update project items
- Paginate tables

without turning the application into a full client-side SPA.

---

## 9.3 Styling

The application should feel modern, calm, and dense enough for financial work.

Priorities:

- Excellent desktop layout
- Responsive tablet/mobile support
- Dark mode eventually
- Clear typography
- Strong hierarchy
- Minimal visual noise
- Fast page loads

Avoid introducing a heavy build tool solely for styling.

If a CSS library is used, prefer one that does not require compilation during development.

---

## 9.4 Database

Use:

**PostgreSQL**

PostgreSQL stores:

- Accounts
- Ledger entries
- Transactions
- Categories
- Budgets
- Goals
- Fund allocations
- Projects
- Mortgage history
- Projection settings
- Snapshots

---

## 9.5 Database access

Prefer a lightweight JavaScript-native database layer.

Candidates:

- `postgres`
- `pg`
- Knex
- Drizzle in JavaScript mode

Avoid introducing TypeScript as a requirement.

Initial preference:

**`postgres` or `pg` + explicit SQL**

Reason:

Financial calculations benefit from transparent database behavior.

Migrations should be SQL files stored in the repository.

Example:

```text
db/
├── migrations/
│   ├── 001_accounts.sql
│   ├── 002_ledger.sql
│   └── 003_categories.sql
│
├── queries/
└── seed/
```

---

# 10. Ledger Model

Financial correctness is more important than convenience.

Use a simplified double-entry model.

Core concepts:

```text
Transaction
    │
    ├── Ledger entry
    │      ├── Account
    │      └── Amount
    │
    ├── Category
    ├── Project
    └── Notes
```

Example purchase using a credit card:

```text
Home Improvement Expense  +1,200
Credit Card Liability     +1,200
```

Later credit-card payment:

```text
Checking Account           -1,200
Credit Card Liability      -1,200
```

The payment must not create another expense.

Transfers between savings and checking are also not expenses.

---

# 11. Core Domain Entities

The expected domain will include entities similar to:

```text
users

accounts
transactions
ledger_entries

categories
merchants

recurring_transactions

budgets
budget_items

funds
fund_allocations

financial_goals

projects
project_phases
project_items
project_expenses

mortgages
mortgage_payments
mortgage_rate_periods
mortgage_scenarios

projection_scenarios

monthly_snapshots
```

Exact table design should be handled incrementally as each phase is implemented.

Do not create every table in Phase 1.

---

# 12. Authentication

Finance data requires authentication even if the application primarily runs on the local network.

Initial implementation:

- Username/email
- Password hash
- Secure session cookie
- Logout
- Session expiration

Do not require Google, Apple, or another external identity provider.

Future possibility:

```text
Household
├── Personal accounts
├── Shared accounts
├── Shared projects
└── Shared goals
```

Multi-user household features are not required for V1.

---

# 13. Deployment

## 13.1 Docker

The application must be containerized.

Initial Docker services:

```text
finance-web
finance-postgres
```

Optional later services:

```text
finance-worker
finance-redis
```

Do not add additional services until they solve a real problem.

---

## 13.2 TrueNAS

Production will run on the NAS.

Expected persistence layout:

```text
/mnt/tank/apps/finance/
├── postgres/
└── app-data/

/mnt/tank/backups/finance/
└── database/
```

The actual dataset paths should be configurable.

---

## 13.3 Remote access

Prefer access through the private network / Tailscale.

Do not expose the finance application or PostgreSQL directly to the public internet.

PostgreSQL should only be reachable from the application container/network unless administrative access is explicitly required.

---

# 14. Backups

Financial data must be easy to restore.

Minimum backup strategy:

- Scheduled PostgreSQL dump
- Store backups in a NAS backup dataset
- Retain several historical backups
- Document restore procedure
- Test restore periodically

A backup that has never been restored should not be assumed to work.

---

# 15. Import Strategy

Do not integrate directly with banks in the first versions.

## Initial

Manual transaction entry.

## Later

CSV import:

```text
Upload CSV
    ↓
Map columns
    ↓
Preview transactions
    ↓
Detect duplicates
    ↓
Apply categorization rules
    ↓
Review
    ↓
Import
```

The import system should eventually remember rules such as:

```text
CFE SUMINISTRADOR
→ Utilities / Electricity

UBER
→ Transport / Rideshare
```

Bank APIs may be investigated later only if they provide enough benefit to justify the complexity.

---

# 16. Development Principles

## 16.1 Build vertically

Each phase should produce usable functionality.

Do not spend several weeks building infrastructure before a user-facing feature exists.

---

## 16.2 Prefer boring technology

This is a personal finance application.

Correctness, maintainability, and backups are more valuable than fashionable architecture.

---

## 16.3 Financial calculations must be testable

Calculations such as:

- Account balance
- Project totals
- Goal projections
- Savings rates
- Mortgage amortization
- Interest
- Payoff date

must exist as isolated functions/modules with automated tests.

---

## 16.4 Separate facts from projections

Real transactions must never be mixed with projected transactions.

Use explicit concepts such as:

```text
actual
planned
projected
scenario
```

The UI must indicate which type is being displayed.

---

## 16.5 Preserve history

Do not overwrite historical financial information simply because a plan changes.

Example:

Changing September's food budget must not modify August's recorded budget.

---

## 16.6 Auditability

For important calculations, it should be possible to determine:

- Where a value came from
- Which transactions contributed
- Which projection assumptions were used
- Why a balance changed

---

# 17. Suggested Repository Layout

```text
finance/
├── src/
│   ├── app.js
│   ├── server.js
│   │
│   ├── modules/
│   │   ├── auth/
│   │   ├── accounts/
│   │   ├── ledger/
│   │   ├── categories/
│   │   ├── budgets/
│   │   ├── funds/
│   │   ├── goals/
│   │   ├── projects/
│   │   ├── mortgage/
│   │   ├── recurring/
│   │   └── projections/
│   │
│   ├── db/
│   │   ├── migrations/
│   │   ├── queries/
│   │   └── seed/
│   │
│   ├── views/
│   │   ├── layouts/
│   │   ├── partials/
│   │   └── pages/
│   │
│   ├── public/
│   │   ├── css/
│   │   ├── js/
│   │   └── images/
│   │
│   └── lib/
│
├── tests/
├── docker/
├── scripts/
├── compose.yaml
├── Dockerfile
├── package.json
└── README.md
```

Keep modules domain-oriented rather than splitting everything globally into controllers/services/repositories.

---

# 18. Implementation Phases

Each phase should be implemented separately.

Codex should not attempt to build the whole application in one pass.

---

## Phase 0 — Foundation

### Goals

Create the smallest deployable application.

### Deliverables

- Node.js JavaScript project
- Fastify server
- HTML template engine
- HTMX available
- PostgreSQL connection
- SQL migration runner
- Dockerfile
- Docker Compose
- Health endpoint
- Basic application layout
- Authentication skeleton
- Environment variable configuration
- Development startup command
- Production startup command

### Development requirement

Normal development must not require a manual compilation/build step.

### Definition of done

The user can:

1. Run PostgreSQL.
2. Run the application.
3. Open the web UI.
4. Log in.
5. See an empty dashboard.
6. Start the same application using Docker Compose.

---

## Phase 1 — Accounts and Ledger

### Features

- Create/edit/archive accounts
- Account types
- Opening balances
- Create transaction
- Edit transaction
- Delete/reverse transaction
- Transfers
- Categories
- Transaction notes
- Account transaction history
- Current account balances

### Views

- Dashboard
- Accounts
- Account detail
- Transactions
- Categories

### Tests

- Account balance calculation
- Transfer behavior
- Credit card payment behavior
- Expense calculation
- Income calculation

### Definition of done

The application can be used as the primary record of real money movements.

---

## Phase 2 — Monthly Budgets and Recurring Transactions

### Features

- Monthly budget
- Budget categories
- Planned income
- Planned expenses
- Planned savings
- Recurring transactions
- Expected future transactions
- Monthly cash flow
- Savings rate
- Budget vs actual

### Graphs

- Monthly income vs spending
- Category spending
- Savings rate

### Definition of done

The application can explain where money went during a month and whether behavior matched the plan.

---

## Phase 3 — Goals and Funds

### Features

- Create financial goal
- Target amount
- Target date
- Planned contribution
- Virtual fund allocation
- Goal contributions
- Goal progress
- Planned ETA
- Behavioral ETA

### Graphs

- Goal progress
- Contribution history
- Projected completion

### Definition of done

The application can answer:

> When am I likely to reach this savings goal?

---

## Phase 4 — Projects

### Features

- Create project
- Original budget
- Current estimate
- Project phases
- Tasks
- Planned expenses
- Actual expense links
- Project funding
- Budget variance
- Project notes

### Graphs

- Planned vs actual project spending
- Cumulative project cost
- Funding progress

### Definition of done

A complete house project can be planned, funded, paid, and reviewed inside the application without duplicating transaction data.

---

## Phase 5 — Mortgage

### Features

- Mortgage configuration
- Original principal
- Current balance
- Interest rate
- Start date
- Term
- Payroll deduction
- Employer contribution
- Extra principal payments
- Historical mortgage payments
- Interest/principal split
- Mortgage amortization schedule

### Calculations

- Current payoff estimate
- Total expected user payments
- Total expected employer contributions
- Total expected interest
- Total expected cost
- Remaining interest
- Principal reduction

### Scenarios

- Baseline
- Monthly extra payment
- Annual extra payment
- Lump sum
- Custom strategy

### Graphs

- Principal over time
- Interest vs principal
- Baseline vs accelerated payoff
- Cumulative interest

### Definition of done

The application can explain the real cost and expected payoff timeline of the mortgage using the configured Infonavit-style payment behavior.

---

## Phase 6 — Projection Engine

### Features

- Historical monthly averages
- Behavioral savings rate
- Rolling averages
- Projected free cash flow
- Goal projection
- Project funding projection
- Cash-balance projection
- Configurable projection horizon

### Definition of done

The application can distinguish:

```text
planned outcome
vs
likely outcome based on recent behavior
```

---

## Phase 7 — Scenario Planning

### Features

- Temporary scenario
- Large purchase
- Income change
- Expense change
- Savings change
- Goal contribution change
- Mortgage contribution change
- Project timing change

### Outputs

- Cash impact
- Goal impact
- Mortgage impact
- Project impact
- Net-worth impact

### Definition of done

The user can experiment with financial decisions without affecting real records.

---

## Phase 8 — Import and Automation

### Features

- CSV import
- Column mapping
- Preview
- Duplicate detection
- Categorization rules
- Merchant normalization
- Import history

### Optional later additions

- Scheduled transactions
- Notifications
- Bank-data integration
- Automatic backups
- Monthly snapshots

---

# 19. Codex Working Rules

When Codex works on this project:

1. Work on **one phase or one issue at a time**.
2. Do not implement future-phase features unless needed by the current phase.
3. Avoid TypeScript.
4. Avoid introducing a frontend build pipeline unless explicitly approved.
5. Prefer plain JavaScript.
6. Prefer server-rendered HTML + HTMX for ordinary CRUD interactions.
7. Prefer PostgreSQL and explicit SQL.
8. Add automated tests for financial calculations.
9. Keep migrations small and incremental.
10. Never silently change historical financial data.
11. Never mix projected data with real ledger data.
12. Keep the application runnable after every completed task.
13. Update documentation when architectural decisions change.
14. Avoid unnecessary services, queues, caches, or abstractions.
15. Optimize for maintainability on a self-hosted NAS.

---

# 20. Initial Product Boundary

The first useful version does **not** need:

- Direct bank integrations
- Native mobile apps
- Kubernetes
- Microservices
- Redis
- Message queues
- AI features
- Multi-currency accounting
- Complex tax accounting
- Investment brokerage integrations
- Household multi-user collaboration

These can be evaluated later.

---

# 21. Long-Term Vision

The application should eventually provide a compact answer to:

> What is my financial situation today?

> Where did my money go?

> What is already committed?

> How much can I safely spend?

> When can I afford this project?

> When will I reach this savings goal?

> How much will my mortgage really cost?

> What happens if I contribute more to the mortgage?

> What happens to everything else if I make this purchase?

The final goal is not merely financial bookkeeping.

It is a **personal decision-support system built from the user's actual financial behavior**.
