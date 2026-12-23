// Usage: BASE_URL=... WEBHOOK_SECRET=... node scripts/simulate.js (server needs EVAL_HOOKS=true)
import { createHmac, randomUUID } from 'node:crypto';

const base = process.env.BASE_URL || 'http://localhost:3000';
const secret = process.env.WEBHOOK_SECRET;
if (!secret) throw new Error('Set WEBHOOK_SECRET');
const near = { lat: 17.385, lng: 78.4867 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, path, token, body, headers = {}) {
  const res = await fetch(base + path, { method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...headers },
    body: typeof body === 'string' ? body : body && JSON.stringify(body) });
  return res.json();
}

const a = await call('POST', '/api/eval/actors', null, { riders: 100, restaurants: 20, customers: 50, near, rider_capacity: 2 });
const assigned = new Map();
const delivered = new Set();
let doubles = 0, peakLoad = 0, running = true;

async function rider(r) {
  const carrying = new Set();
  let lastPing = 0;
  while (running) {
    if (Date.now() - lastPing > 5000) {
      await call('POST', `/api/riders/${r.id}/location`, r.token,
        { lat: near.lat + (Math.random() - 0.5) * 0.02, lng: near.lng + (Math.random() - 0.5) * 0.02 });
      lastPing = Date.now();
    }
    for (const o of (await call('GET', `/api/riders/${r.id}/offers`, r.token)).offers) {
      const res = await call('POST', `/api/riders/${r.id}/offers/${o.offer_id}/accept`, r.token);
      if (res.error) continue;
      if (assigned.has(o.order_id) && assigned.get(o.order_id) !== r.id) doubles++;
      assigned.set(o.order_id, r.id);
      carrying.add(o.order_id);
      peakLoad = Math.max(peakLoad, carrying.size);
      setTimeout(async () => {
        await call('POST', `/api/orders/${o.order_id}/status`, r.token, { status: 'PICKED_UP' });
        await call('POST', `/api/orders/${o.order_id}/status`, r.token, { status: 'DELIVERED' });
        carrying.delete(o.order_id);
        delivered.add(o.order_id);
      }, 3000 + Math.random() * 5000);
    }
    await sleep(1000);
  }
}

async function order(i) {
  const c = a.customers[i % 50], shop = a.restaurants[i % 20];
  const o = await call('POST', '/api/orders', c.token,
    { restaurant_id: shop.id, items: [{ name: 'Meal', price: 200, qty: 1 }] }, { 'idempotency-key': randomUUID() });
  const raw = JSON.stringify({ id: `evt_${o.id}`, type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  await call('POST', '/api/payments/webhook', null, raw, { 'x-signature': `t=${t},v1=${v1}` });
  for (const status of ['ACCEPTED', 'READY']) await call('POST', `/api/orders/${o.id}/status`, shop.token, { status });
}

const riders = a.riders.map(rider);
const started = Date.now();
for (let i = 0; i < 200; i++) { await order(i); await sleep(100); }
while (delivered.size < 200 && Date.now() - started < 180_000) await sleep(1000);
running = false;
await Promise.all(riders);
console.log({ orders: 200, assigned: assigned.size, delivered: delivered.size, doubleAssignments: doubles, peakLoad });
process.exit(doubles === 0 && peakLoad <= 2 && delivered.size === 200 ? 0 : 1);
