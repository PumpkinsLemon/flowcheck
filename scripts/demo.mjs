import { cp, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sampleProject, freeUrl } from './shop.mjs';
import { regression } from '../lib/runner.mjs';
import { summary } from '../lib/report.mjs';

const app = await sampleProject();
try {
  const options = { url: await freeUrl(), start: true, projectTests: true, writes: true, ui: 'headless' };
  console.log('隔离商店对照实验 · 真 HTTP + SQLite + 无头 Chrome · 不调用 Codex 或 Skydive');
  const first = await regression(app.root, options);
  console.log('首轮', summary(first.data));
  if (first.data.rounds[0].counts.FAIL !== 3 || first.data.rounds[0].counts.PASS !== 2) {
    console.error('首轮未得到预期证据。检查安装条件。');
    process.exitCode = 2;
  } else {
    await app.restore();
    const final = await regression(app.root, { ...options, run: first.data.id });
    const dest = resolve('dist', 'demo', final.data.id);
    await mkdir(dest, { recursive: true });
    await cp(final.dir, dest, { recursive: true });
    console.log('恢复正确实现后', summary(final.data), '\n' + dest + '/report.html');
    process.exitCode = final.exit;
  }
} finally {
  await rm(app.root, { recursive: true, force: true });
}
