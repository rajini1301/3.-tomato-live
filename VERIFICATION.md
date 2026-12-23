# Verification report

**Review date:** 2026-12-23  
**Runtime:** Node.js v22.16.0  
**Project reviewed:** Uploaded Node.js Tomato Live ZIP

## Automated tests

Command: `npm test`

Result: **11 tests passed, 0 failed, 0 skipped**.

Coverage includes:
- Order idempotency and payment-before-acceptance.
- Invalid and stale webhook signatures, successful webhook and duplicate-event replay.
- Illegal order transitions.
- Dispatch capacity reservation, duplicate accept retries and late-offer expiry.
- Nearest eligible rider selection.
- Customer order ownership checks.
- Registration for customer, rider and restaurant accounts.
- Malformed JWT rejection.
- SSE snapshot and rider-location event delivery.
- Rider offline handling after 60 seconds.
- Swagger/OpenAPI route availability and auth documentation.
- Payment, kitchen, rider-availability and transit delay classification.

JavaScript syntax validation: `node --check` passed for all files in `src/`, `scripts/` and `test/`.

## G2 load simulation

Command: `npm run simulate` against a locally running server with `EVAL_HOOKS=true`.

```json
{
  "orders": 200,
  "assigned": 200,
  "delivered": 200,
  "doubleAssignments": 0,
  "peakLoad": 2
}
```

Result: **PASS** — 100 riders were simulated, all 200 orders were assigned and delivered, there were zero double assignments, and the maximum observed rider load was 2.

## Not verified in this environment

- Docker image build and `docker compose up` were not run because Docker Engine/CLI was unavailable in the review environment.
- The optional Anthropic model-backed support integration was not tested against a live API. The database-backed support tools and deterministic fallback were tested.
- No production deployment was performed.
- The 200-order simulator is not a 50,000-orders/day capacity benchmark.

## Production limitations

- Geo locations, SSE subscriber lists and rate-limit counters are process memory. The current service is single-instance; horizontal scaling requires shared Redis GEO/pub-sub and shared rate-limit storage.
- SQLite serializes writes. A production deployment targeting sustained high concurrency should move to PostgreSQL and run a larger performance benchmark.
- Payments are mocked; paid cancellations are marked `REFUND_DUE` but no actual refund is issued.
