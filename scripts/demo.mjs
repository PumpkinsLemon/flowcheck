import { cp, mkdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { sampleProject, freeUrl } from './shop.mjs';
import { regression } from '../lib/runner.mjs';
import { shopEvidence } from '../showcase/evidence.mjs';
import { buildPages } from '../showcase/page.mjs';

const { values } = parseArgs({
  options: {
    'api-only': { type: 'boolean' },
    pages: { type: 'boolean' },
    lang: { type: 'string' },
  },
});
const apiOnly = !!values['api-only'];
if (apiOnly && values.pages) throw Error('The public demo requires the full browser run.');
if (values.lang && !['zh', 'en'].includes(values.lang)) throw Error('Use --lang zh or --lang en.');
const zh = (values.lang ?? process.env.LANG ?? 'en').startsWith('zh');
const text = (en, cn) => (zh ? cn : en);
const app = await sampleProject(undefined, { apiOnly });
const options = {
  url: await freeUrl(),
  start: true,
  projectTests: true,
  writes: true,
  ...(!apiOnly && { ui: 'headless' }),
};
const goal = apiOnly ? 4 : 5;
let saved;
try {
  console.log(
    text('FlowCheck  /  Sample shop', 'FlowCheck  /  示例商店') +
      '   ·   HTTP + SQLite' +
      (apiOnly ? '' : ' + Chrome'),
  );
  console.log('api/pricing.mjs     subtotal >= 100   →   subtotal > 100');
  const first = await regression(app.root, options);
  const dest = resolve('dist', 'demo', first.data.id);
  await mkdir(dest, { recursive: true });
  saved = dest;
  await cp(first.dir, join(dest, 'first'), { recursive: true });
  const before = first.data.rounds[0];
  if (before.counts.PASS !== 2 || before.counts.FAIL !== goal - 2) {
    const details = before.cases.flatMap((c) => c.steps).find((s) => s.reason)?.reason;
    throw Error(
      [
        text('Unexpected first run. See the saved report.', '首轮结果与预期不符，请查阅报告。'),
        details,
        !apiOnly && text('No Chrome? Run npm run demo:api.', '没有 Chrome 时可运行 npm run demo:api。'),
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
  console.log(
    text('First run', '故障版') +
      '           ' +
      before.counts.PASS +
      '/' +
      goal +
      '   ' +
      text('Expected failures reproduced', '已复现预置错误'),
  );
  await app.restore();
  const final = await regression(app.root, { ...options, run: first.data.id });
  await cp(final.dir, dest, { recursive: true });
  const sample = shopEvidence(final.data, { apiOnly });
  const [a, b] = sample.rounds;
  console.log(
    'POST /api/orders    HTTP ' +
      a.status +
      '    ' +
      text('expected', '预期') +
      ' ¥' +
      a.expected +
      '    ' +
      text('received', '实际') +
      ' ¥' +
      a.amount,
  );
  console.log('orders.amount       ¥' + a.saved + ' → ¥' + b.saved);
  console.log(
    text('Restored rule', '恢复原规则') +
      '       ' +
      final.data.rounds[1].counts.PASS +
      '/' +
      goal +
      '   ' +
      text('Same checks passed', '原用例全部通过'),
  );
  await buildPages(sample, dest);
  if (values.pages) await buildPages(sample, resolve('dist', 'pages'), { publicSite: true });
  console.log(text('Open', '打开'), join(dest, zh ? 'zh/index.html' : 'index.html'));
  console.log(text('Evidence', '原始报告'), join(dest, 'report.html'));
} catch (e) {
  console.error(e.message);
  if (saved) console.error(text('Saved reports', '已保存报告'), saved);
  process.exitCode = 2;
} finally {
  await rm(app.root, { recursive: true, force: true });
}
