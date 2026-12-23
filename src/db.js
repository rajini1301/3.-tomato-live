import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

export const db = new DatabaseSync(config.dbFile);
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, role TEXT NOT NULL, email TEXT UNIQUE, password TEXT,
  capacity INTEGER NOT NULL DEFAULT 1, lat REAL, lng REAL);
CREATE TABLE IF NOT EXISTS orders(
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, restaurant_id TEXT NOT NULL, rider_id TEXT,
  status TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'PENDING', total REAL NOT NULL,
  items TEXT NOT NULL, drop_lat REAL NOT NULL, drop_lng REAL NOT NULL,
  created_at INTEGER, accepted_at INTEGER, ready_at INTEGER, assigned_at INTEGER,
  picked_up_at INTEGER, delivered_at INTEGER);
CREATE INDEX IF NOT EXISTS orders_rider ON orders(rider_id, status);
CREATE TABLE IF NOT EXISTS idempotency(
  customer_id TEXT, key TEXT, hash TEXT, order_id TEXT, PRIMARY KEY(customer_id, key));
CREATE TABLE IF NOT EXISTS offers(
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, rider_id TEXT NOT NULL,
  status TEXT NOT NULL, expires_at INTEGER NOT NULL);
-- The database itself forbids two live offers for one order.
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_offer ON offers(order_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS offers_rider ON offers(rider_id, status);
CREATE INDEX IF NOT EXISTS offers_order ON offers(order_id, rider_id);
CREATE TABLE IF NOT EXISTS jobs(order_id TEXT PRIMARY KEY, run_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payment_events(id TEXT PRIMARY KEY, order_id TEXT, received_at INTEGER);
`);

export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

/** fn must be synchronous, so nothing can interleave inside the transaction. */
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
