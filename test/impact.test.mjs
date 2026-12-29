import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { analyze, selection, signals } from '../lib/impact.mjs';

async function project(t, sources) {
  const root = await mkdtemp(join(tmpdir(), 'fc-graph-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root },
    );
  const put = async (f, source) => {
    await mkdir(dirname(join(root, f)), { recursive: true });
    await writeFile(join(root, f), source);
  };
  git('init', '-q');
  for (const [f, text] of Object.entries(sources)) await put(f, text);
  git('add', '.');
  git('commit', '-qm', 'fixture');
  return { root, git, put };
}
const plans = {
  cases: [
    { id: 'orders', steps: [{ type: 'http', method: 'GET', path: '/api/orders/123' }] },
    { id: 'cart', steps: [{ type: 'web', api: [{ method: 'GET', path: '/api/orders/:id' }] }] },
    { id: 'table', steps: [{ type: 'db', table: 'orders' }] },
    { id: 'private', steps: [{ type: 'http', method: 'GET', path: '/api/account' }] },
  ],
};
const frontend = {
  'src/pages/Order.vue': "<script>import {load} from '@/clients/orders'</script>",
  'src/clients/orders.ts': 'export const load = id => fetch(`/api/orders/${id}`)',
  'src/pages/Profile.jsx': "fetch('/api/account')",
  'db/migration.sql': 'CREATE TABLE orders (id INTEGER PRIMARY KEY, amount INT)',
};
const stack = {
  ...frontend,
  'api/policy.json': '{"discount":20}',
  'api/prices.ts': "import rule from './policy.json'; export const quote = rule.discount",
  'api/orders.ts':
    "import { quote } from './prices.js';router.get('/api/orders/:id', handler); db.query('SELECT amount FROM orders')",
  'tests/orders.test.ts': "import {quote} from '../api/prices.js';",
};
test('Node • changed pricing policy reaches API, table, page and existing test, not profile', async (t) => {
  const { root, put, git } = await project(t, stack);
  await put('api/policy.json', '{"discount":10}');
  git('add', 'api/policy.json');
  await put('.env', 'DO_NOT_EXPOSE');
  const graph = await analyze(root);
  const files = graph.affected.map((x) => x.file);
  for (const f of ['src/pages/Order.vue', 'tests/orders.test.ts', 'db/migration.sql', 'api/orders.ts'])
    assert(files.includes(f), f);
  assert(!files.includes('src/pages/Profile.jsx'));
  assert.deepEqual(graph.changed, ['api/policy.json']);
  assert.deepEqual(selection(plans, graph).ids, ['orders', 'cart', 'table']);
});
test('front-end only • Vue → typed client → backend → SQL', async (t) => {
  const { root } = await project(t, stack);
  const graph = await analyze(root, { files: ['src/pages/Order.vue'] });
  assert(graph.affected.some((x) => x.file === 'api/orders.ts'));
  assert(graph.tables.includes('orders'));
  assert(!graph.endpoints.includes('GET /api/account'));
});
test('Python • relative imports and FastAPI prefix with dynamic identifier', async (t) => {
  const { root, put } = await project(t, {
    ...frontend,
    'api/rules.py': 'def price(): return 1',
    'api/router.py':
      "from .rules import price\nrouter=APIRouter(prefix='/api')\n@router.get('/orders/{id}')\ndef item(id): return db.execute('SELECT * FROM orders')",
  });
  await put('api/rules.py', 'def price(): return 2');
  const graph = await analyze(root);
  assert(graph.affected.some((x) => x.file === 'src/pages/Order.vue'));
  assert.deepEqual(graph.tables, ['orders']);
  assert(graph.endpoints.includes('GET /api/orders/:id'));
});
test('Java • Spring MVC base route, service and entity references', async (t) => {
  const { root } = await project(t, {
    ...frontend,
    'backend/OrderController.java':
      '@RequestMapping("/api/orders") class OrderController { OrderService svc; @GetMapping("/{id}") Order get() {return svc.get();}}',
    'backend/OrderService.java': 'class OrderService { private Order entity; }',
    'backend/Order.java': '@Table(name="orders") class Order {}',
  });
  const graph = await analyze(root, { files: ['backend/OrderService.java'] });
  assert(graph.affected.some((x) => x.file === 'src/pages/Order.vue'));
  assert(graph.endpoints.includes('GET /api/orders/:id'));
  assert(graph.tables.includes('orders'));
});
test('SQL-only impact, deleted route, untracked module and explicit commit baseline', async (t) => {
  const { root, put } = await project(t, stack);
  const fromSql = await analyze(root, { files: ['db/migration.sql'] });
  assert(fromSql.affected.some((x) => x.file === 'src/pages/Order.vue'));
  await unlink(join(root, 'api/orders.ts'));
  await put('new.py', 'pass');
  const graph = await analyze(root, { base: 'HEAD' });
  assert.deepEqual(graph.changed.sort(), ['api/orders.ts', 'new.py']);
  assert(graph.endpoints.includes('GET /api/orders/:id'));
  assert(graph.affected.some((x) => x.file === 'src/pages/Order.vue'));
  await assert.rejects(analyze(root, { files: ['../hidden'] }));
});
test('old and new endpoint names, explicit unmapped change broadens scope', async (t) => {
  const { root, put } = await project(t, stack);
  await put('api/orders.ts', "router.get('/api/receipts/:id',f)");
  const graph = await analyze(root);
  for (const v of ['GET /api/receipts/:id', 'GET /api/orders/:id']) assert(graph.endpoints.includes(v));
  assert.equal(selection(plans, await analyze(root, { files: ['new.rs'] })).ids.length, 4);
  assert.deepEqual(signals("from package import api\nimport {x} from 'node:fs'", 'a.py').tables, []);
});

test('whole-page selection includes linked independent requests and controls, not unrelated pages', () => {
  const config = {
    cases: [
      {
        id: 'screen',
        steps: [{ type: 'web', path: '/orders', api: [{ method: 'GET', path: '/orders/:id' }] }],
      },
      { id: 'lookup', steps: [{ type: 'http', method: 'GET', path: '/orders/{{id}}' }] },
      { id: 'other', steps: [{ type: 'web', path: '/notifications' }] },
    ],
  };
  assert.deepEqual(selection(config, null, { page: '/orders' }).ids, ['screen', 'lookup']);
  assert.throws(() => selection(config, null, { page: '/cart' }));
  assert.deepEqual(signals('SELECT id FROM "orders"', 'metric.sql').tables, ['orders']);
});
