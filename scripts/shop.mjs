import { mkdtemp, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';

export async function sampleProject(directory = tmpdir(), { apiOnly = false } = {}) {
  const root = await mkdtemp(join(directory, 'flowcheck-shop-'));
  // Keep local databases, .env files and reports out of the demo repository.
  for (const file of [
    'flowcheck.json',
    'api/pricing.mjs',
    'api/pricing.test.mjs',
    'api/server.mjs',
    'db/schema.sql',
    'web/index.html',
    'web/cart.js',
  ]) {
    const target = join(root, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(new URL('../examples/shop/' + file, import.meta.url), target);
  }
  // Leave impact analysis on for both modes. Only the disposable fixture differs.
  if (apiOnly) {
    const file = join(root, 'flowcheck.json');
    const config = JSON.parse(await readFile(file, 'utf8'));
    config.cases = config.cases.filter((c) => !c.steps.some((s) => s.type === 'web'));
    await writeFile(file, JSON.stringify(config, null, 2));
  }
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=FlowCheck Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: root, stdio: 'pipe' },
    );
  await writeFile(join(root, '.gitignore'), '.flowcheck/\n*.sqlite*\n');
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Shop baseline');
  const pricing = join(root, 'api/pricing.mjs'),
    healthy = await readFile(pricing, 'utf8');
  await writeFile(pricing, healthy.replace('subtotal >= 100', 'subtotal > 100'));
  return { root, restore: () => writeFile(pricing, healthy) };
}

export async function freeUrl() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  server.close();
  await once(server, 'close');
  return url;
}
