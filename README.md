# Tomato Live

Order dispatch and live tracking backend for a single-city food-delivery service.
Built with Node.js 22.13+ and the built-in SQLite driver; no npm runtime dependencies.

## 1. Run locally (Windows PowerShell)

```powershell
Copy-Item .env.example .env
# Edit .env and set JWT_SECRET to a random value with at least 32 characters.
npm start
```

The API runs at `http://localhost:3000`.
- Swagger UI: `http://localhost:3000/docs`
- OpenAPI JSON: `http://localhost:3000/openapi.json`
- Health: `http://localhost:3000/health`

Run automated tests:

```powershell
npm test
```

## 2. Environment variables

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port (default `3000`) |
| `DB_FILE` | SQLite database file (default `tomato.db`) |
| `JWT_SECRET` | HS256 signing secret; at least 32 characters in production |
| `WEBHOOK_SECRET` | Payment webhook HMAC secret; deployment challenge value is `whsec_aiopen_r2_test` |
| `EVAL_HOOKS` | Set `true` to enable the evaluator actor-creation endpoint |
| `OFFER_TTL_MS` | Rider offer lifetime (default 30,000 ms) |
| `RIDER_STALE_MS` | Rider offline threshold (default 60,000 ms) |
| `DISPATCH_RADIUS_KM` | Dispatch search radius (default 5 km) |
| `WORKER_INTERVAL_MS` | Dispatch worker interval (default 200 ms) |
| `ADMIN_PASSWORD` | Optional seeded admin demo password |
| `DEMO_PASSWORD` | Optional seeded customer/restaurant/rider demo password |
| `ANTHROPIC_API_KEY` | Optional model-backed support response; database-backed fallback works without it |
| `SUPPORT_MODEL` | Anthropic model identifier configured for the deployment |

Never commit `.env`, database files, API keys or production secrets.

## 3. Docker deployment

1. Copy `.env.example` to `.env`.
2. Set `JWT_SECRET` to a random value of at least 32 characters.
3. Keep `WEBHOOK_SECRET=whsec_aiopen_r2_test` for the challenge deployment.
4. Start the service:

```powershell
docker compose up --build -d
docker compose ps
docker compose logs -f tomato-live
```

SQLite data is stored in the persistent `tomato-data` Docker volume. Stop the service with `docker compose down`; the volume remains. To delete the database too, use `docker compose down -v` (destructive).

## 4. API overview

All errors use `{"error":{"code":"...","message":"..."}}`.

- `POST /api/auth/register`, `POST /api/auth/login`
- `POST /api/orders` — requires `Idempotency-Key`; body `{restaurant_id, items:[{name, price, qty}], drop?:{lat,lng}}`
- `GET /api/orders/:id`
- `POST /api/orders/:id/status` — body `{status}`
- `POST /api/riders/:id/location` — body `{lat,lng}`
- `GET /api/riders/:id/offers`
- `POST /api/riders/:id/offers/:offerId/accept`
- `GET /api/orders/:id/track` — SSE events `snapshot`, `status`, `location`; browser EventSource may pass `?access_token=`
- `POST /api/payments/webhook` — raw-body HMAC signature in `X-Signature: t=<unix>,v1=<hex>`
- `POST /api/support/ask` — body `{question, order_id?}`
- `GET /api/admin/delays` — admin-only operational delay classification
- `POST /api/eval/actors` — enabled only when `EVAL_HOOKS=true`

### Evaluation hooks

`POST /api/eval/actors` accepts `{riders, restaurants, customers, near:{lat,lng}, rider_capacity:2}` and returns IDs and JWTs.
`GET /api/riders/:id/offers` returns `{offers:[{offer_id,order_id}]}`.
The webhook event is `{id,type:"payment.succeeded",data:{order_id,amount}}` and its HMAC is calculated over `<timestamp>.<raw request body>` using `WEBHOOK_SECRET`.

## 5. Business rules

- Order transitions: `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`.
- Customer cancellation is allowed only while `PLACED`; restaurant cancellation while `PLACED` or `ACCEPTED`; admin cancellation before pickup.
- Orders cannot be accepted before payment confirmation.
- Order creation is idempotent per customer and key; reusing a key with a different body is rejected.
- One pending offer per order; offers expire after 30 seconds by default.
- Dispatch selects the nearest online rider within the configured radius and reserves capacity for pending offers.
- Riders with no location ping for 60 seconds are considered offline.
- Payment webhooks are HMAC-verified, timestamp-limited to five minutes and idempotent by event ID.

## 6. Load simulation

Start the server with `EVAL_HOOKS=true` and set the same webhook secret in the simulator environment:

```powershell
$env:BASE_URL = "http://localhost:3000"
$env:WEBHOOK_SECRET = "whsec_aiopen_r2_test"
npm run simulate
```

The simulator creates 100 riders and 200 orders, sends rider pings, exercises payment and dispatch, and reports delivered orders, duplicate assignments and peak rider load.

## 7. Verification status and known limits

Verified locally on Node.js 22:
- Automated tests cover order idempotency, payment signature/replay/timestamp checks, payment gating, legal transitions, dispatch capacity, offer expiry, nearest rider selection, registration, malformed JWT rejection, customer ownership, SSE updates and 60-second offline detection.
- The 100-rider / 200-order simulator completed with all 200 orders delivered, zero double assignments and peak rider load of 2.

Known limits that must be considered before production:
- Rider geo positions, SSE subscribers and rate-limit counters are in memory. The current design is single-instance; use Redis GEO and shared pub/sub/rate-limit storage for horizontal scaling and durable live presence.
- SQLite serializes writes and is not the recommended database for a multi-instance high-throughput deployment. Move to PostgreSQL with transaction/locking strategy before claiming production readiness at 50,000 orders/day.
- The Anthropic model-backed support path requires a valid API key and has not been verified against a live model endpoint in this local test run. Without a key, support uses database-backed status and delay tools with a deterministic response.
- Payments are mocked. Paid cancellations are marked `REFUND_DUE`; no real refund is sent.
- The load simulation is a functional 200-order/100-rider test, not a 50,000-orders/day capacity benchmark.

## 8. Review log

Record the developer's own review, changes and deployment test results here before submission. Do not claim a live deployment or external AI test unless it has actually been performed.
