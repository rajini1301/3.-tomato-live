import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { get, run } from './db.js';
import { check, fail, point } from './errors.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = (data) => createHmac('sha256', config.jwtSecret).update(data).digest('base64url');
const safeEqual = (a, b) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function token(user) {
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: user.id, role: user.role, exp: Math.floor(Date.now() / 1000) + 7 * 86400 })}`;
  return `${body}.${sign(body)}`;
}

export function authenticate(raw) {
  const parts = String(raw || '').split('.');
  if (parts.length !== 3 || parts.some((part) => !part)) {
    fail(401, 'UNAUTHORIZED', 'Missing or invalid token');
  }
  const [h, p, s] = parts;
  if (!safeEqual(s, sign(`${h}.${p}`))) fail(401, 'UNAUTHORIZED', 'Missing or invalid token');

  let header, claims;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString());
    claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  } catch {
    fail(401, 'UNAUTHORIZED', 'Malformed token');
  }
  if (header?.alg !== 'HS256' || header?.typ !== 'JWT' ||
      typeof claims?.sub !== 'string' || !claims.sub ||
      !['customer', 'restaurant', 'rider', 'admin'].includes(claims.role) ||
      !Number.isFinite(claims.exp)) {
    fail(401, 'UNAUTHORIZED', 'Invalid token claims');
  }
  if (claims.exp <= Date.now() / 1000) fail(401, 'UNAUTHORIZED', 'Token expired');
  return { id: claims.sub, role: claims.role };
}

const hash = (password, salt = randomBytes(16).toString('hex')) =>
  `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;

export function createUser({ role, email = null, password = null, capacity = 1, location = null }) {
  const id = `${role.slice(0, 3)}_${randomUUID().slice(0, 12)}`;
  run('INSERT INTO users VALUES (?,?,?,?,?,?,?)', id, role, email,
    password && hash(password), capacity, location?.lat ?? null, location?.lng ?? null);
  return { id, role, capacity };
}

export function register(body) {
  const { role, email, password, capacity = 1 } = body;
  check(['customer', 'restaurant', 'rider'].includes(role), 'role must be customer, restaurant or rider');
  check(typeof email === 'string' && email.includes('@'), 'valid email required');
  check(typeof password === 'string' && password.length >= 8, 'password needs 8+ characters');
  check(Number.isInteger(capacity) && capacity >= 1 && capacity <= 5, 'capacity must be 1-5');
  // Restaurants need a location: dispatch searches around it.
  const location = body.location || role === 'restaurant' ? point(body.location, 'location') : null;
  if (get('SELECT 1 FROM users WHERE email = ?', email)) fail(409, 'EMAIL_TAKEN', 'Email already registered');
  const user = createUser({ role, email, password, capacity, location });
  return { id: user.id, role, token: token(user) };
}

export function login({ email, password }) {
  check(typeof email === 'string' && typeof password === 'string', 'email and password required');
  const user = get('SELECT * FROM users WHERE email = ?', email);
  const ok = user?.password && safeEqual(hash(password, user.password.split(':')[0]), user.password);
  if (!ok) fail(401, 'UNAUTHORIZED', 'Wrong email or password');
  return { id: user.id, role: user.role, token: token(user) };
}

export function seed() {
  const accounts = [['admin', config.adminPassword], ['customer', config.demoPassword],
    ['restaurant', config.demoPassword], ['rider', config.demoPassword]];
  for (const [role, password] of accounts) {
    const email = `${role}@demo.test`;
    if (password && !get('SELECT 1 FROM users WHERE email = ?', email)) {
      createUser({ role, email, password, location: { lat: 17.385, lng: 78.4867 } });
    }
  }
}
