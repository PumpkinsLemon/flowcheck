#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { realpath } from 'node:fs/promises';
import { analyze } from '../lib/impact.mjs';
import { planFor, regression } from '../lib/runner.mjs';
import { summary } from '../lib/report.mjs';
import { doctor } from '../lib/ui/driver.mjs';

const help = `FlowCheck · 按代码改动做回归
  flowcheck impact [--base main | --files src/a.ts,api/b.py] [--json]
  flowcheck plan [--all | --case id,id | --page /orders] [--json]
  flowcheck test [--all | --case id,id | --page /orders] [--start] [--writes] [--project-tests]
                 [--ui headless|skydive] [--fix] [--json]
  flowcheck retest --run <id> [与首轮相同的目标和授权参数]
  flowcheck doctor
共用参数 --root <项目目录>  --url <测试源>  --allow-origin <远程测试源>  --allow-db-host <主机:端口>
--start 和 --project-tests 会执行项目中配置的命令。--writes 允许测试写请求。
--ui skydive 使用真实桌面。--fix 允许 Codex CLI 修改当前项目并复测一次。
退出码 0 通过，1 断言失败，2 未完成或配置错误。`;
const flags = ['json', 'all', 'start', 'writes', 'fix', 'project-tests', 'help'];
const args = ['root', 'base', 'files', 'case', 'page', 'ui', 'run', 'url', 'allow-origin', 'allow-db-host'];
const ctrl = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => ctrl.abort());
const print = (v) => console.log(JSON.stringify(v, null, 2));
try {
  const { values: v, positionals: p } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(
      [...flags, ...args].map((k) => [k, { type: flags.includes(k) ? 'boolean' : 'string' }]),
    ),
  });
  const command = p[0] ?? 'help';
  if (command === 'help' || v.help) console.log(help);
  else {
    if (p.length !== 1 || !['impact', 'plan', 'test', 'retest', 'doctor'].includes(command))
      throw Error('请使用 flowcheck --help 查看命令');
    if (v.ui && !['headless', 'skydive'].includes(v.ui)) throw Error('未知的页面驱动');
    if ((command === 'retest') !== !!v.run) throw Error('仅 retest 可使用且必须指定 --run');
    if (v.fix && command !== 'test') throw Error('--fix 仅用于 test');
    if ([v.all, v.case, v.files, v.base, v.page].filter(Boolean).length > 1)
      throw Error('请只指定一种范围');
    const root = await realpath(v.root ?? '.');
    const opts = {
      ...v,
      files: v.files?.split(','),
      ids: v.case?.split(','),
      projectTests: v['project-tests'],
      allowOrigin: v['allow-origin'],
      allowDbHost: v['allow-db-host'],
      signal: ctrl.signal,
    };
    if (command === 'doctor') print(await doctor());
    else if (command === 'impact') {
      const a = await analyze(root, opts);
      if (v.json) print(a);
      else {
        console.log('改动', a.changed.join(' · '));
        for (const e of a.affected)
          console.log('  ' + e.layer.padEnd(9), [...e.via.map((x) => x.from), e.file].join(' → '));
        console.log('接口', a.endpoints.join(' · ') || '—', '\n数据表', a.tables.join(' · ') || '—');
        for (const issue of a.issues) console.log('提示', issue);
      }
    } else if (command === 'plan') {
      const plan = await planFor(root, opts);
      if (v.json) print(plan);
      else {
        console.log('选中', plan.selection.ids.length, '条用例');
        for (const [id, reasons] of Object.entries(plan.selection.reasons))
          console.log(id, '←', reasons.join(' / '));
        for (const w of plan.warnings) console.log('提示', w);
      }
    } else {
      const r = await regression(root, opts);
      if (v.json) print(r);
      else {
        console.log(summary(r.data));
        for (const c of r.data.rounds.at(-1).cases) {
          console.log(c.status.padEnd(8), c.id, c.name);
          for (const s of c.steps) {
            if (s.reason) console.log('  ', s.label, s.reason);
            for (const x of s.checks.filter((x) => !x.ok))
              console.log('  ', s.label, x.label, x.detail ?? '预期 ' + x.expected + '，实际 ' + x.actual);
          }
        }
        for (const w of r.data.warnings) console.log('提示', w);
        if (r.note) console.log(r.note);
        console.log('运行编号', r.data.id, '\n报告', r.dir + '/report.html');
      }
      process.exitCode = r.exit;
    }
  }
} catch (e) {
  console.error('FlowCheck', e.message);
  process.exitCode = 2;
}
