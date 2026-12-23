import { createServer } from 'node:http';
import { authenticate, createUser, login, register, token } from './auth.js';
import { config } from './config.js';
import { ApiError, check, fail, point } from './errors.js';
import * as geo from './geo.js';
import * as orders from './orders.js';
import * as dispatch from './dispatch.js';
import * as payments from './payments.js';
import * as support from './support.js';
import { publish, subscribe } from './realtime.js';
import { docsHtml, openapi } from './openapi.js';

const routes = [];
function route(method, path, roles, handler) {
  const pattern = new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
  routes.push({ method, pattern, roles, handler });
}

const self = ({ user, params }) => {
  if (user.role !== 'admin' && user.id !== params.id) fail(403, 'FORBIDDEN', 'Not your rider account');
};

const hits = new Map();
function limit(key, max, windowMs = 60_000) {
  const now = Date.now();
  const h = hits.get(key);
  if (!h || now > h.reset) return void hits.set(key, { n: 1, reset: now + windowMs });
  if (++h.n > max) fail(429, 'RATE_LIMITED', 'Too many requests');
}

route('GET', '/', null, () => ({ name: 'Tomato Live', docs: '/docs' }));
route('GET', '/health', null, () => ({ ok: true }));
route('GET', '/openapi.json', null, () => openapi);
route('POST', '/api/auth/register', null, (c) => { limit(`auth:${c.ip}`, 30); return [201, register(c.body)]; });
route('POST', '/api/auth/login', null, (c) => { limit(`auth:${c.ip}`, 30); return login(c.body); });

route('POST', '/api/orders', ['customer'], ({ user, body, req }) => {
  const { order, replayed } = orders.create(user, body, req.headers['idempotency-key']);
  return [replayed ? 200 : 201, orders.view(order)];
});
route('GET', '/api/orders/:id', ['customer', 'restaurant', 'rider', 'admin'],
  ({ user, params }) => orders.view(orders.canSee(user, orders.find(params.id))));
route('POST', '/api/orders/:id/status', ['customer', 'restaurant', 'rider', 'admin'],
  ({ user, params, body }) => orders.view(orders.transition(user, params.id, body.status)));
route('GET', '/api/orders/:id/track', ['customer', 'admin'], ({ user, params, req, res }) => {
  const order = orders.canSee(user, orders.find(params.id));
  const rider = order.rider_id && geo.location(order.rider_id);
  subscribe(order.id, req, res, { ...orders.view(order), rider_location: rider ? { lat: rider.lat, lng: rider.lng } : null });
});

route('POST', '/api/riders/:id/location', ['rider', 'admin'], (c) => {
  self(c);
  const at = point(c.body, 'body');
  geo.ping(c.params.id, at);
  for (const o of orders.activeFor(c.params.id)) {
    publish(o.id, 'location', { rider_location: at, status: o.status, eta_seconds: orders.eta(o) });
  }
  return { ok: true };
});
route('GET', '/api/riders/:id/offers', ['rider', 'admin'], (c) => { self(c); return { offers: dispatch.offersFor(c.params.id) }; });
route('POST', '/api/riders/:id/offers/:offerId/accept', ['rider', 'admin'],
  (c) => { self(c); return orders.view(dispatch.accept(c.params.id, c.params.offerId)); });

route('POST', '/api/payments/webhook', null, ({ req, raw }) => {
  payments.verify(req.headers['x-signature'], raw);
  return payments.handle(parse(raw));
});
route('POST', '/api/support/ask', ['customer', 'admin'],
  ({ user, body }) => { limit(`ask:${user.id}`, 20); return support.ask(user, body); });
route('GET', '/api/admin/delays', ['admin'], () => ({ delays: support.delayReport() }));

route('POST', '/api/eval/actors', null, ({ body }) => {
  if (!config.evalHooks) fail(404, 'NOT_FOUND', 'Not found');
  const near = point(body.near, 'near');
  const capacity = body.rider_capacity ?? 2;
  check(Number.isInteger(capacity) && capacity >= 1 && capacity <= 10, 'rider_capacity must be 1-10');
  const make = (role, n = 0) => {
    check(Number.isInteger(n) && n >= 0 && n <= 1000, `${role} count must be 0-1000`);
    return Array.from({ length: n }, () => {
      const location = { lat: near.lat + (Math.random() - 0.5) * 0.01, lng: near.lng + (Math.random() - 0.5) * 0.01 };
      const u = createUser({ role, capacity: role === 'rider' ? capacity : 1, location });
      return { id: u.id, token: token(u), ...(role === 'rider' && { capacity }) };
    });
  };
  return { riders: make('rider', body.riders), restaurants: make('restaurant', body.restaurants),
    customers: make('customer', body.customers) };
});

async function readRaw(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) fail(413, 'TOO_LARGE', 'Body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parse(raw) {
  if (!raw.length) return {};
  let value;
  try { value = JSON.parse(raw); } catch { fail(400, 'BAD_JSON', 'Body is not valid JSON'); }
  check(value && typeof value === 'object' && !Array.isArray(value), 'body must be a JSON object');
  return value;
}

const send = (res, status, data) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};

export const app = () => createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/docs') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(docsHtml);
    }
    const found = routes.find((r) => r.method === req.method && r.pattern.test(url.pathname));
    if (!found) fail(404, 'NOT_FOUND', 'Route not found');
    const params = url.pathname.match(found.pattern).groups || {};
    let user = null;
    if (found.roles) {
      // Query-string tokens are accepted only for SSE, where browsers cannot set headers.
      const query = url.pathname.endsWith('/track') ? url.searchParams.get('access_token') : null;
      user = authenticate(req.headers.authorization?.replace(/^Bearer /, '') || query);
      if (!found.roles.includes(user.role)) fail(403, 'FORBIDDEN', 'Wrong role');
    }
    const raw = await readRaw(req);
    // The webhook parses its body itself, after verifying the signature.
    const body = url.pathname === '/api/payments/webhook' ? null : parse(raw);
    const ip = req.headers['x-forwarded-for']?.split(',').pop().trim() || req.socket.remoteAddress;
    const out = await found.handler({ req, res, user, params, raw, body, ip });
    if (res.headersSent) return;
    return Array.isArray(out) ? send(res, out[0], out[1]) : send(res, 200, out);
  } catch (err) {
    const known = err instanceof ApiError;
    if (!known) console.error(err);
    send(res, known ? err.status : 500, { error: { code: known ? err.code : 'INTERNAL', message: known ? err.message : 'Internal error' } });
  }
});
