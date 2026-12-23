const op = (summary, body, params = []) => ({
  summary, parameters: params,
  ...(body && { requestBody: { content: { 'application/json': { example: body } } } }),
  responses: { 200: { description: 'OK' }, default: { description: '{"error":{"code","message"}}' } },
});
const p = (name, where = 'path') => ({ name, in: where, required: true, schema: { type: 'string' } });
const loc = { lat: 17.385, lng: 78.4867 };

export const openapi = {
  openapi: '3.0.3',
  info: { title: 'Tomato Live', version: '1.0.0' },
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
  security: [{ bearer: [] }],
  paths: {
    '/api/auth/register': { post: { ...op('Register', { role: 'customer', email: 'a@b.test', password: 'password123' }), security: [] } },
    '/api/auth/login': { post: { ...op('Login', { email: 'a@b.test', password: 'password123' }), security: [] } },
    '/api/orders': { post: op('Create order (customer)', { restaurant_id: 'res_x', items: [{ name: 'Biryani', price: 250, qty: 1 }], drop: loc }, [p('Idempotency-Key', 'header')]) },
    '/api/orders/{id}': { get: op('Get order', null, [p('id')]) },
    '/api/orders/{id}/status': { post: op('Change status', { status: 'ACCEPTED' }, [p('id')]) },
    '/api/orders/{id}/track': { get: op('SSE events: snapshot, status, location', null, [p('id')]) },
    '/api/riders/{id}/location': { post: op('Location ping', loc, [p('id')]) },
    '/api/riders/{id}/offers': { get: op('Open offers', null, [p('id')]) },
    '/api/riders/{id}/offers/{offerId}/accept': { post: op('Accept offer', null, [p('id'), p('offerId')]) },
    '/api/payments/webhook': { post: { ...op('Signed payment webhook', { id: 'evt_1', type: 'payment.succeeded', data: { order_id: 'ord_x', amount: 250 } }, [p('X-Signature', 'header')]), security: [] } },
    '/api/support/ask': { post: op('AI support', { question: 'Where is my order?', order_id: 'ord_x' }) },
    '/api/admin/delays': { get: op('Delay reasons (admin)') },
    '/api/eval/actors': { post: { ...op('Test actors (EVAL_HOOKS=true)', { riders: 1, restaurants: 1, customers: 1, near: loc, rider_capacity: 2 }), security: [] } },
  },
};

export const docsHtml = `<!doctype html><meta charset="utf-8"><title>Tomato Live API</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui.css">
<div id="ui"></div>
<script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({ url: '/openapi.json', dom_id: '#ui' })</script>`;
