import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleProject } from '../scripts/shop.mjs';
import { regression } from '../lib/runner.mjs';

test('live demo refuses unattended invocations before it opens a desktop or creates a shop', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'flowcheck-unattended-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/skydive.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, '--lang', 'en'], {
    cwd,
    encoding: 'utf8',
    input: 'RUN\n',
    timeout: 8000,
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /requires a terminal/);
  assert.deepEqual(await readdir(cwd), []);
});
test('selected Skydive case without write approval blocks repair and does not dispatch', async (t) => {
  const app = await sampleProject();
  t.after(() => rm(app.root, { recursive: true, force: true }));
  let calls = 0;
  const r = await regression(app.root, { ui: 'skydive', ids: ['cart'], fix: true }, async () => {
    calls++;
  });
  assert.equal(calls, 0);
  assert.equal(r.exit, 2);
  assert.equal(r.data.rounds.length, 1);
  assert.equal(r.data.rounds[0].cases[0].status, 'BLOCKED');
  assert.match(r.data.rounds[0].cases[0].steps[0].reason, /--writes/);
});
