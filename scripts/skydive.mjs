import { spawnSync } from 'node:child_process';
import { mkdir, copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { sampleProject, freeUrl } from './shop.mjs';
import { doctor } from '../lib/ui/driver.mjs';
import { codexRepair } from '../lib/process.mjs';
import { regression } from '../lib/runner.mjs';

const { values } = parseArgs({ options: { check: { type: 'boolean' }, lang: { type: 'string' } } });
const zh = (values.lang ?? process.env.LANG ?? 'en').startsWith('zh');
const t = (en, cn) => (zh ? cn : en);
async function main() {
  if (!values.check && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    console.error(
      t('Live demo requires a terminal and explicit confirmation.', '实机演示需要在终端中手动确认。'),
    );
    return 2;
  }
  const ready = await doctor();
  const codex = spawnSync('codex', ['login', 'status'], { stdio: 'ignore', timeout: 15000 }).status === 0;
  console.log(
    'Chrome',
    ready.chrome,
    '· Skydive',
    ready.skydive,
    '· Accessibility',
    ready.accessibility,
    '· Codex CLI',
    codex,
  );
  if (!ready.canAttemptLive || !codex) {
    console.error(
      t(
        'Check macOS, Chrome, Swift, Skydive setup, Accessibility and Codex CLI sign-in. For the headless replay use npm run demo.',
        '请检查 macOS、Chrome、Swift、Skydive 设置、辅助功能和 Codex CLI 登录。无头回放可用 npm run demo。',
      ),
    );
    return 2;
  }
  if (values.check) {
    console.log(
      t(
        'Preflight only. No desktop task or model request was sent.',
        '仅检查运行条件，没有派发桌面任务或调用模型。',
      ),
    );
    return 0;
  }
  console.log(
    t(
      'This uses the visible Mac desktop and account quota. Skydive can see your screen. Close private windows and keep the keyboard and mouse free. On a confirmed failure Codex CLI can edit a separate shop copy and FlowCheck will retest once.',
      '这会占用 Mac 前台桌面并消耗账号额度。Skydive 能看到屏幕，请收起私人窗口，停用语音并保持键鼠空闲。确认断言失败后，Codex CLI 可在独立示例副本中修改代码，FlowCheck 再复测一次。',
    ),
  );
  const input = createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try {
    answer = await input.question(
      t('Type RUN to start, or press Enter to cancel. ', '输入 RUN 启动，直接回车取消。'),
    );
  } finally {
    input.close();
  }
  if (answer.trim() !== 'RUN') return 2;
  const ctrl = new AbortController();
  const stop = () => {
    ctrl.abort();
    console.error(
      t('Stop any active task in Skydive itself.', '如 Skydive 仍在执行，请在客户端直接停止。'),
    );
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const dest = resolve('dist', 'skydive');
  await mkdir(dest, { recursive: true });
  const { root } = await sampleProject(dest);
  const pricing = join(root, 'api', 'pricing.mjs');
  console.log(t('Shop copy', '示例副本'), root);
  console.log(
    t(
      'Testing the seeded change with Skydive, HTTP and SQLite…',
      'Skydive 操作页面，FlowCheck 同时核对接口与 SQLite…',
    ),
  );
  const run = await regression(
    root,
    {
      start: true,
      projectTests: true,
      writes: true,
      ui: 'skydive',
      fix: true,
      url: await freeUrl(),
      signal: ctrl.signal,
    },
    async (context) => {
      console.log(
        t('Assertion failed. Sending the evidence to Codex CLI…', '断言失败，交给 Codex CLI 尝试修复…'),
      );
      await copyFile(pricing, join(root, '.flowcheck', 'pricing.before.mjs'));
      // Unlike the CI replay, never restore the answer from the fixture.
      await codexRepair({
        ...context,
        prompt:
          '这是隔离的示例商店。当前未提交的计价逻辑改动是专供本轮排查的预置错误，允许修复实现。请保留原用例和业务断言。\n' +
          context.prompt,
      });
      console.log(t('Codex returned. Rechecking the original plan…', 'Codex 已返回，按原计划复测…'));
    },
  );
  for (const [i, round] of run.data.rounds.entries()) {
    console.log(t('Round', '轮次'), i + 1, round.status, round.counts.PASS + '/' + round.cases.length);
    for (const c of round.cases) for (const s of c.steps) if (s.reason) console.log(c.id, s.reason);
  }
  if (run.note) console.log(run.note);
  console.log(t('Report', '报告'), join(run.dir, 'report.html'));
  return run.exit;
}
main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
