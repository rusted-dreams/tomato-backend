# Tomato Delivery Backend

Food delivery backend built with **NestJS 12 (ESM)**, **PostgreSQL 17 + Drizzle ORM**, and **Redis 7**.

- **Live API:** `https://tomato-api.shubhomkar.com`
- **Test Client (Vercel):** `https://tomato-client.shubhomkar.com`
- **Architecture (HLD & LLD):** [architecture.md](architecture.md)
- **OpenAPI Docs:** `https://tomato-api.shubhomkar.com/docs` (JSON at `/docs-json`)
- **Health Probes:** `GET /healthz` (liveness), `GET /readyz` (Postgres + Redis readiness)

## Architecture

One NestJS codebase runs as two processes (deployed via Docker Compose behind Caddy):

1. **`api` (`dist/main.js`)** — HTTP API, JWT auth, order state machine, raw-body signed payment webhooks, Redis GEO rider ingestion, SSE live tracking gateway, and grounded AI support.
2. **`worker` (`dist/worker.js`)** — async dispatch worker polling PostgreSQL's durable `dispatch_jobs` table (`FOR UPDATE SKIP LOCKED`) outside the HTTP request path, creating rider offers, sweeping expired 30s offers, and reclaiming stale jobs.

### Correctness invariants
- **Idempotent orders:** `UNIQUE (customer_id, idempotency_key)` + canonical SHA-256 `request_hash` (`200` replay for matching payload, `409 IDEMPOTENCY_CONFLICT` for mismatch).
- **Zero double assignment:** Fixed lock order (`order → rider → offer`), partial unique indexes (one `PENDING` and one `ACCEPTED` offer per order), and `UNIQUE (order_id)` on `order_assignments`.
- **Capacity enforcement:** Reserve on offer (`reserved_slots`), convert on accept (`active_slots`), release once on expiry/cancel/delivery, backed by `CHECK (reserved_slots + active_slots <= capacity)`.
- **Late accept safety:** Wall-clock expiry (`now() >= expires_at`) is checked *after* acquiring locks; late accepts commit expiry cleanup + requeue the job and return `410 OFFER_EXPIRED`.
- **Location scale** — One Redis script stores the position before refreshing the server receipt timestamp. Riders silent for 60 seconds or more are excluded as offline.
- **Payment safety:** Raw-body `HMAC-SHA256(secret, "<t>.<raw body>")` checked with `timingSafeEqual` and timestamp tolerance; `payment_events` persistently rejects replays (`409 WEBHOOK_REPLAY`).

## API Contract

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/eval/actors` | Env-gated (`ENABLE_EVAL_HOOKS=true`). Returns `{ riders: [{ id, token, capacity }], restaurants: [{ id, token }], customers: [{ id, token }] }`. |
| `GET` | `/api/me` | Authenticated actor profile. |
| `GET` | `/api/restaurants/:id/menu` | Restaurant metadata and available menu items. |
| `POST` | `/api/orders` | Requires `Idempotency-Key` header. Server-prices items from `menu_items`. |
| `GET` | `/api/orders/:id` | Returns order JSON including `id`, `status`, `total` (integer minor units, INR paise). |
| `POST` | `/api/orders/:id/status` | Order access is checked before transition errors are returned. Legal transitions follow `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`, plus cancellation rules. `ACCEPTED` requires a verified payment. |
| `POST` | `/api/payments/webhook` | Requires `X-Signature: t=<unix>,v1=<hex>`. Rejects forged, stale, mismatched-amount, and replayed events. |
| `POST` | `/api/riders/:id/location` | `{ lat, lng }` requires latitude within ±85.05112878 and longitude within ±180. Invalid coordinates return `400`. Storage failures return `503` and skip live publication. |
| `GET` | `/api/riders/:id/offers` | Exact contract: `{ offers: [{ offer_id, order_id }] }`. |
| `POST` | `/api/riders/:id/offers/:offerId/accept` | Late offers return `410 OFFER_EXPIRED`. Offers conflicting with an active route return `409 INCOMPATIBLE_ROUTE`. Both release the reservation and requeue eligible orders. |
| `GET` | `/api/orders/:id/track` | **SSE** tracking stream (see below). |
| `POST` | `/api/support/ask` | Grounded Q&A via authorized read-only tools + ops delay classification (`OPENAI_API_KEY`/`GEMINI_API_KEY`, deterministic fallback on outage). |
| `GET` | `/api/dispatch/surge` | Bonus B2: live demand/supply surge multiplier and effective dispatch radius (`?lat=&lng=`). |
| `GET` | `/docs` | Swagger OpenAPI documentation. |

All errors follow one envelope with echoed `X-Request-Id`:
```json
{ "error": { "code": "INVALID_TRANSITION", "message": "...", "request_id": "..." } }
```

### Live Tracking Channel (SSE)
Connect with a Bearer token for the owning customer, owning restaurant, assigned rider, or admin:
```text
GET /api/orders/:id/track
Authorization: Bearer <token>
```
Unauthorized/missing orders return JSON `403`/`404` before streaming headers open. On connect, the stream sends:
1. `event: snapshot` — current status, `assigned_rider_id`, latest `location`, `location_stale`, `eta_seconds`
2. Live events include `status`, `assignment`, `location` (with updated `eta_seconds`), `eta` when the route changes, and a `heartbeat` every 15s.

The stream closes after sending a `DELIVERED` or `CANCELLED` status with `eta_seconds: null`. Reconnecting to a finished order returns one final snapshot with `location: null`, `location_stale: true` and `eta_seconds: null`, then closes. Finished orders also return `null` for both `eta_seconds` and `eta_updated_at` in the order API.

### AI support

Send `{"order_id":"<order UUID>","question":"Why is my order late?"}` to `POST /api/support/ask` with the authorized actor's Bearer token.

The model must call `getOrderStatus` and choose whether to lead with status, delay, or ETA. The server then reads the latest evidence and writes the answer. It never forwards model-generated prose. When `grounded_by` is `llm`, `tool_calls_used` lists the tools the model called. When the provider is unavailable, skips the status lookup, or gives an invalid response, `grounded_by` is `fallback` and the list describes the four evidence tools called directly by the server.

### Bonus features included
- **B1 — Route batching** checks each new offer against all active assignments and unexpired pending offers under the rider lock. Pickups must be within 1.5 km and dropoffs within 2 km of each other. ETA assumes the rider visits remaining pickup locations once each, then delivers in assignment order. It includes 180 seconds per additional stop and updates when the route changes.
- **B2 — Surge-aware assignment:** `GET /api/dispatch/surge` computes live demand/supply ratio and dynamically expands dispatch radius under high load.
- **B3 — Redis rate limiting:** Per-actor (or per-IP) fixed-window limit (`RATE_LIMIT_MAX_PER_MIN`, default `120`), returning `429 RATE_LIMITED` with `Retry-After`. Health probes, webhooks, eval setup, and 5s rider pings are exempt.

## Local Development

```bash
# 1. Start PostgreSQL 17 (host port 5433) and Redis 7 (6379)
docker compose -f compose.dev.yml up -d --wait

# 2. Configure env
cp backend/.env.example backend/.env

# 3. Install, migrate, build & run
cd backend
bun install --frozen-lockfile
bun run db:migrate
bun run build
bun run start:dev     # Terminal 1: API
bun run start:worker  # Terminal 2: async dispatch worker
```

Optional React test client:
```bash
cd client && bun install && bun run dev
```

## Tests & Simulator

```bash
cd backend
bun run test       # Unit tests (Vitest)
bun run test:e2e   # E2E tests

# Include the dispatch race tests with a dedicated PostgreSQL test database.
# Each test creates, migrates and drops its own schema.
TEST_DATABASE_URL=postgresql://admin:admin@127.0.0.1:5433/tomato_test bun run test:e2e

# G2 simulator (default: 200 orders, 100 moving riders)
node scripts/simulate.mjs --base-url=http://127.0.0.1:3000 --orders=200 --riders=100
```

## Production Environment (`/opt/tomato/.env`)

Required variables for `compose.prod.yml`:
- `TOMATO_DOMAIN`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`
- `DATABASE_URL` (`postgresql://<user>:<pass>@postgres:5432/<db>`), `REDIS_URL` (`redis://redis:6379`)
- `JWT_SECRET` (≥ 32 bytes), `PAYMENT_WEBHOOK_SECRET` (`whsec_aiopen_r2_test` for eval)
- `ENABLE_EVAL_HOOKS=true` (for evaluation deployment)
- `CORS_ORIGINS` (e.g., `https://tomato-client.shubhomkar.com,https://*.vercel.app`)
- Optional: `AI_PROVIDER`, `AI_MODEL`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `RATE_LIMIT_MAX_PER_MIN`
