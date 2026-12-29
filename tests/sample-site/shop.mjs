// A small order API with an OpenAPI document. POST /shop/bug {"on": true} takes away the check of the quantity. Turning it off also removes the orders that slipped through.
const status = (description, schema) => ({ description, ...(schema && { content: { 'application/json': { schema } } }) });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const failed = { 400: status('Wrong request', ref('Error')), 401: status('Not signed in', ref('Error')) };
const id = { name: 'orderId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } };
export const openapi = {
  openapi: '3.0.3', info: { title: 'Sample Shop', version: '1.0.0' }, servers: [{ url: 'http://sample-site:4000/shop' }], security: [{ token: [] }],
  paths: {
    '/health': { get: { tags: ['Health'], summary: 'Service health', security: [], responses: { 200: status('Alive', { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['up'] } } }) } } },
    '/orders': {
      get: { tags: ['Orders'], summary: 'List orders', parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }], responses: { 200: status('Orders', { type: 'array', items: ref('Order') }), ...failed } },
      post: { tags: ['Orders'], summary: 'Create an order', requestBody: { required: true, content: { 'application/json': { schema: ref('NewOrder') } } }, responses: { 201: status('Created', ref('Order')), ...failed } },
    },
    '/orders/{orderId}': {
      parameters: [id],
      get: { tags: ['Orders'], summary: 'Read an order', responses: { 200: status('Order', ref('Order')), 401: failed[401], 404: status('Unknown', ref('Error')) } },
      put: { tags: ['Orders'], summary: 'Change an order', requestBody: { required: true, content: { 'application/json': { schema: ref('NewOrder') } } }, responses: { 200: status('Changed', ref('Order')), ...failed, 404: status('Unknown', ref('Error')) } },
      delete: { tags: ['Orders'], summary: 'Cancel an order', responses: { 204: status('Cancelled'), 401: failed[401], 404: status('Unknown', ref('Error')) } },
    },
  },
  components: {
    securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
    schemas: {
      NewOrder: { type: 'object', required: ['email', 'size', 'quantity'], properties: { email: { type: 'string', format: 'email' }, size: { type: 'string', enum: ['small', 'large'] }, quantity: { type: 'integer', minimum: 1, maximum: 10 }, note: { type: 'string', maxLength: 40, nullable: true } } },
      Order: { allOf: [ref('NewOrder'), { type: 'object', required: ['id'], properties: { id: { type: 'integer', readOnly: true } } }] },
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
    },
  },
};

const orders = new Map();
let next = 1, bug = false;
const wrong = (o) => typeof o !== 'object' || o === null ? 'body' : !/^[^@\s]+@[^@\s]+\.\w+$/.test(o.email) ? 'email' : !['small', 'large'].includes(o.size) ? 'size'
  : !Number.isInteger(o.quantity) || !bug && (o.quantity < 1 || o.quantity > 10) ? 'quantity' : o.note !== undefined && o.note !== null && (typeof o.note !== 'string' || o.note.length > 40) ? 'note' : '';

/** Answers a request below /shop. */
export function shop(req, url, body, signedIn, json) {
  const path = url.pathname.slice(5);
  if (path === '/bug') { bug = JSON.parse(body).on; if (!bug) for (const [n, o] of orders) if (wrong(o)) orders.delete(n); return json(200, { bug }); }
  if (path === '/openapi.json') return json(200, openapi);
  if (path === '/health') return json(200, { status: 'up' });
  if (path === '/count') return json(200, { orders: orders.size, last: next - 1 });
  if (!signedIn) return json(401, { error: 'sign in first' });
  let data;
  if (body) try { data = JSON.parse(body); } catch { return json(400, { error: 'not JSON' }); }
  if (path === '/orders' && req.method === 'GET') { const limit = Number(url.searchParams.get('limit') ?? 100); return Number.isInteger(limit) && limit >= 1 && limit <= 100 ? json(200, [...orders.values()].slice(-limit)) : json(400, { error: 'limit' }); }
  if (path === '/orders' && req.method === 'POST') { const e = wrong(data); if (e) return json(400, { error: e }); const order = { ...data, id: next++ }; orders.set(order.id, order); return json(201, order); }
  const id = Number(/^\/orders\/(\d+)$/.exec(path)?.[1]);
  if (!orders.has(id)) return json(404, { error: 'not found' });
  if (req.method === 'GET') return json(200, orders.get(id));
  if (req.method === 'PUT') { const e = wrong(data); if (e) return json(400, { error: e }); orders.set(id, { ...data, id }); return json(200, orders.get(id)); }
  if (req.method === 'DELETE') { orders.delete(id); return json(204, ''); }
  return json(405, { error: 'method' });
}
