import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { get, run, tx } from './db.js';
import { check, fail } from './errors.js';
import { find } from './orders.js';

const TOLERANCE_S = 300;

export function verify(header, raw, secret = config.webhookSecret) {
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=')));
  const { t, v1 = '' } = parts;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex');
  const given = Buffer.from(v1);
  const valid = secret && /^\d+$/.test(t || '') && given.length === expected.length &&
    timingSafeEqual(given, Buffer.from(expected));
  if (!valid) fail(401, 'BAD_SIGNATURE', 'Invalid webhook signature');
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_S) fail(401, 'STALE_SIGNATURE', 'Timestamp outside tolerance');
}

export function handle(event) {
  check(typeof event.id === 'string' && event.type === 'payment.succeeded', 'unsupported event');
  const { order_id, amount } = event.data || {};
  check(typeof order_id === 'string' && Number.isFinite(amount), 'data.order_id and data.amount required');
  return tx(() => {
    if (get('SELECT 1 FROM payment_events WHERE id = ?', event.id)) return { received: true, duplicate: true };
    const o = find(order_id);
    if (Math.abs(amount - o.total) > 0.001) fail(422, 'AMOUNT_MISMATCH', 'Amount does not match order total');
    run('INSERT INTO payment_events VALUES (?,?,?)', event.id, order_id, Date.now());
    if (o.payment_status === 'PENDING') {
      run('UPDATE orders SET payment_status = ? WHERE id = ?',
        o.status === 'CANCELLED' ? 'REFUND_DUE' : 'PAID', order_id);
    }
    return { received: true, duplicate: false };
  });
}
