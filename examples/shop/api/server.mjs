import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { quote } from './pricing.mjs';
const db = new DatabaseSync('shop.sqlite');
db.exec(readFileSync('db/schema.sql', 'utf8'));
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const send = (status, data) =>
    res
      .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(data));
  if (path === '/ready') return send(200, { ready: true });
  if (path === '/')
    return res
      .writeHead(200, { 'content-type': 'text/html;charset=utf-8' })
      .end(readFileSync('web/index.html'));
  if (path === '/web/cart.js')
    return res.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync('web/cart.js'));
  if (req.method === 'POST' && ['/api/quote', '/api/orders'].includes(path)) {
    let raw = '';
    for await (const part of req) {
      raw += part;
      if (raw.length > 4096) break;
    }
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      return send(400, { error: 'json' });
    }
    const amount = quote(input?.quantity);
    if (amount === null) return send(422, { error: 'quantity' });
    if (path === '/api/quote') return send(200, { amount });
    if (typeof input.key !== 'string' || !input.key.length) return send(400, { error: 'key' });
    const row = db
      .prepare('INSERT OR IGNORE INTO orders(request_key, quantity, amount) VALUES (?,?,?)')
      .run(input.key, input.quantity, amount);
    if (!row.changes) return send(409, { error: 'duplicate' });
    return send(201, { id: row.lastInsertRowid, amount });
  }
  if (req.method === 'GET' && /^\/api\/orders\/\d+$/.test(path)) {
    const data = db
      .prepare('SELECT id, amount FROM orders WHERE id = ?')
      .get(Number(path.split('/').at(-1)));
    return send(data ? 200 : 404, data ?? {});
  }
  send(404, {});
});
server.listen(Number(process.env.FLOWCHECK_PORT ?? 4189), '127.0.0.1');
process.once('SIGTERM', () => {
  server.closeAllConnections();
  server.close();
  db.close();
});
