import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dbStep, mysqlIdentity, statement } from '../lib/database.mjs';
import { origin, resolveVars, validateConfig, urlFor } from '../lib/config.mjs';
import { httpStep } from '../lib/checks.mjs';
import { regression } from '../lib/runner.mjs';
import { sampleProject, freeUrl } from '../scripts/shop.mjs';

test('MySQL pinning is scoped to the selected database and never enables on-demand key retrieval', () => {
  const key = '-----BEGIN PUBLIC KEY-----\nfixture\n-----END PUBLIC KEY-----';
  const env = { FLOWCHECK_SHOP_SERVER_PUBLIC_KEY: key };
  assert.deepEqual(mysqlIdentity(env, 'FLOWCHECK_SHOP'), { serverPublicKey: key });
  assert.deepEqual(mysqlIdentity(env, 'FLOWCHECK_OTHER'), {});
  assert.throws(() => mysqlIdentity({ FLOWCHECK_SHOP_SERVER_PUBLIC_KEY: '' }, 'FLOWCHECK_SHOP'));
});

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fc-db-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function server(t) {
  let writes = 0;
  const srv = createServer(async (req, res) => {
    if (req.url === '/redirect') return res.writeHead(302, { location: '/write' }).end();
    if (req.url === '/write') writes++;
    if (req.url === '/timeout') return;
    if (req.url === '/large') return res.end('x'.repeat(1048580));
    if (req.url === '/post?item=7') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      if (req.headers.authorization !== 'Bearer never-expose' || JSON.parse(raw).order !== 7)
        return res.writeHead(400).end();
    }
    res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'secret-value' });
    res.end(JSON.stringify({ items: [{ id: 7, total: 80 }], private: 'never-expose', note: 'OK' }));
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  return {
    base: 'http://127.0.0.1:' + srv.address().port,
    vars: {},
    env: { FLOWCHECK_AUTH: 'Bearer never-expose' },
    options: {},
    writes: () => writes,
  };
}
test('independent HTTP • typed captures, query/body/headers and no raw credentials', async (t) => {
  const c = await server(t);
  const get = await httpStep(
    {
      method: 'GET',
      path: '/items',
      expect: { status: 200, fields: { 'items.0.total': 80, note: { op: 'contains', value: 'O' } } },
      save: { id: 'items.0.id' },
    },
    c,
  );
  assert(get.checks.every((x) => x.ok));
  assert.equal(c.vars.id, 7);
  const post = await httpStep(
    {
      method: 'POST',
      path: '/post',
      query: { item: '{{id}}' },
      json: { order: '{{id}}' },
      headersFromEnv: { Authorization: 'FLOWCHECK_AUTH' },
      expect: { status: 200, fields: { private: 'wrong' } },
    },
    c,
  );
  assert(post.checks[0].ok && !post.checks[1].ok);
  assert.doesNotMatch(JSON.stringify([get, post]), /never-expose|secret-value|wrong/);
});
test('HTTP • no redirect replay, timeouts and large bodies remain unverified', async (t) => {
  const c = await server(t);
  assert((await httpStep({ method: 'GET', path: '/redirect', expect: { status: 302 } }, c)).checks[0].ok);
  assert.equal(c.writes(), 0);
  await assert.rejects(
    httpStep({ method: 'GET', path: '/timeout', timeoutMs: 60, expect: { status: 200 } }, c),
    /超时/,
  );
  await assert.rejects(
    httpStep({ method: 'GET', path: '/large', expect: { status: 200, fields: { value: 1 } } }, c),
    /1 MiB/,
  );
});
test('origin and config validation prevent accidental cross-origin calls and malformed assertions', () => {
  assert.throws(() => origin({ baseUrl: 'https://test.example' }, {}));
  assert.equal(
    origin({ baseUrl: 'https://test.example' }, { allowOrigin: 'https://test.example' }),
    'https://test.example',
  );
  assert.throws(() => urlFor('http://localhost', '//example.org'));
  assert.throws(() => resolveVars('{{missing}}', {}));
  assert.throws(() =>
    validateConfig({
      cases: [
        {
          id: 'test',
          name: 'err',
          steps: [{ type: 'http', path: '/x', method: 'GET', expect: { status: 200, field: { a: 1 } } }],
        },
      ],
    }),
  );
  assert.throws(() =>
    validateConfig({
      cases: [
        {
          id: 'test',
          name: 'err',
          steps: [{ type: 'db', table: 'orders', database: 'missing', expect: { count: 1 } }],
        },
      ],
    }),
  );
});
test('SQLite reads an existing database, supports null and eventual consistency, never creates a missing file', async (t) => {
  const root = await temp(t),
    path = join(root, 'app.sqlite');
  const c = {
    root,
    vars: {},
    config: { databases: { local: { driver: 'sqlite', file: 'app.sqlite' } } },
    options: {},
  };
  const step = {
    type: 'db',
    database: 'local',
    table: 'orders',
    where: { tag: null },
    expect: { count: 1, row: { price: 80 } },
  };
  await assert.rejects(dbStep(step, c));
  await assert.rejects(readFile(path));
  const conn = new DatabaseSync(path);
  conn.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, tag TEXT, price INT)');
  setTimeout(() => conn.exec('INSERT INTO orders(tag,price) VALUES (NULL,80)'), 50);
  assert((await dbStep({ ...step, waitMs: 1200 }, c)).checks.every((x) => x.ok));
  assert(!(await dbStep({ ...step, expect: { count: 1, row: { price: 100 } } }, c)).checks[1].ok);
  conn.exec('INSERT INTO orders(tag,price) VALUES (NULL,90)');
  assert(!(await dbStep(step, c)).checks[0].ok);
  assert.equal(conn.prepare('SELECT count(*) AS n FROM orders').get().n, 2);
  conn.close();
  const elsewhere = await temp(t);
  await symlink(path, join(elsewhere, 'app.sqlite'));
  await assert.rejects(dbStep(step, { ...c, root: elsewhere }), /项目内/);
});
test('structured DB queries only use bound parameters and validated identifiers', () => {
  for (const driver of ['sqlite', 'mysql', 'postgres']) {
    const s = { table: 'orders', where: { tag: "O'Reilly" }, expect: { count: 1 } };
    const query = statement(driver, s, {});
    assert(!query.sql.includes("O'Reilly"));
    assert.equal(query.params[0], "O'Reilly");
    assert.throws(() => statement(driver, { ...s, table: 'orders; invalid' }, {}));
    assert.throws(() => statement(driver, { ...s, where: { 'a b': 1 } }, {}));
  }
});
test('no write without --writes, blocked steps and invalid plans never pass', async (t) => {
  const { root } = await sampleProject();
  t.after(() => rm(root, { recursive: true, force: true }));
  const r = await regression(root, { ids: ['checkout', 'control', 'pricing', 'cart'] });
  assert.equal(r.exit, 2);
  assert.equal(r.data.rounds[0].counts.BLOCKED, 4);
  const text = await readFile(join(r.dir, 'report.html'), 'utf8');
  assert.match(text, /未完成/);
  const cfg = JSON.parse(await readFile(join(root, 'flowcheck.json')));
  cfg.cases[0].name = '修改过的用例';
  await writeFile(join(root, 'flowcheck.json'), JSON.stringify(cfg));
  await assert.rejects(regression(root, { run: r.data.id }), /已变化/);
});
test('one repair hook then original independent HTTP, DB and unit tests rerun after service restart', async (t) => {
  const app = await sampleProject();
  t.after(() => rm(app.root, { recursive: true, force: true }));
  let calls = 0;
  const result = await regression(
    app.root,
    {
      ids: ['checkout', 'pricing', 'control', 'reject'],
      fix: true,
      start: true,
      writes: true,
      projectTests: true,
      url: await freeUrl(),
    },
    async ({ prompt }) => {
      calls++;
      assert(prompt.includes('实际 100') && prompt.includes('shop.orders'));
      await app.restore();
    },
  );
  assert.equal(calls, 1);
  assert.equal(result.exit, 0);
  const [a, b] = result.data.rounds;
  assert.equal(a.counts.FAIL, 2);
  assert.equal(b.counts.PASS, 4);
  assert.deepEqual(
    a.cases.map((c) => c.id),
    b.cases.map((c) => c.id),
  );
  assert.equal(a.cases[1].steps[1].status, 'FAIL');
  assert.equal(a.cases[1].steps[2].status, 'FAIL');
  const db = new DatabaseSync(join(app.root, 'shop.sqlite'), { readOnly: true });
  assert.deepEqual(
    db
      .prepare('SELECT amount FROM orders ORDER BY id')
      .all()
      .map((r) => r.amount),
    [100, 80],
  );
  db.close();
});
test('repair hook cannot silently change assertions', async (t) => {
  const app = await sampleProject();
  t.after(() => rm(app.root, { recursive: true, force: true }));
  const path = join(app.root, 'flowcheck.json');
  const r = await regression(app.root, { ids: ['pricing'], projectTests: true, fix: true }, async () => {
    const config = JSON.parse(await readFile(path));
    config.cases[0].steps[0].argv = ['node', '-v'];
    await writeFile(path, JSON.stringify(config));
  });
  assert.equal(r.exit, 1);
  assert.equal(r.data.rounds.length, 1);
  assert.match(r.note, /已变化/);
});
test('non-repeatable POST prevents automatic repair or replay', async (t) => {
  const root = await temp(t),
    c = await server(t);
  const config = {
    baseUrl: c.base,
    cases: [
      {
        id: 'create',
        name: '<img onerror=x>',
        steps: [{ type: 'http', method: 'POST', path: '/write', expect: { status: 201 } }],
      },
    ],
  };
  await writeFile(join(root, 'flowcheck.json'), JSON.stringify(config));
  let calls = 0;
  const r = await regression(root, { all: true, writes: true, fix: true }, async () => {
    calls++;
  });
  assert.equal(calls, 0);
  assert.equal(c.writes(), 1);
  assert.match(r.note, /未声明/);
  await assert.rejects(regression(root, { run: r.data.id, writes: true }), /未声明/);
  assert.doesNotMatch(await readFile(join(r.dir, 'report.html'), 'utf8'), /<img onerror/);
});
