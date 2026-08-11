# Phase 0 — Foundation implementation plan

Status: approved for implementation on 2026-08-10.

This document is the durable implementation reference for Phase 0. The product
requirements in `personal-finance-cockpit-plan.md` remain the source of truth.
If this document and the product specification conflict, the product
specification wins.

## Recommended Phase 0 architecture

### Runtime and application shape

- Plain ECMAScript-module JavaScript on Node.js 24 LTS.
- Fastify 5 as the HTTP server.
- Nunjucks server-rendered pages through `@fastify/view`.
- HTMX served locally from its pinned npm package; no CDN or frontend build.
- Vanilla CSS served directly by Fastify.
- PostgreSQL 18 accessed through `pg` and explicit parameterized SQL.
- Database-backed opaque sessions and Argon2id password hashes.
- Forward-only SQL migrations run explicitly before application startup.
- One stateless application container and one PostgreSQL container.

```text
Browser
  ├── server-rendered Nunjucks pages
  ├── locally served HTMX
  └── ordinary HTML forms
          │
          ▼
Fastify process
  ├── security/static/view plugins
  ├── authentication and CSRF hooks
  ├── auth/dashboard/health routes
  └── pg connection pool
          │
          ▼
PostgreSQL
  ├── users
  ├── sessions
  └── schema_migrations
```

`src/app.js` constructs the Fastify instance without listening so tests can use
Fastify injection. `src/server.js` owns configuration, startup checks,
listening, signal handling, and pool shutdown.

### Project structure

```text
finance/
├── src/
│   ├── app.js
│   ├── server.js
│   ├── config.js
│   ├── db/
│   │   ├── pool.js
│   │   ├── migrate.js
│   │   ├── migration-state.js
│   │   └── migrations/001_foundation.sql
│   ├── modules/
│   │   ├── auth/
│   │   ├── dashboard/
│   │   └── health/
│   ├── views/
│   │   ├── layouts/
│   │   ├── pages/
│   │   └── partials/
│   └── public/css/
├── scripts/
├── tests/helpers/
├── docs/
├── compose.yaml
├── compose.truenas.yaml
├── Dockerfile
├── package.json
└── README.md
```

Future module directories and future financial tables are not created in this
phase.

### Exact dependencies

Runtime dependencies are saved exactly and locked in `package-lock.json`:

| Package | Version | Purpose |
| --- | ---: | --- |
| `fastify` | `5.10.0` | HTTP server, hooks, routing, logging, injection testing. |
| `@fastify/view` | `12.0.0` | Fastify template integration. |
| `nunjucks` | `3.2.4` | Layouts, pages, partials, automatic escaping. |
| `@fastify/static` | `10.1.2` | CSS and narrowly scoped HTMX distribution. |
| `htmx.org` | `2.0.10` | Local HTMX browser asset. |
| `@fastify/formbody` | `8.0.2` | URL-encoded HTML forms. |
| `@fastify/cookie` | `11.1.2` | Session and CSRF cookies. |
| `@fastify/helmet` | `13.1.0` | Browser security headers and CSP. |
| `@fastify/rate-limit` | `11.1.0` | Single-process login rate limiting. |
| `pg` | `8.22.0` | PostgreSQL pool and parameterized SQL. |
| `argon2` | `0.45.1` | Argon2id password hashing. |

There are initially no development dependencies. Node's test runner, assert
module, watch mode, and env-file support cover the Phase 0 needs. There is no
TypeScript, transpiler, SPA framework, frontend compiler, ORM, Redis, queue, or
worker.

### Interfaces and routes

| Route | Access | Result |
| --- | --- | --- |
| `GET /` | Conditional | Redirect to dashboard or login. |
| `GET /login` | Public | Render login form and pre-auth CSRF token. |
| `POST /login` | Public/rate-limited | Validate CSRF and credentials, create session. |
| `POST /logout` | Authenticated | Validate CSRF, revoke session, clear cookie. |
| `GET /dashboard` | Authenticated | Render empty Phase 0 dashboard. |
| `GET /health/live` | Public | Process liveness. |
| `GET /health/ready` | Public | Database-backed readiness. |
| `/assets/*` | Public | CSS and local HTMX. |

Nunjucks auto-escaping is required. Template caching is disabled in development
and enabled in production. Future HTMX handlers may return fragments after
checking `HX-Request`, but Phase 0 does not add later CRUD behavior.

### Development workflow and scripts

Normal Fedora development runs PostgreSQL in Docker and Node directly:

```text
npm ci
docker compose up -d postgres
npm run db:migrate
npm run user:create -- --email owner@example.com
npm run dev
```

JavaScript changes restart through Node's native `--watch`. Template and CSS
changes require only a browser refresh. No application image rebuild is needed
during normal development.

Required npm scripts:

- `dev`: load an optional `.env` and run `src/server.js` with Node watch mode.
- `start`: run the production server with injected environment variables.
- `db:migrate`: run pending SQL migrations explicitly.
- `user:create`: interactively create the first user.
- `user:set-password`: interactively reset a password and revoke sessions.
- `test`, `test:watch`, `test:integration`, and `test:coverage`: use `node:test`.

### Environment variables

Application variables:

- `NODE_ENV` (`development`, `test`, or `production`; default `development`).
- `APP_HOST` (default `127.0.0.1`; container value `0.0.0.0`).
- `APP_PORT` (default `3000`).
- `APP_ORIGIN` (required exact browser origin).
- `DATABASE_URL` (required PostgreSQL URL).
- `DB_POOL_MAX` (default `5`).
- `DB_CONNECTION_TIMEOUT_MS` (default `5000`).
- `COOKIE_SECRET` (required, at least 32 bytes).
- `SESSION_COOKIE_NAME` (default `finance_session`).
- `SESSION_TTL_SECONDS` (default `43200`, twelve hours).
- `COOKIE_SECURE` (approved Phase 0 private-HTTP value `false`).
- `TRUST_PROXY` (default `false`).
- `LOG_LEVEL` (default `info`).
- `TEST_DATABASE_URL` (only for database integration tests).

Compose/deployment variables:

- `POSTGRES_DB` (default `finance`).
- `POSTGRES_USER` (default `finance`).
- `POSTGRES_PASSWORD` (required).
- `APP_BIND_ADDRESS` (laptop default `127.0.0.1`).
- `APP_PUBLISHED_PORT` (default `3000`).
- `POSTGRES_DATA_PATH` (required by the TrueNAS override).

Configuration errors name invalid variables without logging secret values.

### Phase 0 database tables

`schema_migrations` records `version`, `name`, SHA-256 `checksum`, and
`applied_at`.

`users` contains a generated bigint ID, normalized unique email, password hash,
active flag, optional last-login timestamp, and created/updated timestamps.

`sessions` contains only the SHA-256 hash of the random session token, a user
foreign key, creation time, and expiration time. It is indexed by user and
expiration. No future financial tables are included.

### Authentication and sessions

- No public registration page exists.
- The initial user is created with a hidden interactive CLI prompt.
- Email is normalized lowercase and is the Phase 0 login identifier.
- Passwords use Argon2id with 19 MiB memory, two iterations, one lane, and a
  32-byte hash.
- Login issues a random 32-byte opaque token; only its SHA-256 hash is stored.
- The cookie is `HttpOnly`, `SameSite=Strict`, `Path=/`, and has a fixed 12-hour
  lifetime.
- `Secure` follows `COOKIE_SECURE`; it is false for the explicitly approved
  private-HTTP deployment and must become true with HTTPS.
- Authenticated unsafe requests use an HMAC-derived CSRF token and exact-origin
  validation. Login uses a separate short-lived signed CSRF cookie.
- Login errors are generic and POST attempts are limited to ten per IP per
  fifteen minutes in process memory.
- Logout deletes the database session. Password reset deletes all sessions for
  that user. Authenticated responses use `Cache-Control: no-store`.

### Migrations

The runner acquires a PostgreSQL advisory lock, bootstraps
`schema_migrations`, reads `NNN_description.sql` files in lexical order,
calculates SHA-256 checksums, rejects missing/modified/out-of-order history, and
applies each pending file atomically with its metadata row. Migrations are
forward-only and immutable after application.

Production migrations run explicitly before web startup. The web process checks
for pending or modified migrations and refuses to start when the schema is not
current.

### Tests and health checks

Node's test runner and Fastify injection cover configuration, health, redirects,
login CSRF, valid and invalid login, opaque sessions, session expiration,
logout, Argon2 verification, migration replay/checksum behavior, and local asset
rendering.

Database integration tests require `TEST_DATABASE_URL`, create a uniquely named
temporary schema, set it as the connection search path, and drop only that exact
schema during teardown.

`/health/live` reports process liveness without touching PostgreSQL.
`/health/ready` performs a bounded `SELECT 1` and returns 503 on failure. Docker
uses Node's built-in `fetch` for the application health check and `pg_isready`
for PostgreSQL.

### Docker and TrueNAS

- Application image: multi-stage `node:24.18.1-bookworm-slim`, locked install,
  non-root runtime, read-only root filesystem, temporary `/tmp`, and no source
  bind mount.
- Database image: `postgres:18.4-bookworm`, private Compose network, no host
  PostgreSQL port, and persistent `/var/lib/postgresql` storage.
- Default Compose uses a named volume for laptop use.
- `compose.truenas.yaml` replaces it with
  `${POSTGRES_DATA_PATH}:/var/lib/postgresql`, expected to be
  `/mnt/tank/apps/finance/postgres`.
- Only the application port is published, ideally on a specific private LAN or
  Tailscale address.
- The application is stateless in Phase 0; no app-data volume is introduced.

Production startup order is PostgreSQL, explicit migration, interactive user
creation on first install, then the web service.

## Ordered implementation task list

1. Scaffold the plain-JavaScript package and record architecture decisions.
2. Implement validated configuration shared by server, migration, CLI, and tests.
3. Implement PostgreSQL pooling and checksum-verified SQL migrations.
4. Implement the Fastify lifecycle and liveness/readiness routes.
5. Add the Nunjucks layout, local HTMX, vanilla CSS, and empty dashboard.
6. Add Argon2id password handling and interactive create/reset user commands.
7. Add database sessions, login, logout, CSRF, origin checks, and rate limiting.
8. Add unit, HTTP injection, authentication, and migration tests.
9. Add the production Docker image and default/TrueNAS Compose deployment.
10. Document and verify local and TrueNAS operating workflows.

Every task must keep the application runnable whenever practical and must not
introduce Phase 1 behavior.

## Open decisions requiring review

The following defaults are approved for implementation but remain operational
review items:

1. Private HTTP requires `COOKIE_SECURE=false`; bind only to a private interface
   and introduce HTTPS before storing meaningful finance data.
2. The target TrueNAS bind address, `APP_ORIGIN`, dataset path, and dataset ACLs
   must be supplied and verified on the NAS.
3. `POSTGRES_PASSWORD` and `COOKIE_SECRET` initially live in a
   permission-restricted deployment environment file.
4. The Debian Argon2 image must be smoke-tested on the target NAS architecture.
5. Scheduled database backups and restore tests are required before the ledger
   becomes the primary record, but are outside Phase 0's stated definition of
   done.

## Definition of done for Phase 0

- A clean checkout installs with `npm ci` on Node 24 without compilation.
- PostgreSQL starts independently and retains data across container recreation.
- Explicit migrations create exactly the Phase 0 schema and are repeatable.
- An owner account can be created or recovered through an interactive CLI.
- The development watcher provides the edit/save/restart-or-refresh workflow.
- The user can log in, see an authenticated empty dashboard, and log out.
- Sessions persist across application restarts, expire, and can be revoked.
- CSRF, security headers, password hashing, and login rate limiting are active.
- Application and database health checks work.
- Unit and PostgreSQL integration tests pass.
- Docker Compose runs the same application with a non-root web process and no
  published PostgreSQL port.
- Local and TrueNAS workflows, variables, persistence, and the HTTP risk are
  documented.
- No Phase 1 or later tables, routes, calculations, or infrastructure exist.
