import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sampleProject, freeUrl } from '../scripts/shop.mjs';
import { regression } from '../lib/runner.mjs';
test('Chrome • backend-only change affects cart, HTTP and persisted amount, same five cases retest', async (t) => {
  const app = await sampleProject();
  t.after(() => rm(app.root, { recursive: true, force: true }));
  const options = { start: true, writes: true, projectTests: true, ui: 'headless', url: await freeUrl() };
  const first = await regression(app.root, options);
  const a = first.data.rounds[0];
  assert.equal(a.counts.FAIL, 3);
  assert.equal(a.counts.PASS, 2);
  const cart = a.cases.find((c) => c.id === 'cart').steps[0];
  assert.equal(cart.driver, 'headless');
  assert.equal(cart.observed, true);
  assert(cart.checks.some((x) => !x.ok && x.label.includes('POST /api/quote')));
  assert(cart.checks.some((x) => !x.ok && x.label.includes('#amount')));
  assert.equal(first.data.impact.changed[0], 'api/pricing.mjs');
  assert.equal(first.data.selection.fallback, false);
  await app.restore();
  const final = await regression(app.root, { ...options, run: first.data.id });
  assert.equal(final.data.planId, first.data.planId);
  assert.equal(final.data.rounds[1].counts.PASS, 5);
  const report = await readFile(join(final.dir, 'report.html'), 'utf8');
  assert.match(report, /实际 100/);
  assert.match(report, /5 \/ 5/);
  const firstSaved = JSON.parse(await readFile(join(first.dir, 'report.json')));
  assert.equal(firstSaved.rounds.length, 1);
});

test('automatic retest repeats the same real browser action with a controlled repair hook', async (t) => {
  const app = await sampleProject();
  t.after(() => rm(app.root, { recursive: true, force: true }));
  let calls = 0;
  const result = await regression(
    app.root,
    { ids: ['cart'], url: await freeUrl(), ui: 'headless', writes: true, start: true, fix: true },
    async ({ prompt }) => {
      calls++;
      assert.match(prompt, /#amount/);
      assert.match(prompt, /POST \/api\/quote/);
      await app.restore();
    },
  );
  assert.equal(calls, 1);
  assert.equal(result.exit, 0);
  assert.deepEqual(
    result.data.rounds.map((r) => r.status),
    ['FAIL', 'PASS'],
  );
  for (const round of result.data.rounds) {
    const [cart] = round.cases;
    assert.equal(cart.id, 'cart');
    assert.equal(cart.steps[0].driver, 'headless');
    assert.equal(cart.steps[0].observed, true);
    assert.deepEqual(
      cart.steps[0].checks.map((c) => c.label),
      ['#amount · text', 'POST /api/quote'],
    );
  }
});
