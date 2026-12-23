# Architecture

```mermaid
flowchart LR
  C[Customer] -->|REST| API
  Rt[Restaurant] -->|REST| API
  Rd[Rider] -->|ping, accept| API
  Pay[Payment mock] -->|signed webhook| API
  API --> DB[(SQLite)]
  API --> Geo[In-memory grid]
  API -->|READY adds job| Q[(jobs table)]
  Q --> W[Dispatch worker]
  W --> Geo
  W --> DB
  API -->|SSE| C
```

## Data model
`users`, `orders`, `offers`, `jobs`, `idempotency`, `payment_events` (see `src/db.js`).

## No double assignment
1. A partial unique index allows one PENDING offer per order.
2. Pending offers count against capacity when the worker picks a rider.
3. Accept runs in one `BEGIN IMMEDIATE` transaction: it checks expiry, state and capacity, then
   `UPDATE orders SET rider_id=? WHERE id=? AND rider_id IS NULL`.
4. Transactions contain no `await`, so requests cannot interleave inside one.

## Late accept
`expires_at` is checked inside the accept transaction, so a late accept gets `410 OFFER_EXPIRED`
even if the worker has not expired the row yet. The order goes to the next nearest rider; the rider
who ignored it is skipped for 60 s.

## Location scaling
A ping updates a map and a grid cell in O(1), with no disk write. 5,000 riders at one ping per 5 s
is 1,000 writes/s (an estimate, not load-tested at that level). Positions are lost on restart and
return with the next ping. Riders silent for 60 s are dropped.

## Trade-offs
| Choice | Gain | Cost | At scale |
|---|---|---|---|
| SQLite | zero setup, simple atomicity | one writer | Postgres with row locks |
| Grid in memory | fast, no extra service | one instance, not durable | Redis GEO |
| Jobs table as queue | survives restarts | polled every 200 ms | BullMQ or SQS |
| SSE | simple, works with HTTP | server to client only | pub/sub between instances |

Idempotency: orders are keyed by (customer, key) plus a body hash; webhooks by event id.
A replayed webhook inside the 5-minute window returns 200 `duplicate: true` and changes nothing;
an older signature is rejected.
