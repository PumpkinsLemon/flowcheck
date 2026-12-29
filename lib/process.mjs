import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { isLocal, urlFor } from './config.mjs';
import { Blocked, check } from './checks.mjs';

function launch(argv, cwd, env, stdin) {
  const detached = process.platform !== 'win32';
  // A parent node --test marks its subprocesses. Inheriting that flag makes
  // a nested project test silently skip its suite and exit 0.
  const childEnv = { ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const child = spawn(argv[0], argv.slice(1), {
    cwd,
    env: childEnv,
    detached,
    shell: false,
    stdio: [stdin ? 'pipe' : 'ignore', 'ignore', 'ignore'],
  });
  let finished = false;
  const done = once(child, 'exit')
    .then(
      ([code]) => code,
      () => null,
    )
    .finally(() => {
      finished = true;
    });
  if (stdin) {
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  }
  async function close() {
    if (!child.pid) return;
    function kill(sig) {
      try {
        if (detached) process.kill(-child.pid, sig);
        else if (!finished) child.kill(sig);
      } catch {}
    }
    kill('SIGTERM');
    await Promise.race([done, sleep(1500, null, { ref: false })]);
    if (!finished) kill('SIGKILL');
  }
  return {
    done,
    close,
    get finished() {
      return finished;
    },
  };
}

async function command(argv, root, env, timeout, signal, stdin) {
  signal?.throwIfAborted();
  const child = launch(argv, root, env, stdin);
  const controller = new AbortController();
  const limit = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(timeout)].filter(Boolean));
  const expired = new Promise((resolve) =>
    limit.addEventListener('abort', () => resolve(null), { once: true }),
  );
  try {
    const code = await Promise.race([child.done, expired]);
    if (code === null) throw new Blocked('子进程未能启动、提前中断或超时');
    return code;
  } finally {
    controller.abort();
    if (!child.finished) await child.close();
  }
}
export async function testStep(step, { root, env, options }) {
  if (!options.projectTests) throw new Blocked('需用 --project-tests 运行项目测试命令');
  const code = await command(step.argv, root, env, step.timeoutMs ?? 90000, options.signal);
  return { checks: [check('exit code', code, 0)] };
}

export async function startService({ config, base, root, env, options }) {
  if (!options.start) return;
  if (!config.service || !base) throw new Blocked('需要配置本地 service 和 baseUrl');
  const { ready, argv, timeoutMs } = config.service;
  const url = urlFor(base, ready);
  if (!isLocal(url.hostname) || !url.port) throw new Blocked('--start 限定在指定端口的本地测试服务');
  const ping = async () => {
    try {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(800) });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  };
  if (await ping()) throw new Blocked('端口已有可用服务，未启动重复实例');
  const child = launch(argv, root, { ...env, FLOWCHECK_PORT: url.port });
  const until = Date.now() + (timeoutMs ?? 15000);
  try {
    while (!child.finished && Date.now() < until) {
      options.signal?.throwIfAborted();
      if ((await ping()) && !child.finished) return child;
      await sleep(140);
    }
    throw new Blocked('项目测试服务未就绪');
  } catch (e) {
    await child.close();
    throw e;
  }
}

export async function codexRepair({ root, prompt, signal }) {
  // No test secrets are forwarded by name. Codex uses its own existing local sign-in.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FLOWCHECK_')));
  const code = await command(
    ['codex', 'exec', '--sandbox', 'workspace-write', '--ephemeral', '--no-subagents', '-C', root, '-'],
    root,
    env,
    600000,
    signal,
    prompt,
  );
  if (code !== 0) throw new Blocked('Codex 未完成修复，原始失败报告已保留');
}
