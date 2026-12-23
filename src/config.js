const e = process.env;
if (e.NODE_ENV === 'production' && (!e.JWT_SECRET || e.JWT_SECRET.length < 32)) {
  throw new Error('JWT_SECRET must contain at least 32 characters in production');
}
if (e.NODE_ENV === 'production' && e.WEBHOOK_SECRET !== 'whsec_aiopen_r2_test') {
  throw new Error('WEBHOOK_SECRET must match the challenge deployment secret');
}

export const config = {
  port: Number(e.PORT || 3000),
  dbFile: e.DB_FILE || 'tomato.db',
  jwtSecret: e.JWT_SECRET || 'dev-only-secret',
  webhookSecret: e.WEBHOOK_SECRET || '',
  evalHooks: e.EVAL_HOOKS === 'true',
  adminPassword: e.ADMIN_PASSWORD || '',
  demoPassword: e.DEMO_PASSWORD || '',
  offerTtlMs: Number(e.OFFER_TTL_MS || 30_000),
  riderStaleMs: Number(e.RIDER_STALE_MS || 60_000),
  radiusKm: Number(e.DISPATCH_RADIUS_KM || 5),
  workerMs: Number(e.WORKER_INTERVAL_MS || 200),
  anthropicKey: e.ANTHROPIC_API_KEY || '',
  supportModel: e.SUPPORT_MODEL || 'claude-haiku-5-5',
};
