import { config } from './config.js';
import { all, get } from './db.js';
import { check, fail } from './errors.js';
import { canSee, eta, find } from './orders.js';

const mins = (from, to = Date.now()) => (from ? Math.round((to - from) / 60000) : 0);

export function delayReason(o) {
  if (o.status === 'CANCELLED') return 'CANCELLED';
  const end = o.delivered_at || Date.now();
  if (o.status === 'PLACED') {
    if (mins(o.created_at) < 5) return 'ON_TIME';
    return o.payment_status === 'PAID' ? 'RESTAURANT_NOT_ACCEPTED' : 'PAYMENT_PENDING';
  }
  if (mins(o.accepted_at, o.ready_at || end) > 20) return 'KITCHEN_DELAY';
  if (o.ready_at && mins(o.ready_at, o.assigned_at || end) > 3) return 'NO_RIDER_AVAILABLE';
  if (o.assigned_at && mins(o.assigned_at, o.picked_up_at || end) > 15) return 'PICKUP_DELAY';
  if (o.picked_up_at && mins(o.picked_up_at, end) > 30) return 'TRANSIT_DELAY';
  return 'ON_TIME';
}

const EXPLAIN = {
  ON_TIME: 'The records show no delay.',
  CANCELLED: 'The order was cancelled.',
  PAYMENT_PENDING: 'We have not received payment confirmation.',
  RESTAURANT_NOT_ACCEPTED: 'The restaurant has not accepted it yet.',
  KITCHEN_DELAY: 'The kitchen is taking longer than usual.',
  NO_RIDER_AVAILABLE: 'It took longer than usual to find a rider.',
  PICKUP_DELAY: 'Pickup by the rider is taking longer than usual.',
  TRANSIT_DELAY: 'The trip to you is taking longer than usual.',
};

const tools = {
  get_order_status: (o) => ({ order_id: o.id, status: o.status, payment_status: o.payment_status,
    rider_assigned: Boolean(o.rider_id), eta_seconds: eta(o) }),
  get_delay_reason: (o) => ({ order_id: o.id, reason: delayReason(o), explanation: EXPLAIN[delayReason(o)] }),
};

function template(o, used) {
  const status = tools.get_order_status(o);
  const delay = tools.get_delay_reason(o);
  used.add('get_order_status');
  used.add('get_delay_reason');
  const e = status.eta_seconds;
  const answer = `Order ${status.order_id} is ${status.status}. ${delay.explanation}` +
    (e == null ? '' : ` Estimated arrival in about ${Math.max(1, Math.round(e / 60))} minutes.`);
  return answer;
}

async function askModel(question, order, used) {
  const messages = [{ role: 'user', content: question }];
  const schema = { type: 'object', properties: {} };
  for (let turn = 0; turn < 4; turn++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/json', 'x-api-key': config.anthropicKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: config.supportModel, max_tokens: 500, messages,
        system: 'You are food delivery support for one order. Call the tools first and state only facts they return. Write the status exactly as returned.',
        tools: Object.keys(tools).map((name) => ({ name, description: name.replaceAll('_', ' '), input_schema: schema })),
      }),
    });
    if (!res.ok) throw new Error(`model ${res.status}`);
    const data = await res.json();
    const calls = data.content.filter((c) => c.type === 'tool_use');
    if (!calls.length) return data.content.filter((c) => c.type === 'text').map((c) => c.text).join('');
    messages.push({ role: 'assistant', content: data.content });
    messages.push({ role: 'user', content: calls.map((c) => {
      used.add(c.name);
      return { type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(tools[c.name]?.(find(order.id)) ?? {}) };
    }) });
  }
  throw new Error('too many tool turns');
}

// Rejects an answer that names any status other than the real one.
export function grounded(answer, status) {
  const other = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'].filter((s) => s !== status);
  return !other.some((s) => new RegExp(`\\b${s.replace('_', '[ _]')}\\b`, 'i').test(answer));
}

export async function ask(user, { question, order_id }) {
  check(typeof question === 'string' && question.length > 0 && question.length <= 500, 'question required (max 500 chars)');
  const order = order_id ? canSee(user, find(order_id))
    : get('SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1', user.id);
  if (!order) fail(404, 'NOT_FOUND', 'No order found');
  const used = new Set();
  let answer;
  if (config.anthropicKey) {
    try {
      const text = await askModel(question, order, used);
      if (used.size && grounded(text, find(order.id).status)) answer = text;
    } catch (err) { console.error('support model', err.message); }
  }
  const fresh = find(order.id);
  const source = answer ? 'model' : 'template';
  if (!answer) answer = template(fresh, used);
  return { answer, source, order_id: fresh.id, status: fresh.status,
    delay_reason: delayReason(fresh), tools_used: [...used] };
}

export const delayReport = () => all("SELECT * FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')")
  .map((o) => ({ order_id: o.id, status: o.status, delay_reason: delayReason(o) }))
  .filter((r) => r.delay_reason !== 'ON_TIME');
