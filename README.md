# API Sentinel

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-22%20LTS-green.svg)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19.x-cyan.svg)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-8.x-purple.svg)](https://vitejs.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16%2B-blue.svg)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7%2B-red.svg)](https://redis.io/)
[![BullMQ](https://img.shields.io/badge/BullMQ-6.x-orange.svg)](https://bullmq.io/)
[![Tests](https://img.shields.io/badge/Tests-135%20passing-brightgreen.svg)](https://vitest.dev/)

API Sentinel is a full-stack endpoint monitoring and observability platform. It
schedules HTTP health probes, stores check history, computes latency
percentiles, manages incident lifecycles with configurable failure/recovery
thresholds, streams telemetry to an authenticated dashboard, and supports
explicitly confirmed, audited request replay.

---

## Architecture

```mermaid
graph TD
    Client[React 19 SPA] -->|REST /api/v1| API[Express API]
    Client <-->|Socket.IO + JWT| Gateway[Real-time Gateway]

    API -->|Users, monitors, checks, incidents| Postgres[(PostgreSQL 16)]
    API -->|Rate limits, queues, scheduler lock| Redis[(Redis 7)]

    subgraph Monitoring Engine
        Scheduler[Redis-locked Scheduler] -->|Due monitors| CheckQueue[BullMQ Check Queue]
        CheckQueue --> CheckWorker[Check Worker]
        CheckWorker -->|SSRF validation + pinned DNS| Target[Monitored Endpoint]
        CheckWorker -->|Checks + incident transitions| Postgres
        CheckWorker -->|Live events| Gateway
    end

    API -->|Confirmed replay jobs| ReplayQueue[BullMQ Replay Queue]
    ReplayQueue --> ReplayWorker[Replay Worker]
    ReplayWorker -->|GET / HEAD only| Target
    ReplayWorker -->|Audit record| Postgres
    ReplayWorker -->|replay:completed| Gateway

    Retention[Daily Retention Scheduler] --> Postgres
```

The API, workers, scheduler, and retention job run in one backend process for
simple deployment. BullMQ jobs and the scheduler's Redis lock make the design
safe to run as multiple backend replicas.

---

## Capabilities

- **Password authentication** — registration and login with `scrypt` password
  hashing, timing-safe verification, JWT issuing, and issuer/audience
  validation.
- **Monitor management** — create, list, update, pause, resume, and delete
  monitors with per-user ownership, configurable intervals, timeouts, expected
  status ranges, failure thresholds, recovery thresholds, and a per-account
  monitor quota.
- **Distributed scheduling** — a Redis lock ensures only one instance
  dispatches due monitors per tick; BullMQ provides at-least-once delivery with
  idempotent check persistence.
- **Safe probing** — DNS-aware SSRF validation blocks loopback, private,
  link-local, metadata, multicast, and reserved targets. Checks revalidate the
  URL and pin DNS resolution through an undici agent to prevent rebinding.
- **Transactional incidents** — consecutive failure/success counters drive
  incident open, update, and resolve transitions atomically with the check row.
  A partial unique index guarantees at most one open incident per monitor.
- **Analytics** — uptime, error rate, and `p50`/`p95`/`p99` latency percentiles
  are computed in PostgreSQL with `PERCENTILE_CONT` over `1h`, `24h`, `7d`, or
  `30d` windows.
- **Authorized replay** — replay is limited to monitors you own, `GET`/`HEAD`
  requests, an explicit `confirmEnvironment: true` acknowledgement, a burst
  limit, and a configurable hourly quota. Every replay is written to an audit
  table before execution.
- **Real-time dashboard** — authenticated Socket.IO rooms stream check results,
  monitor status changes, incident transitions, and replay completions without
  polling.
- **Production operations** — readiness/liveness probes, queue and database
  metrics, structured/redacted logging, bounded retention cleanup, graceful
  shutdown, and container deployment.

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Frontend** | React 19, TypeScript, Vite 8, Recharts (lazy-loaded), Lucide, vanilla CSS |
| **Backend** | Node.js 22, Express 4, TypeScript (strict) |
| **Database** | PostgreSQL 16+, parameterized SQL, transactional migrations |
| **Queues / Cache** | BullMQ 6, Redis 7 |
| **Real-time** | Socket.IO 4 with JWT handshake authentication |
| **Security** | Zod, Helmet, CORS allowlist, JWT (HS256), Node `crypto.scrypt`, SSRF/DNS pinning |
| **Observability** | Pino structured JSON logs, request IDs, health probes, queue metrics |
| **Testing** | Vitest + Supertest — 135 tests across 14 files |

---

## Repository Layout

```text
api-sentinel/
├── backend/
│   ├── migrations/            # 001 initial schema, 002 execution IDs, 003 hardening
│   ├── src/
│   │   ├── config/            # Zod-validated environment
│   │   ├── lib/               # database, Redis, logger, Socket.IO, errors
│   │   ├── middleware/        # auth, rate limiting, request IDs, error handling
│   │   ├── migrations/        # transaction-safe migration runner
│   │   ├── modules/           # auth, monitors, checks, incidents, analytics, replays, system, health
│   │   ├── queues/            # BullMQ check and replay queues
│   │   ├── scheduler/         # distributed monitor scheduler, retention scheduler
│   │   ├── services/          # retention cleanup
│   │   ├── utils/             # SSRF, password hashing, redaction
│   │   └── workers/           # check and replay workers
│   └── tests/                 # unit and HTTP integration tests
├── frontend/
│   ├── src/components/        # dashboard, monitor modals, incident/replay panels
│   ├── src/services/          # REST client and Socket.IO client
│   └── nginx.conf             # production static hosting + API/WebSocket proxy
├── scripts/
│   ├── mock-flaky-api.mjs     # deterministic 200/500/timeout target
│   └── demo.mjs               # live end-to-end demo driver
├── docker-compose.yml         # local PostgreSQL, Redis, mock API
└── docker-compose.prod.yml    # migrate + backend + frontend production stack
```

---

## Data Model

| Table | Purpose |
|---|---|
| `users` | Email identity, display name, `scrypt` password hash |
| `monitors` | Target URL/method, interval, timeout, expected status range, failure/recovery thresholds, consecutive counters, active flag |
| `monitor_checks` | Immutable check results; unique `execution_id` provides idempotent persistence |
| `incidents` | Open/resolved incidents with failure counts and timestamps; partial unique index enforces one open incident per monitor |
| `replay_jobs` | Replay audit trail: target environment, redacted URL, status/outcome, latency, confirmation flag |
| `schema_migrations` | Applied migration tracking |

Migrations are applied in filename order inside a transaction per file.
`003_production_hardening.sql` adds password hashes, incident policy fields,
consecutive counters, quotas, and the replay audit schema without modifying the
already-applied migrations.

---

## Security Model

### Authentication and authorization

- Passwords are hashed with Node's `crypto.scrypt`; verification is
  timing-safe. Unknown-email logins verify against a dummy hash to reduce user
  enumeration through timing.
- Passwords must be 12–128 characters and contain at least one letter and one
  number.
- JWTs are signed with HS256 and validated with an explicit issuer, audience,
  and expiry. All resource ownership is derived from the verified token, never
  from request-supplied user IDs.
- Socket.IO connections require a valid JWT during the handshake and join a
  private `user:<id>` room.

### SSRF and outbound request safety

- Only `http:` and `https:` targets are accepted; embedded credentials and
  blocked hostnames are rejected.
- IPv4 and IPv6 literals are checked against loopback, private, link-local,
  multicast, documentation, and reserved ranges.
- Hostnames are resolved through DNS before creation/checks; if any resolved
  address is private or reserved, the target is rejected.
- Checks use an undici agent with a pinned lookup function so the address that
  passed validation is the address that is actually contacted, preventing DNS
  rebinding between validation and request time.
- A localhost/mock target exception exists only outside production and only for
  the configured development mock host.

### Replay safeguards

- Replay is available only for monitors owned by the authenticated user.
- Only `GET` and `HEAD` replays are accepted; no arbitrary bodies or headers
  are sent.
- The request must include `confirmEnvironment: true`.
- A per-user burst limit and a default hourly quota of 20 replays apply.
- A replay audit row is persisted before the job is queued, and its target URL
  is redacted.
- The worker revalidates the target and reuses the same pinned-DNS request path
  as normal checks.

### API hardening

- Redis-backed sliding-window rate limits use an atomic Lua script, with an
  in-memory fallback when Redis is unavailable.
- Helmet security headers, an explicit CORS allowlist, a 256 KB JSON body
  limit, request correlation IDs, and a consistent error envelope are enabled.
- URLs and sensitive values are redacted in logs.
- Production startup rejects a default/short `JWT_SECRET`, missing explicit
  `DATABASE_URL`/`REDIS_URL`, the default development `FRONTEND_ORIGIN`, and a
  localhost `MOCK_API_URL`.
- `TRUST_PROXY` must be enabled explicitly when running behind a trusted
  reverse proxy.

---

## Reliability and Failure Handling

- **Check outcomes** are classified as `success`, `http_error`, `timeout`,
  `network_error`, or `invalid_response`.
- **Retries** are reserved for infrastructure failures such as persistence
  errors; an ordinary HTTP failure is recorded as a check outcome rather than
  retried.
- **Deduplication** uses a unique `execution_id`; duplicate BullMQ delivery does
  not duplicate check rows.
- **Incident transitions** use a database transaction shared with the check
  insert. Failures open an incident after `failureThreshold` consecutive
  failures; successes resolve it after `recoveryThreshold` consecutive
  successes.
- **Scheduler safety** uses a short-lived Redis `SET NX PX` lock so only one
  replica enqueues due monitors per tick.
- **Readiness** returns `503` when PostgreSQL or Redis is unavailable, which
  prevents routing traffic to an unhealthy instance.
- **Graceful shutdown** closes workers, queues, the Socket.IO server, Redis, and
  the PostgreSQL pool on `SIGTERM`/`SIGINT`.
- **Retention** deletes old checks and incidents in bounded batches once per
  day, avoiding long table locks.
- **Bounded metrics** calls time out after two seconds and return an error
  object instead of hanging the metrics endpoint.

---

## API Reference

All application endpoints are under `/api/v1`. Authenticated requests use:

```http
Authorization: Bearer <jwt>
```

Errors use a consistent envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The monitor configuration is invalid",
    "details": []
  }
}
```

### Authentication

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/v1/auth/register` | Register `{ email, password, name? }`; returns `{ token, user }` |
| `POST` | `/api/v1/auth/login` | Log in with `{ email, password }`; returns `{ token, user }` |
| `GET` | `/api/v1/auth/me` | Return the authenticated user |

### Monitors

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/v1/monitors` | Create a monitor with SSRF validation and quota enforcement |
| `GET` | `/api/v1/monitors` | List the authenticated user's monitors (`?isActive=true`) |
| `GET` | `/api/v1/monitors/:id` | Get one monitor |
| `PATCH` | `/api/v1/monitors/:id` | Update configuration |
| `DELETE` | `/api/v1/monitors/:id` | Delete a monitor |
| `POST` | `/api/v1/monitors/:id/pause` | Pause scheduled checks |
| `POST` | `/api/v1/monitors/:id/resume` | Resume scheduled checks |

Create payload:

```json
{
  "name": "Production API",
  "targetUrl": "https://api.example.com/health",
  "method": "GET",
  "intervalSeconds": 60,
  "timeoutMs": 5000,
  "expectedStatusMin": 200,
  "expectedStatusMax": 299,
  "failureThreshold": 2,
  "recoveryThreshold": 2
}
```

### Checks, analytics, and incidents

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/v1/monitors/:id/checks` | Paginated checks (`?limit=25&offset=0&outcome=success`) |
| `GET` | `/api/v1/monitors/:id/analytics` | Uptime, error rate, `p50`/`p95`/`p99` (`?window=1h\|24h\|7d\|30d`) |
| `GET` | `/api/v1/monitors/:id/incidents` | Paginated incident history |

### Authorized replay

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/v1/replays` | Queue a confirmed replay |
| `GET` | `/api/v1/replays` | List replay audit rows (`?monitorId=&limit=&offset=`) |
| `GET` | `/api/v1/replays/:id` | Get one replay audit row |

```json
{
  "monitorId": "00000000-0000-4000-8000-000000000000",
  "targetEnvironment": "staging",
  "method": "GET",
  "confirmEnvironment": true
}
```

### Operations

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/health/live` | Process liveness |
| `GET` | `/health/ready` | PostgreSQL and Redis readiness |
| `GET` | `/api/v1/health/live` | Versioned liveness alias |
| `GET` | `/api/v1/health/ready` | Versioned readiness alias |
| `GET` | `/api/v1/system/metrics` | Authenticated database, queue, and uptime metrics |

---

## Real-Time Events

Socket.IO clients authenticate with the same JWT:

```ts
const socket = io('http://localhost:4000', {
  auth: { token: `Bearer ${jwtToken}` },
});
```

Clients join only their private user room. Emitted events:

| Event | Payload |
|---|---|
| `check:completed` | New check result |
| `monitor:status_changed` | Monitor health transition |
| `incident:opened` | Incident created |
| `incident:updated` | Additional failures during an open incident |
| `incident:resolved` | Incident recovery |
| `replay:completed` | Finished replay with outcome and latency |

---

## Quick Start

### Prerequisites

- Node.js 22 LTS (minimum 20.18 because of undici 7)
- npm 10+
- PostgreSQL 16+
- Redis 7+
- Docker (optional, for local infrastructure)

### 1. Install dependencies

```bash
npm install
```

### 2. Configure the environment

```bash
cp .env.example .env
```

Edit `.env` and provide reachable `DATABASE_URL` and `REDIS_URL` values. For
production or shared environments, generate a real JWT secret:

```bash
openssl rand -base64 48
```

### 3. Start local infrastructure (optional)

```bash
docker compose up -d postgres redis mock-api
```

This starts PostgreSQL on `5432`, Redis on `6379`, and a local HTTP test target
on `8080`.

### 4. Apply migrations

```bash
npm run migrate:backend
```

The runner creates the target database when permissions allow it, applies
pending SQL files in order, and records them in `schema_migrations`.

### 5. Run the application

Terminal 1 — API, workers, scheduler, and Socket.IO:

```bash
npm run dev:backend
```

Terminal 2 — dashboard:

```bash
npm run dev:frontend
```

- Dashboard: <http://localhost:5173>
- API: <http://localhost:4000>
- Readiness: <http://localhost:4000/health/ready>

Create an account from the login modal with a 12+ character password containing
a letter and a number, then add monitors from the dashboard.

---

## Live Demo

The repository includes a deterministic flaky target and a demo driver.

Terminal 1 — start the flaky API on port `8081`:

```bash
npm run mock:flaky
```

Terminal 2 — with the backend and infrastructure running, register a demo user
and watch the incident state machine:

```bash
npm run demo:traffic
```

Useful options:

```bash
npm run demo:traffic -- --watch              # poll until Ctrl+C
npm run demo:traffic -- --iterations=8       # fixed number of snapshots
npm run demo:traffic -- --cleanup            # delete demo monitors afterwards
```

The script creates three monitors: a healthy target, an always-failing target,
and a target cycling through `200 → 500 → timeout → 200 → 200 → 500`. With the
default thresholds (`2` failures, `2` successes), incidents open and resolve
predictably. The script prints monitor counters, analytics, and incident state
at each snapshot.

---

## Environment Variables

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `PORT` | `4000` | API port |
| `DATABASE_URL` | local PostgreSQL URL | Required in production |
| `REDIS_URL` | `redis://localhost:6379` | Required in production; `rediss://` supported |
| `FRONTEND_ORIGIN` | `http://localhost:5173` | Exact CORS origin |
| `TRUST_PROXY` | `false` | Set `true` only behind a trusted proxy |
| `JWT_SECRET` | development default | Must be 32+ random characters in production |
| `JWT_EXPIRES_IN` | `24h` | Token lifetime |
| `JWT_ISSUER` | `api-sentinel` | Validated on every token |
| `JWT_AUDIENCE` | `api-sentinel-dashboard` | Validated on every token |
| `MONITOR_DEFAULT_INTERVAL_SECONDS` | `60` | Default probe interval |
| `MONITOR_MIN_INTERVAL_SECONDS` | `10` | Minimum allowed interval |
| `MONITOR_MAX_INTERVAL_SECONDS` | `86400` | Maximum allowed interval |
| `MONITOR_DEFAULT_TIMEOUT_MS` | `5000` | Default probe timeout |
| `MONITOR_MAX_TIMEOUT_MS` | `30000` | Maximum probe timeout |
| `MAX_MONITORS_PER_USER` | `50` | Per-account monitor quota |
| `MOCK_API_URL` | `http://localhost:8080` | Development-only mock target exception |
| `CHECK_WORKER_CONCURRENCY` | `5` | Concurrent check jobs |
| `CHECK_MAX_RETRIES` | `2` | Retries for infrastructure failures only |
| `REPLAY_HOURLY_QUOTA` | `20` | Confirmed replays per user per hour |
| `REPLAY_WORKER_CONCURRENCY` | `2` | Concurrent replay jobs |
| `CHECK_RETENTION_DAYS` | `30` | Check history retention |
| `INCIDENT_RETENTION_DAYS` | `180` | Resolved incident retention |
| `LOG_LEVEL` | `info` | `fatal` … `trace` or `silent` |

---

## Testing and Builds

```bash
npm test        # backend Vitest suite: 135 tests in 14 files
npm run build   # backend tsc + frontend tsc/Vite production build
```

The test suite mocks PostgreSQL, Redis, outbound HTTP, and Socket.IO, so it does
not require running infrastructure. It covers authentication, password hashing,
environment validation, SSRF/DNS handling, monitor ownership, check execution
and persistence, incident thresholds and transactions, migrations, analytics,
rate-limit behavior, replay safety/quota, redaction, health, scheduler, and
socket authentication.

The frontend production build emits a large-chunk warning because the main
application bundle is about 572 kB before gzip; Recharts is already split into a
lazy chunk. Route-level code splitting is a reasonable next optimization.

---

## Production Deployment

The production stack builds two images:

- `backend/Dockerfile` — multi-stage Node 22 Alpine image running compiled
  JavaScript as a non-root user with `tini`.
- `frontend/Dockerfile` — Vite build served by nginx, which proxies `/api`,
  `/health`, and `/socket.io` to the backend.

`docker-compose.prod.yml` starts PostgreSQL, Redis, a one-shot `migrate`
service, the backend, and the frontend.

```bash
export POSTGRES_PASSWORD="$(openssl rand -hex 32)"
export JWT_SECRET="$(openssl rand -base64 48)"
export PUBLIC_ORIGIN="https://sentinel.example.com"
export APP_PORT=8080

docker compose -f docker-compose.prod.yml up -d --build
```

The database password is embedded in `DATABASE_URL`, so use URL-safe characters
as shown above (or percent-encode reserved characters such as `/`, `+`, `=`, and
`@`). A base64 password containing `/` will corrupt the URL and make the
migration service fail.

The sequence is:

1. PostgreSQL and Redis become healthy.
2. The `migrate` service runs `node backend/dist/migrations/runner.js` and must
   exit successfully.
3. The backend starts and passes its liveness health check.
4. nginx starts and serves the dashboard.

Open `http://localhost:8080` (or the configured public origin). Terminate TLS at
a load balancer or reverse proxy in front of the stack; if that proxy is not
direct, keep `TRUST_PROXY` aligned with the actual topology.

Useful commands:

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f backend
docker compose -f docker-compose.prod.yml exec backend node backend/dist/migrations/runner.js
docker compose -f docker-compose.prod.yml down
```

Data persists in the `postgres_data` and `redis_data` volumes. Back up the
PostgreSQL volume (or use a managed PostgreSQL service) before upgrades.

---

## Operations Notes

- **Liveness** (`/health/live`) reports process uptime and does not depend on
  external services.
- **Readiness** (`/health/ready`) checks PostgreSQL and Redis; it returns `503`
  if either is unavailable.
- **Metrics** (`/api/v1/system/metrics`) is authenticated and returns database
  counts, queue depth/status counts, and process uptime. Redis errors are
  returned per queue rather than failing the whole response.
- **Logs** are structured JSON from Pino. Request URLs are redacted, request
  bodies are not logged, and each request carries an `X-Request-Id`.
- **Retention** runs once at startup and every 24 hours, deleting up to
  500,000 rows of each type per run (checks and resolved incidents) in batches
  of 5,000.
- **Scaling** — Redis locks prevent duplicate scheduler dispatch and BullMQ
  coordinates workers. Running multiple backend replicas is supported; each
  replica starts its own worker and scheduler loop.

---

## Known Limitations

- Alert delivery is dashboard/Socket.IO only; email, webhook, and pager
  integrations are not implemented.
- Replay intentionally supports only `GET` and `HEAD` with no custom headers or
  bodies, so state-changing requests cannot be replayed accidentally.
- JWT revocation relies on short token lifetimes; there is no refresh-token
  rotation or server-side denylist.
- The dashboard is a single-page bundle; further route/vendor code splitting
  would reduce the initial JavaScript payload.
- Horizontal scaling assumes a shared PostgreSQL and Redis instance; local
  in-memory rate-limit fallback is per-process during a Redis outage.

---

## License

ISC
