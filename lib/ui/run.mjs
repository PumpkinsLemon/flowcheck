import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { open, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser, instrument, uiChecks } from './chrome.mjs';
import { doctor, dispatch } from './driver.mjs';
import { fingerprint } from './plan.mjs';
import { trackTraffic } from './network.mjs';

const lock = join(tmpdir(), 'skydive-qa-' + (process.getuid?.() ?? 'user') + '.lock');

async function lockDesktop() {
  const file = await open(lock, 'wx', 0o600).catch(() => {
    throw Error('已有桌面任务，先核对是否在运行。锁文件 ' + lock);
  });
  await file.writeFile(String(process.pid));
  await file.close();
  return () => unlink(lock).catch(() => {});
}

export function identity(plan, headless = false) {
  return {
    runId: randomUUID(),
    planId: fingerprint(plan),
    title: plan.title,
    driver: headless ? 'headless' : 'skydive',
    started: new Date().toISOString(),
  };
}

export async function execute(plan, meta, { signal, update = () => {}, headlessDriver } = {}) {
  const start = Date.now();
  const id = meta.runId.slice(0, 6).toUpperCase();
  if (!!headlessDriver !== (meta.driver === 'headless') || meta.planId !== fingerprint(plan))
    throw Error('驱动或测试用例不一致');
  const headless = !!headlessDriver;
  const result = { ...meta, verdict: 'BLOCKED', interaction: false, completed: false, ui: [], api: [] };
  let browser,
    release,
    traffic,
    armed = false,
    listen = false,
    left = false;
  function ensure() {
    if (signal?.aborted) throw Error('已终止测试。若 Skydive 仍在运行请在客户端停止');
    if (browser?.dead) throw Error('测试浏览器连接断开');
    if (left) throw Error('目标页离开了指定测试站点');
  }
  try {
    if (!headless) {
      update('检查本机环境');
      const status = await doctor();
      if (!status.canAttemptLive)
        throw Error('本机环境未准备好，请查看 flowcheck doctor（' + status.accessibility + '）');
      ensure();
      release = await lockDesktop();
    }
    ensure();
    update('启动隔离的 Chrome');
    browser = await openBrowser(headless);
    traffic = trackTraffic(browser, plan);
    browser.events.on('Page.frameNavigated', ({ frame }) => {
      if (!frame.parentId && frame.url !== 'about:blank') {
        try {
          if (new URL(frame.url).origin !== new URL(plan.url).origin) left = true;
        } catch {
          left = true;
        }
      }
    });
    await instrument(browser, plan.url, id, (name) => {
      if (name === 'armed') {
        armed = true;
        return;
      }
      if (!listen || result.completed) return;
      if (name === 'interaction' && !result.interaction) {
        result.interaction = true;
        traffic.beginAction();
      }
    });
    ensure();
    update('等待测试页面');
    const nav = await browser.send('Page.navigate', { url: plan.url });
    if (nav.errorText) throw Error('无法打开测试页，请检查服务是否已启动');
    const loadedBy = Date.now() + 16000;
    while (!armed || !traffic.quiet) {
      ensure();
      if (Date.now() >= loadedBy) throw Error('页面标记或初始请求未就绪');
      await delay(70);
    }
    ensure();
    await uiChecks(browser, plan); // Reject invalid selectors before dispatch. Elements may appear later.
    ensure();
    listen = true;
    if (headless) {
      update('无头测试页面点击');
      await headlessDriver(browser);
    } else {
      update('正在向 Skydive 派发');
      await dispatch(plan, signal);
    }
    result.completed = true;
    ensure();
    if (!result.interaction) throw Error('未检测到测试页上的真实操作，无法确认本轮执行');
    update('核对界面和接口');
    const checkUntil = Date.now() + plan.waitMs;
    const minObservation = Date.now() + (plan.api.some((r) => r.count === 0) ? plan.waitMs : 500);
    // Wait for a stable snapshot after the acknowledgement, including async JSON work.
    do {
      ensure();
      await delay(100);
      result.ui = await uiChecks(browser, plan);
      result.api = traffic.results();
      if (
        Date.now() >= minObservation &&
        traffic.quiet &&
        result.ui.every((x) => x.ok) &&
        result.api.every((x) => x.ok)
      )
        break;
    } while (Date.now() < checkUntil);
    ensure();
    if (result.api.some((x) => x.incomplete)) throw Error('存在未结束的请求或无法读取的响应，证据不足');
    result.verdict = [...result.ui, ...result.api].every((x) => x.ok) ? 'PASS' : 'FAIL';
  } catch (e) {
    result.reason = e.message;
    if (traffic) {
      try {
        result.api = traffic.results();
      } catch {}
    }
  } finally {
    update('清理测试窗口');
    try {
      await browser?.close();
    } catch {
      result.cleanup = '未能完全清理本轮临时 Chrome 配置';
    }
    await release?.();
  }
  result.elapsedMs = Date.now() - start;
  return result;
}
