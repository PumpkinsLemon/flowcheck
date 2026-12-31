import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { validateConfig } from '../lib/config.mjs';
import { regression } from '../lib/runner.mjs';
import { sampleProject, freeUrl } from '../scripts/shop.mjs';
import { shopEvidence } from '../showcase/evidence.mjs';
import { buildPages } from '../showcase/page.mjs';

test('Backend-only demo selects four tests by impact and shares only allowlisted values', async (t) => {
  const shop = await sampleProject(undefined, { apiOnly: true });
  t.after(() => rm(shop.root, { recursive: true, force: true }));
  const options = { start: true, projectTests: true, writes: true, url: await freeUrl() };
  const first = await regression(shop.root, options);
  await shop.restore();
  const final = await regression(shop.root, { ...options, run: first.data.id });
  assert.equal(final.exit, 0);
  const report = final.data;
  assert.equal(report.rounds[0].counts.FAIL, 2);
  assert.equal(report.rounds[1].counts.PASS, 4);
  assert.equal(report.planId, first.data.planId);
  assert.equal(report.selection.fallback, false);

  const canary = 'DO-NOT-PUBLISH-PRIVATE-DATA';
  report.title = canary;
  report.warnings.push(canary);
  report.rounds[0].cases[0].name = canary;
  const sample = shopEvidence(report, { apiOnly: true });
  assert(!JSON.stringify(sample).includes(canary));
  assert.equal(sample.cases.includes('cart'), false);
  assert.deepEqual(
    sample.rounds.map((r) => [r.status, r.amount, r.saved]),
    [
      [201, 100, 100],
      [201, 80, 80],
    ],
  );
  assert.throws(() => shopEvidence(report), 'Cannot publish backend-only results as a full browser run');
  await buildPages(sample, final.dir);
  for (const file of ['index.html', 'zh/index.html']) {
    const html = await readFile(join(final.dir, file), 'utf8');
    assert.equal(html.match(/<details\b/g)?.length, 4);
    assert(!html.includes(canary));
    assert(!html.includes('<script'));
    assert.match(html, /demo:api/);
  }
  report.rounds[0].cases[1].steps[2].checks.find((c) => c.label === 'amount').actual = '79';
  assert.throws(() => shopEvidence(report, { apiOnly: true }), 'Do not silently publish stale values');
});

test('GitHub guides include a valid first plan and links to the example', async () => {
  for (const file of ['docs/guide.md', 'docs/cases.md']) {
    const text = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    const json = text.split('```json\n')[1].split('```')[0];
    const config = validateConfig(JSON.parse(json));
    assert.equal(config.cases[0].id, 'amount');
  }
  for (const file of ['README.md', 'README.zh-CN.md']) {
    const text = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    assert.match(text, /npm run demo:api/);
    assert(text.includes('https://pumpkinslemon.github.io/flowcheck/'));
    for (const [, href] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (!href.startsWith('https:'))
        assert((await readFile(new URL('../' + href, import.meta.url))).length > 0);
    }
  }
});
