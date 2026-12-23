import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

Object.assign(process.env, { DB_FILE: ':memory:', EVAL_HOOKS: 'true', WEBHOOK_SECRET: 'test-secret', OFFER_TTL_MS: '300' });
const { app } = await import('../src/app.js');
const { tick } = await import('../src/dispatch.js');

let server, base;
before(async () => {
  server = app().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

const near = { lat: 17.385, lng: 78.4867 };
async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(base + path, { method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const actors = async (riders) => (await call('POST', '/api/eval/actors',
  { body: { riders, restaurants: 1, customers: 1, near, rider_capacity: 2 } })).body;

function pay(order, id = `evt_${order.id}`, secret = 'test-secret', t = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
  const v1 = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return call('POST', '/api/payments/webhook', { body: raw, headers: { 'x-signature': `t=${t},v1=${v1}` } });
}
const place = (a, key) => call('POST', '/api/orders', { token: a.customers[0].token,
  headers: { 'idempotency-key': key }, body: { restaurant_id: a.restaurants[0].id, items: [{ name: 'Dosa', price: 80, qty: 2 }] } });
const setStatus = (who, id, status) => call('POST', `/api/orders/${id}/status`, { token: who.token, body: { status } });
async function ready(a, key) {
  const { body: order } = await place(a, key);
  await pay(order);
  await setStatus(a.restaurants[0], order.id, 'ACCEPTED');
  await setStatus(a.restaurants[0], order.id, 'READY');
  return order;
}
const offers = async (r) => (await call('GET', `/api/riders/${r.id}/offers`, { token: r.token })).body.offers;
const accept = (r, o) => call('POST', `/api/riders/${r.id}/offers/${o.offer_id}/accept`, { token: r.token });
const ping = (r, body = near) => call('POST', `/api/riders/${r.id}/location`, { token: r.token, body });

test('idempotency, payment gate, signatures and illegal transitions', async () => {
  const a = await actors(0);
  const [first, again] = [await place(a, 'k1'), await place(a, 'k1')];
  assert.equal(first.body.id, again.body.id);
  assert.equal(first.body.total, 160);
  assert.equal((await setStatus(a.restaurants[0], first.body.id, 'ACCEPTED')).status, 409);
  assert.equal((await pay(first.body, 'e1', 'wrong')).status, 401);
  assert.equal((await pay(first.body, 'e1', 'test-secret', 1000)).status, 401);
  assert.equal((await pay(first.body, 'e1')).body.duplicate, false);
  assert.equal((await pay(first.body, 'e1')).body.duplicate, true);
  assert.equal((await setStatus(a.restaurants[0], first.body.id, 'READY')).status, 409);
  const help = await call('POST', '/api/support/ask', { token: a.customers[0].token, body: { question: 'Where is my order?' } });
  assert.equal(help.body.status, 'PLACED');
  assert.equal(help.body.source, 'template');
  assert.deepEqual(new Set(help.body.tools_used), new Set(['get_order_status', 'get_delay_reason']));
});

test('dispatch: capacity held, one live offer per order, accept retries are safe', async () => {
  const a = await actors(2);
  await Promise.all(a.riders.map((r) => ping(r)));
  for (let i = 0; i < 6; i++) await ready(a, `race${i}`);
  tick();
  const lists = await Promise.all(a.riders.map(offers));
  const flat = lists.flat();
  assert.equal(flat.length, 4, 'two riders with capacity 2');
  assert.equal(new Set(flat.map((o) => o.order_id)).size, 4);
  const attempts = lists.flatMap((l, i) => l.flatMap((o) => [accept(a.riders[i], o), accept(a.riders[i], o)]));
  assert.ok((await Promise.all(attempts)).every((r) => r.status === 200));
  await Promise.all(a.riders.map((r) => ping(r, { lat: 0, lng: 0 })));
});

test('a late accept is refused and the offer moves to the next rider', async () => {
  // A distant city keeps orders left over from other tests out of the way.
  const spot = { lat: 28.6, lng: 77.2 };
  const b = (await call('POST', '/api/eval/actors',
    { body: { riders: 2, restaurants: 1, customers: 1, near: spot, rider_capacity: 2 } })).body;
  await Promise.all(b.riders.map((r) => ping(r, spot)));
  await ready(b, 'late');
  tick();
  const holder = (await offers(b.riders[0])).length ? b.riders[0] : b.riders[1];
  const [stale] = await offers(holder);
  await new Promise((r) => setTimeout(r, 350));
  assert.equal((await accept(holder, stale)).status, 410);
  tick(); // expires the old offer
  tick();
  const other = b.riders.find((r) => r !== holder);
  const moved = await offers(other);
  assert.equal(moved.length, 1);
  assert.equal(moved[0].order_id, stale.order_id);
});

test('registration creates customer, rider and restaurant accounts with validated locations', async () => {
  for (const role of ['customer', 'rider', 'restaurant']) {
    const body = {
      role,
      email: `${role}-${Date.now()}@example.test`,
      password: 'secure-pass-123',
      ...(role === 'restaurant' ? { location: near } : {}),
    };
    const result = await call('POST', '/api/auth/register', { body });
    assert.equal(result.status, 201, `${role} registration should succeed`);
    assert.equal(result.body.role, role);
    assert.equal(typeof result.body.token, 'string');
  }

  const invalidRestaurant = await call('POST', '/api/auth/register', {
    body: { role: 'restaurant', email: `bad-${Date.now()}@example.test`, password: 'secure-pass-123' },
  });
  assert.equal(invalidRestaurant.status, 400);
});

test('malformed JWTs are rejected with 401 instead of an internal error', async () => {
  const result = await call('GET', '/api/orders/not-a-real-order', {
    headers: { authorization: 'Bearer not.a.valid.extra.segment' },
  });
  assert.equal(result.status, 401);
  assert.equal(result.body.error.code, 'UNAUTHORIZED');
});

test('customers cannot read another customer order', async () => {
  const a = await actors(0);
  const other = (await call('POST', '/api/eval/actors', {
    body: { riders: 0, restaurants: 0, customers: 1, near },
  })).body.customers[0];
  const placed = await place(a, 'owner-check');
  const denied = await call('GET', `/api/orders/${placed.body.id}`, { token: other.token });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');
});

test('dispatch offers the order to the nearest eligible rider', async () => {
  const spot = { lat: 40.7128, lng: -74.0060 };
  const a = (await call('POST', '/api/eval/actors', {
    body: { riders: 2, restaurants: 1, customers: 1, near: spot, rider_capacity: 2 },
  })).body;
  const { get } = await import('../src/db.js');
  const shop = get('SELECT lat, lng FROM users WHERE id = ?', a.restaurants[0].id);
  const { ping: geoPing } = await import('../src/geo.js');
  geoPing(a.riders[0].id, shop);
  geoPing(a.riders[1].id, { lat: shop.lat + 0.025, lng: shop.lng + 0.025 });
  await ready(a, 'nearest-rider-node-test');
  tick();
  assert.equal((await offers(a.riders[0])).length, 1);
  assert.equal((await offers(a.riders[1])).length, 0);
});

test('SSE tracking sends a snapshot and subsequent rider location events', async () => {
  const a = await actors(1);
  await ping(a.riders[0]);
  const order = await ready(a, 'sse-tracking-test');
  tick();
  const [offer] = await offers(a.riders[0]);
  assert.ok(offer);
  await accept(a.riders[0], offer);

  const response = await fetch(`${base}/api/orders/${order.id}/track`, {
    headers: { authorization: `Bearer ${a.customers[0].token}` },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const snapshot = new TextDecoder().decode((await reader.read()).value);
  assert.match(snapshot, /event: snapshot/);

  await ping(a.riders[0], { lat: near.lat + 0.001, lng: near.lng + 0.001 });
  const locationEvent = new TextDecoder().decode((await reader.read()).value);
  assert.match(locationEvent, /event: location/);
  await reader.cancel();
});

test('riders silent for more than 60 seconds are treated as offline', async () => {
  const { ping: geoPing, location, sweepOffline } = await import('../src/geo.js');
  geoPing('stale-rider-test', near, Date.now() - 60_001);
  assert.equal(location('stale-rider-test'), null);
  sweepOffline();
  assert.equal(location('stale-rider-test'), null);
});

test('docs and OpenAPI endpoints are publicly accessible and describe auth correctly', async () => {
  const docs = await fetch(`${base}/docs`);
  assert.equal(docs.status, 200);
  assert.match(docs.headers.get('content-type'), /text\/html/);
  const spec = await fetch(`${base}/openapi.json`).then((r) => r.json());
  assert.equal(spec.openapi, '3.0.3');
  assert.deepEqual(spec.paths['/api/auth/login'].post.security, []);
  assert.ok(spec.paths['/api/orders/{id}/track']);
});

test('delay classification distinguishes payment, kitchen, rider and transit delays', async () => {
  const { delayReason } = await import('../src/support.js');
  const now = Date.now();
  assert.equal(delayReason({ status: 'PLACED', created_at: now - 6 * 60_000, payment_status: 'PENDING' }), 'PAYMENT_PENDING');
  assert.equal(delayReason({ status: 'ACCEPTED', accepted_at: now - 25 * 60_000 }), 'KITCHEN_DELAY');
  assert.equal(delayReason({ status: 'READY', accepted_at: now - 10 * 60_000, ready_at: now - 5 * 60_000, assigned_at: null }), 'NO_RIDER_AVAILABLE');
  assert.equal(delayReason({ status: 'PICKED_UP', picked_up_at: now - 35 * 60_000 }), 'TRANSIT_DELAY');
});
