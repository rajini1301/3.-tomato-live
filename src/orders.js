import { createHash, randomUUID } from 'node:crypto';
import { all, get, run, tx } from './db.js';
import { check, fail, point } from './errors.js';
import { km, location } from './geo.js';
import { publish } from './realtime.js';

const NEXT = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};
const STAMP = { ACCEPTED: 'accepted_at', READY: 'ready_at', PICKED_UP: 'picked_up_at', DELIVERED: 'delivered_at' };

export const find = (id) => get('SELECT * FROM orders WHERE id = ?', id) || fail(404, 'NOT_FOUND', 'Order not found');

export function eta(order) {
  if (['DELIVERED', 'CANCELLED'].includes(order.status)) return null;
  const restaurant = get('SELECT lat, lng FROM users WHERE id = ?', order.restaurant_id);
  const drop = { lat: order.drop_lat, lng: order.drop_lng };
  const rider = order.rider_id && location(order.rider_id);
  const travel = (a, b) => (km(a, b) * 1.3 / 20) * 3600; // 20 km/h, 1.3 road factor
  if (order.status === 'PICKED_UP') return Math.round(travel(rider || restaurant, drop));
  const prepLeft = order.status === 'READY' ? 0
    : Math.max(60, 900 - (Date.now() - (order.accepted_at || Date.now())) / 1000);
  const toPickup = rider ? travel(rider, restaurant) : 300;
  return Math.round(Math.max(prepLeft, toPickup) + travel(restaurant, drop));
}

export function view(o) {
  return {
    id: o.id, status: o.status, total: o.total, payment_status: o.payment_status,
    customer_id: o.customer_id, restaurant_id: o.restaurant_id, rider_id: o.rider_id,
    items: JSON.parse(o.items), drop: { lat: o.drop_lat, lng: o.drop_lng },
    eta_seconds: eta(o), created_at: o.created_at,
  };
}

export function canSee(user, o) {
  const owner = { customer: o.customer_id, restaurant: o.restaurant_id, rider: o.rider_id }[user.role];
  if (user.role !== 'admin' && owner !== user.id) fail(403, 'FORBIDDEN', 'Not your order');
  return o;
}

export function create(user, body, idempotencyKey) {
  check(idempotencyKey && idempotencyKey.length <= 200, 'Idempotency-Key header required');
  const { restaurant_id, items } = body;
  check(typeof restaurant_id === 'string', 'restaurant_id required');
  check(Array.isArray(items) && items.length > 0, 'items must be a non-empty array');
  for (const i of items) {
    check(typeof i?.name === 'string' && Number.isFinite(i.price) && i.price > 0 &&
      Number.isInteger(i.qty ?? 1) && (i.qty ?? 1) > 0, 'each item needs name, price > 0, qty');
  }
  const restaurant = get("SELECT * FROM users WHERE id = ? AND role = 'restaurant'", restaurant_id);
  check(restaurant, 'unknown restaurant_id');
  const customer = get('SELECT * FROM users WHERE id = ?', user.id);
  const drop = point(body.drop ?? { lat: customer.lat ?? restaurant.lat, lng: customer.lng ?? restaurant.lng }, 'drop');
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');

  return tx(() => {
    const seen = get('SELECT * FROM idempotency WHERE customer_id = ? AND key = ?', user.id, idempotencyKey);
    if (seen) {
      if (seen.hash !== hash) fail(422, 'IDEMPOTENCY_MISMATCH', 'Key was used with a different body');
      return { order: find(seen.order_id), replayed: true };
    }
    const id = `ord_${randomUUID().slice(0, 12)}`;
    const total = Math.round(items.reduce((s, i) => s + i.price * (i.qty ?? 1), 0) * 100) / 100;
    run(`INSERT INTO orders(id, customer_id, restaurant_id, status, total, items, drop_lat, drop_lng, created_at)
         VALUES (?,?,?,'PLACED',?,?,?,?,?)`,
      id, user.id, restaurant_id, total, JSON.stringify(items), drop.lat, drop.lng, Date.now());
    run('INSERT INTO idempotency VALUES (?,?,?,?)', user.id, idempotencyKey, hash, id);
    return { order: find(id), replayed: false };
  });
}

function allowed(user, o, to) {
  if (user.role === 'admin') return true;
  if (user.role === 'customer') return o.customer_id === user.id && to === 'CANCELLED';
  if (user.role === 'restaurant') {
    return o.restaurant_id === user.id && ['ACCEPTED', 'READY', 'CANCELLED'].includes(to);
  }
  return user.role === 'rider' && o.rider_id === user.id && ['PICKED_UP', 'DELIVERED'].includes(to);
}

export function transition(user, id, to) {
  check(Object.hasOwn(NEXT, to), 'unknown status');
  const order = tx(() => {
    const o = find(id);
    if (!allowed(user, o, to)) fail(403, 'FORBIDDEN', 'Your role cannot make this change');
    if (!NEXT[o.status].includes(to)) fail(409, 'ILLEGAL_TRANSITION', `Cannot go from ${o.status} to ${to}`);
    // Cancellation rules: customer only while PLACED, restaurant until READY, admin until pickup.
    if (to === 'CANCELLED' && ((user.role === 'customer' && o.status !== 'PLACED') ||
      (user.role === 'restaurant' && o.status === 'READY'))) {
      fail(409, 'CANNOT_CANCEL', `You cannot cancel a ${o.status} order`);
    }
    if (to === 'ACCEPTED' && o.payment_status !== 'PAID') fail(409, 'PAYMENT_REQUIRED', 'Order is not paid');
    if (to === 'PICKED_UP' && !o.rider_id) fail(409, 'NO_RIDER', 'No rider assigned');
    run('UPDATE orders SET status = ? WHERE id = ?', to, id);
    if (STAMP[to]) run(`UPDATE orders SET ${STAMP[to]} = ? WHERE id = ?`, Date.now(), id);
    if (to === 'READY') run('INSERT OR REPLACE INTO jobs VALUES (?, ?)', id, Date.now());
    if (to === 'CANCELLED') {
      run("UPDATE offers SET status = 'CANCELLED' WHERE order_id = ? AND status = 'PENDING'", id);
      run('DELETE FROM jobs WHERE order_id = ?', id);
      if (o.payment_status === 'PAID') run("UPDATE orders SET payment_status = 'REFUND_DUE' WHERE id = ?", id);
    }
    return find(id);
  });
  publish(id, 'status', { status: order.status, eta_seconds: eta(order) });
  return order;
}

export const activeFor = (riderId) =>
  all("SELECT * FROM orders WHERE rider_id = ? AND status IN ('READY','PICKED_UP')", riderId);
