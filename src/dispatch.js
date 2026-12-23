import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { all, get, run, tx } from './db.js';
import { fail } from './errors.js';
import { nearby, sweepOffline } from './geo.js';
import { eta, find } from './orders.js';
import { publish } from './realtime.js';

const RETRY_MS = 2000;
const COOLDOWN_MS = 60_000; // before a rider who ignored an offer is asked again

const activeCount = (riderId) => get(
  "SELECT COUNT(*) n FROM orders WHERE rider_id = ? AND status IN ('READY','PICKED_UP')", riderId).n;
const pendingCount = (riderId) => get(
  "SELECT COUNT(*) n FROM offers WHERE rider_id = ? AND status = 'PENDING' AND expires_at > ?", riderId, Date.now()).n;

function offerNext(orderId) {
  tx(() => {
    const o = get('SELECT * FROM orders WHERE id = ?', orderId);
    if (!o || o.status !== 'READY' || o.rider_id) return run('DELETE FROM jobs WHERE order_id = ?', orderId);
    if (get("SELECT 1 FROM offers WHERE order_id = ? AND status = 'PENDING'", orderId)) return;
    const restaurant = get('SELECT lat, lng FROM users WHERE id = ?', o.restaurant_id);
    for (const { id } of nearby(restaurant, config.radiusKm)) {
      const rider = get("SELECT capacity FROM users WHERE id = ? AND role = 'rider'", id);
      // Pending offers reserve capacity, so a rider is never over-offered.
      if (!rider || activeCount(id) + pendingCount(id) >= rider.capacity) continue;
      if (get('SELECT 1 FROM offers WHERE order_id = ? AND rider_id = ? AND expires_at > ?',
        orderId, id, Date.now() - COOLDOWN_MS)) continue;
      const expires = Date.now() + config.offerTtlMs;
      run("INSERT INTO offers VALUES (?,?,?,'PENDING',?)", `off_${randomUUID().slice(0, 12)}`, orderId, id, expires);
      return run('UPDATE jobs SET run_at = ? WHERE order_id = ?', expires, orderId);
    }
    run('UPDATE jobs SET run_at = ? WHERE order_id = ?', Date.now() + RETRY_MS, orderId);
  });
}

export function tick() {
  sweepOffline();
  run("UPDATE offers SET status = 'EXPIRED' WHERE status = 'PENDING' AND expires_at <= ?", Date.now());
  for (const { order_id } of all('SELECT order_id FROM jobs WHERE run_at <= ? ORDER BY run_at LIMIT 200', Date.now())) {
    offerNext(order_id);
  }
}

export function offersFor(riderId) {
  return all("SELECT id offer_id, order_id FROM offers WHERE rider_id = ? AND status = 'PENDING' AND expires_at > ?",
    riderId, Date.now());
}

export function accept(riderId, offerId) {
  const result = tx(() => {
    const offer = get('SELECT * FROM offers WHERE id = ? AND rider_id = ?', offerId, riderId);
    if (!offer) fail(404, 'NOT_FOUND', 'Offer not found');
    const o = find(offer.order_id);
    if (offer.status === 'ACCEPTED' && o.rider_id === riderId) return { order: o, fresh: false };
    if (offer.status === 'EXPIRED' || offer.expires_at <= Date.now()) fail(410, 'OFFER_EXPIRED', 'Offer has expired');
    if (offer.status !== 'PENDING' || o.status !== 'READY') fail(409, 'OFFER_UNAVAILABLE', 'Offer is no longer open');
    const { capacity } = get('SELECT capacity FROM users WHERE id = ?', riderId);
    if (activeCount(riderId) >= capacity) fail(409, 'AT_CAPACITY', 'Rider is at capacity');
    // Compare-and-set: succeeds only while the order has no rider.
    const won = run('UPDATE orders SET rider_id = ?, assigned_at = ? WHERE id = ? AND rider_id IS NULL',
      riderId, Date.now(), o.id);
    if (!won.changes) fail(409, 'ALREADY_ASSIGNED', 'Order already has a rider');
    run("UPDATE offers SET status = 'ACCEPTED' WHERE id = ?", offerId);
    run('DELETE FROM jobs WHERE order_id = ?', o.id);
    return { order: find(o.id), fresh: true };
  });
  if (result.fresh) {
    publish(result.order.id, 'status', { status: result.order.status, rider_id: riderId, eta_seconds: eta(result.order) });
  }
  return result.order;
}

export function startWorker() {
  return setInterval(() => {
    try { tick(); } catch (err) { console.error('dispatch worker', err); }
  }, config.workerMs);
}
