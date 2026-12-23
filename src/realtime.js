const subscribers = new Map(); // orderId -> Set<response>

const write = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

export function subscribe(orderId, req, res, snapshot) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  write(res, 'snapshot', snapshot);
  if (!subscribers.has(orderId)) subscribers.set(orderId, new Set());
  subscribers.get(orderId).add(res);
  const beat = setInterval(() => res.write(': ping\n\n'), 15_000);
  res.on('close', () => {
    clearInterval(beat);
    subscribers.get(orderId)?.delete(res);
    if (!subscribers.get(orderId)?.size) subscribers.delete(orderId);
  });
}

export function publish(orderId, event, data) {
  for (const res of subscribers.get(orderId) || []) write(res, event, data);
}
