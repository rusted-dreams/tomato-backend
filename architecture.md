# Tomato Backend Architecture

This document describes the architecture, data model, concurrency guarantees, and key tradeoffs of the Tomato delivery backend (`tomato-api`). It reflects the implemented codebase running in production behind Caddy at `https://tomato-api.shubhomkar.com`.

## 1. High-level overview

Tomato uses a single NestJS 12 (ESM, TypeScript) codebase running as **two separate processes** so dispatch never executes inside an HTTP request:

- **`api` (`dist/main.js`)** — HTTP API, JWT auth, order state machine, signed payment webhooks, Redis GEO location ingestion, SSE tracking gateway, AI support, surge metrics, and rate limiting.
- **`worker` (`dist/worker.js`)** — queue-driven async dispatch loop polling PostgreSQL (`FOR UPDATE SKIP LOCKED`), creating offers, expiring overdue 30s offers, and reclaiming stale jobs.
- **`migrate` (`dist/migrate.js`)** — one-shot release step applying Drizzle SQL migrations before `api` and `worker` start.

```mermaid
flowchart LR
    Clients["Customers / Restaurants / Riders / Vercel Test Client"] -->|HTTPS| Caddy["Caddy Reverse Proxy"]
    Payment["Payment Provider"] -->|"POST /api/payments/webhook (HMAC)"| Caddy
    Caddy --> API["NestJS API (dist/main.js)"]

    API -->|"ACID txns, orders, payments, dispatch_jobs"| PG[("PostgreSQL 17")]
    API -->|"GEOADD, ZADD, rate limit"| Redis[("Redis 7")]
    API <-->|"Pub/Sub order:<id>:events"| Redis
    API -->|"Read-only tool calls"| LLM["OpenAI / Gemini (fallback if unset/down)"]

    Worker["Dispatch Worker (dist/worker.js)"] -->|"FOR UPDATE SKIP LOCKED"| PG
    Worker -->|"GEOSEARCH + ZMSCORE"| Redis
    Worker -->|"Publish assignment/ETA"| Redis
```

### Runtime deployment (`compose.prod.yml`)
- Single EC2 instance (`c7i-flex.large`, Docker Compose, private internal Docker network — **no database or Redis ports exposed publicly**).
- `postgres:17-alpine` with persistent `postgres_data` volume and `768m` memory cap.
- `redis:7-alpine` with `--appendonly yes --maxmemory 256mb --maxmemory-policy noeviction`, persistent `redis_data` volume, and `320m` memory cap.
- `caddy:2-alpine` terminates TLS and proxies HTTPS traffic to `api:3000`.
- Production CORS is driven by `CORS_ORIGINS` (supports exact domains and wildcards such as `https://*.vercel.app`).

---

## 2. Module layout

Each feature owns its schema (`src/**/*.schema.ts`), controllers, services, and tests; Drizzle Kit merges every `*.schema.ts` file into one ordered migration timeline in `backend/drizzle/`.

| Module | Path | Responsibility |
| --- | --- | --- |
| Config & Bootstrap | `src/config/`, `src/main.ts` | Zod env validation (fail-fast at boot), `rawBody: true`, `X-Request-Id` middleware, global `StandardSchemaValidationPipe`, global `HttpErrorFilter`, CORS, Swagger `/docs`. |
| Database | `src/db/database.ts` | `@nestjs/drizzle` (`node-postgres`, pool `max: 20`), `Database` type, `error.cause` SQLSTATE helpers (`23505`, `23514`). |
| Redis | `src/redis/` | Global `ioredis` client (`ensureConnected()`, `createSubscriber()` for dedicated Pub/Sub sockets, graceful shutdown). |
| Actors | `src/actors/` | `actors`, `restaurants`, `menu_items`, `riders` tables; `GET /api/me`, `GET /api/restaurants/:id/menu`. |
| Auth | `src/auth/` | `@nestjs/authentication` (`JwtBearerProvider`, `refreshToken: false`) + `@nestjs/authorization` (deny-by-default). Reloads actor from DB on every request. |
| Eval | `src/eval/` | Env-gated `POST /api/eval/actors` (`ENABLE_EVAL_HOOKS=true`); seeds riders/restaurants/menu items/customers and Redis GEO positions. |
| Orders | `src/orders/` | `orders`, `order_items`, `order_status_history`; idempotent `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/status`. |
| Payments | `src/payments/` | `payment_events`, `refunds`; raw-body HMAC verification and replay protection on `POST /api/payments/webhook`. |
| Riders | `src/riders/` | `POST /api/riders/:id/location` into Redis GEO + `last_seen`; online radius search with 60s cutoff and automatic search widening. |
| Dispatch | `src/dispatch/` | `dispatch_jobs`, `dispatch_offers`, `order_assignments`; worker loop, offers, accept, timeout sweeps, **B1 batching**, **B2 surge**. |
| Tracking | `src/tracking/` | `GET /api/orders/:id/track` (SSE), `OrderTrackGuard`, Redis Pub/Sub fan-out, Haversine ETA calculation. |
| Support | `src/support/` | `POST /api/support/ask`; 4 read-only authorized tools, deterministic delay classifier, OpenAI/Gemini tool-calling loop with grounded fallback. |
| Rate Limit (B3) | `src/common/redis-rate-limit.guard.ts` | Global Redis fixed-window `APP_GUARD` registered after `AuthModule` (keys per `actor:<id>` or `ip:<ip>`). |
| Health | `src/health/` | `GET /healthz` (liveness, no dependency calls) and `GET /readyz` (PostgreSQL `SELECT 1` + Redis `PING`). |

---

## 3. Data model & identity design

Actors use the **Identity Table + Role Extension Tables** pattern (Class Table Inheritance):

- **`actors`** owns shared auth identity (`id`, `role`, `name`, nullable partial-unique `email`, nullable `password_hash`).
- **`riders`** (`1:1` via unique `actor_id` FK) owns dispatch state (`capacity`, `reserved_slots`, `active_slots`, coordinates).
- **`restaurants`** (`1:N` via `owner_actor_id` FK) owns store metadata and coordinates.
- **`menu_items`** (`1:N` via `restaurant_id` FK) provides server-side pricing.
- Customers and admins need no extra columns yet, so they have no empty extension tables.

### Database-enforced invariants
1. **Idempotent order creation:** `UNIQUE (customer_id, idempotency_key)` on `orders`.
2. **Capacity safety:** `CHECK (capacity > 0)`, `CHECK (reserved_slots >= 0)`, `CHECK (active_slots >= 0)`, `CHECK (reserved_slots + active_slots <= capacity)` on `riders`.
3. **Single pending & accepted offer per order:**
   - Partial unique index `dispatch_offers_one_pending_per_order` (`WHERE status = 'PENDING'`)
   - Partial unique index `dispatch_offers_one_accepted_per_order` (`WHERE status = 'ACCEPTED'`)
4. **Exclusive assignment per order:** `UNIQUE (order_id)` and `UNIQUE (offer_id)` on `order_assignments`.
5. **Single active dispatch job per order:** partial unique index `dispatch_jobs_order_active_unique` (`WHERE status IN ('PENDING', 'PROCESSING')`).
6. **Payment deduplication:** `payment_events.id` (primary key = provider `evt_...` ID) plus partial unique index on `(order_id) WHERE event_type = 'payment.succeeded'`.
7. **Historical immutability:** `order_items` snapshots `name_snapshot` and `unit_price_minor`; `order_status_history` is append-only.

---

## 4. Core flows & business logic

### 4.1 Auth & error contract (M1)
- JWT payload carries `{ sub: actor.id }`. Roles are **never** trusted from token claims — `JwtAuthProvider` reloads the actor from Postgres on every request.
- `@nestjs/authorization` is deny-by-default: every route must declare `@Public()`, `@Can()`, or `@Can.Anyone()`.
- `requestIdMiddleware` runs before guards so every response (including `401`/`403`/`429`) echoes `X-Request-Id`.
- `HttpErrorFilter` normalizes all exceptions to:
  ```json
  { "error": { "code": "INVALID_TRANSITION", "message": "...", "request_id": "..." } }
  ```

### 4.2 Order state machine & idempotency (M2)
```mermaid
stateDiagram-v2
    [*] --> PLACED: Customer POST /api/orders
    PLACED --> ACCEPTED: Restaurant/admin (requires payment_status = SUCCEEDED)
    ACCEPTED --> READY: Restaurant/admin (atomically inserts dispatch_job)
    READY --> PICKED_UP: Assigned rider/admin
    PICKED_UP --> DELIVERED: Assigned rider/admin (releases active_slots)

    PLACED --> CANCELLED: Customer / restaurant / admin
    ACCEPTED --> CANCELLED: Restaurant / admin (refund if paid)
    READY --> CANCELLED: Restaurant / admin (releases slot, refund if paid)

    DELIVERED --> [*]
    CANCELLED --> [*]
```

- Assigning a rider never introduces a new `orders.status`; payment state, assignment state, and order state remain decoupled.
- `POST /api/orders` computes a canonical SHA-256 `request_hash` (sorts and combines duplicate `menu_item_id` lines, normalizes optional `address`). Instead of a racy `SELECT`-then-`INSERT`, it inserts and catches PostgreSQL `23505`:
  - Same `request_hash` → returns existing order (`200`).
  - Different `request_hash` → `409 IDEMPOTENCY_CONFLICT`.

### 4.3 Payment webhook verification (M6)
`POST /api/payments/webhook` validates against exact raw request bytes (`req.rawBody`):
1. Parses `X-Signature: t=<unix seconds>,v1=<hex>`.
2. Checks `|now - t| <= PAYMENT_WEBHOOK_TOLERANCE_SECONDS` (default `300s`).
3. Computes `HMAC-SHA256(PAYMENT_WEBHOOK_SECRET, "<t>." + rawBody)` and compares via `crypto.timingSafeEqual`.
4. Inside one transaction: locks the order row (`FOR UPDATE`), checks `data.amount === order.total_minor`, inserts into `payment_events` (`23505` → `409 WEBHOOK_REPLAY`), and updates `orders.payment_status = 'SUCCEEDED'`.

Cancelling a paid order marks `payment_status = 'REFUND_REQUIRED'` and inserts a `PENDING` row in `refunds` (`onConflictDoNothing()`).

### 4.4 Rider locations & offline detection (M3)
- Two Redis keys:
  - `riders:geo` (GEO sorted set, `(lng, lat)` order)
  - `riders:last_seen` (sorted set scored by server receipt epoch ms)
- Each `POST /api/riders/:id/location` executes a single pipelined `GEOADD` + `ZADD` using **server receipt time** (preventing client clock skew from keeping stale riders online).
- Any rider silent for `>= RIDER_OFFLINE_SECONDS` (`60s`) is treated as offline and excluded from new offers. A new valid ping restores presence immediately.
- `findNearbyOnlineRiders` uses `GEOSEARCH ... BYRADIUS ... ASC COUNT <n> WITHDIST` paired with `ZMSCORE`. Because Redis counts offline positions inside `COUNT`, the query **doubles `count`** if a full page contained too few online riders and stops once fewer than `count` positions exist in the radius or `limit` online riders are found.

### 4.5 Async dispatch worker & concurrency (M4)
1. **Atomic enqueue:** Transitioning an order to `READY` inserts a `PENDING` row in `dispatch_jobs` within the **same database transaction**.
2. **Claim outside HTTP:** The worker claims batches with:
   ```sql
   SELECT id FROM dispatch_jobs
   WHERE status = 'PENDING' AND available_at <= now()
   ORDER BY available_at ASC
   LIMIT $1
   FOR UPDATE SKIP LOCKED
   ```
3. **No DB locks across network I/O:** The worker releases its claim transaction before querying Redis GEO, then opens a short transaction using one **fixed lock order (`order → rider → offer`)**.
4. **Capacity reservation:** Offering increments `riders.reserved_slots` (`expires_at = now() + 30s`). Accepting converts `reserved_slots → active_slots` and inserts `order_assignments`. Expiry, cancellation, or delivery releases the slot exactly once using conditional updates (`WHERE status = 'PENDING'` / `'ACTIVE'`).
5. **No capacity = stay queued:** When all nearby riders are full or offline, the job is rescheduled (`available_at = now() + 1s`) rather than dropped, so waiting orders drain automatically as deliveries/cancellations free slots.
6. **Crash recovery:** `reclaimStaleJobs()` resets `PROCESSING` jobs older than 30s back to `PENDING`.

### 4.6 Realtime tracking & ETA (M5)
- `GET /api/orders/:id/track` is an authenticated SSE stream.
- **`OrderTrackGuard`** checks ownership *before* NestJS `@Sse()` flushes `200 text/event-stream` headers, ensuring unauthorized/missing callers receive real JSON `403`/`404` responses.
- On connect, sends `event: snapshot` from Postgres + Redis presence, then subscribes to Redis Pub/Sub channel `order:<id>:events` using a dedicated subscriber client (`createSubscriber()`).
- Emits `status`, `assignment`, `location` (with updated `eta_seconds`), and 15s `heartbeat` events. Unsubscribes and disconnects the subscriber cleanly on close (`finalize()`).
- **ETA formula:** Haversine distance × `ETA_ROAD_FACTOR` (`1.3`) ÷ `ETA_AVG_SPEED_MPS` (`7.5 m/s`):
  - Before pickup: `rider → restaurant → delivery`.
  - After pickup: `rider → delivery`.
  - Offline/missing location or terminal status: `eta_seconds: null` + `location_stale: true`.

### 4.7 AI support & delay diagnostics (M7)
- `POST /api/support/ask` accepts `{ order_id, question }`.
- Enforces caller ownership **inside `SupportToolsService.runTool()`** (not just in the system prompt) so prompt injection cannot read another user's order.
- Four read-only tools: `getOrderStatus`, `getOrderTimeline`, `getDispatchState`, `getRiderPresence`.
- Deterministic `classifyDelayReason()` assigns structured ops codes (`PAYMENT_PENDING`, `RESTAURANT_ACCEPT_DELAY`, `RESTAURANT_PREP_DELAY`, `AWAITING_RIDER_ACCEPT`, `OFFER_TIMEOUT_RETRY`, `NO_RIDER_AVAILABLE`, `RIDER_OFFLINE_STALE`, `ON_TRACK`, `CANCELLED`, `DELIVERED`, `UNKNOWN`).
- If `OPENAI_API_KEY` or `GEMINI_API_KEY` is configured, executes a bounded tool-calling loop over native `fetch` (10s timeout, always scoped to the authorized `order_id`). On missing key or provider failure, returns a deterministic grounded answer from the exact same tool outputs (`grounded_by: 'fallback'`).

### 4.8 Bonuses (B1–B3)
- **B1 (Route batching):** `isBatchCompatible()` allows a rider with `capacity >= 2` and 1 active order to receive a 2nd offer only when pickup gap `<= 1.5 km` and dropoff gap `<= 2.0 km`, preserving all locks and capacity constraints.
- **B2 (Surge-aware dispatch):** `GET /api/dispatch/surge?lat=&lng=` computes live `demand / supply` ratio and returns `{ surge_multiplier, effective_radius_meters }`. Dispatch uses `effective_radius_meters` (up to `1.5×` base radius under high load).
- **B3 (Redis rate limiting):** Fixed-window atomic `MULTI` (`INCR` + `EXPIRE ... NX`), returning `429 RATE_LIMITED` with `Retry-After` and `X-RateLimit-*` headers. Exempts `/`, `/healthz`, `/readyz`, `/api/payments/webhook`, `/api/eval/actors`, and `/api/riders/:id/location` pings; fails open on transient Redis blips.

---

## 5. Key decisions & tradeoffs

| Area | Decision | Alternative considered | Why chosen |
| --- | --- | --- | --- |
| Queue | Postgres `dispatch_jobs` (`SKIP LOCKED`) | BullMQ + transactional outbox | `READY` + job insert commit in one ACID transaction; zero dual-write gap; survives restarts. Small polling latency (~150–500 ms) easily meets "within seconds". |
| Location store | Redis GEO + `last_seen` sorted set | PostGIS table | In-memory `O(log N)` writes avoid Postgres MVCC bloat/vacuum churn under 5s pings. Mitigated with AOF persistence and `noeviction`. |
| ORM | Drizzle ORM (`node-postgres`) | TypeORM / Prisma | Direct SQL control for `FOR UPDATE`, `SKIP LOCKED`, partial unique indexes, and `CHECK` constraints. |
| Actor schema | Shared `actors` + `riders`/`restaurants` extensions | Wide table or 4 auth tables | Single JWT lookup path + strict per-role DB constraints. |
| Realtime | SSE + Redis Pub/Sub | WebSocket | Matches default contract path, one-way updates, standard Bearer auth, clean Caddy proxying. |
| ETA | Haversine × road factor ÷ speed | External routing API | Deterministic, sub-millisecond, zero external latency/flakiness during eval. |
| Hosting | Single EC2 (`c7i-flex.large`) + Docker Compose | Managed free-tier DBs | Sub-ms in-network lock latency, no artificial connection caps, private network, no extra cost. |

---

## 6. Walkthrough Q&A

- **How do you prevent double assignment?**
  Three independent layers: (1) fixed transactional lock order (`order → rider → offer`) serializes competing workers and accepts; (2) capacity is reserved on offer (`reserved_slots`) and converted on accept (`active_slots`), guarded by `CHECK (reserved_slots + active_slots <= capacity)`; (3) DB partial unique indexes (one `PENDING` and one `ACCEPTED` offer per order) plus `UNIQUE (order_id)` on `order_assignments` make double assignment impossible even under bugs or parallel workers.
- **What happens when a rider accepts after the 30-second timeout?**
  `acceptOffer()` compares `now() >= offer.expires_at` **after acquiring row locks**, rather than trusting the timeout worker to have already run. If late, the transaction **commits** expiry cleanup (`offer → EXPIRED`, `reserved_slots -= 1`, enqueue retry `dispatch_job`) and then throws `410 OFFER_EXPIRED` outside the transaction so cleanup persists. Conditional status checks guarantee the slot is released exactly once even if accept and sweeper race.
- **How do location writes scale?**
  Each ping executes a single pipelined `GEOADD` + `ZADD` in Redis (`O(log N)` in memory, zero per-ping DB writes/history bloat). One Redis shard sustains tens of thousands of writes/sec (far above 100 riders × 0.2 writes/s = 20/s). Beyond a single shard, locations partition naturally by city/region while Postgres remains strictly for durable lifecycle transitions.
