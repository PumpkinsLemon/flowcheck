import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EventEmitter } from 'node:events';

const bins = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];
export const chromePath = () => bins.find(existsSync);

// An anonymous pipe to our own browser. No HTTP debug endpoint or connection to other windows.
export async function openBrowser(headless) {
  const binary = chromePath();
  if (!binary) throw Error('找不到 Chrome 或 Chromium');
  const profile = await mkdtemp(join(tmpdir(), 'skyqa-chrome-'));
  const child = spawn(
    binary,
    [
      '--user-data-dir=' + profile,
      '--remote-debugging-pipe',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--window-size=1120,820',
      ...(headless ? ['--headless=new', '--disable-gpu'] : ['--new-window']),
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const output = child.stdio[4],
    input = child.stdio[3],
    events = new EventEmitter();
  const pending = new Map();
  let sequence = 0,
    session,
    chunk = '',
    dead = false,
    closed = false;
  const died = new Promise((resolve) => {
    const onExit = () => {
      dead = true;
      for (const { reject } of pending.values()) reject(Error('Chrome 已退出或调试管道已断开'));
      pending.clear();
      resolve();
    };
    child.once('exit', onExit);
    child.once('error', onExit);
    input.on('error', onExit);
    output.on('error', onExit);
  });
  output.setEncoding('utf8');
  output.on('data', (data) => {
    chunk += data;
    let end;
    while ((end = chunk.indexOf('\0')) >= 0) {
      const raw = chunk.slice(0, end);
      chunk = chunk.slice(end + 1);
      if (!raw) continue;
      const message = JSON.parse(raw);
      if (message.id) {
        const item = pending.get(message.id);
        if (!item) continue;
        pending.delete(message.id);
        if (message.error) item.reject(Error('Chrome 未完成 ' + item.method));
        else item.resolve(message.result);
      } else if (message.sessionId === session) {
        events.emit(message.method, message.params);
      }
    }
  });
  const send = (method, params = {}, target = session) =>
    new Promise((resolve, reject) => {
      if (dead) return reject(Error('Chrome 连接中断'));
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('Chrome 调用超时 ' + method));
      }, 10000);
      pending.set(id, {
        method,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      input.write(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }) + '\0');
    });
  async function close() {
    if (closed) return;
    closed = true;
    if (!dead) {
      void send('Browser.close', {}, null).catch(() => {});
      await Promise.race([died, delay(1800, null, { ref: false })]);
    }
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill('SIGTERM');
      await Promise.race([died, delay(1000, null, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 120 });
  }
  async function evaluate(expression) {
    const value = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: false });
    if (value.exceptionDetails) throw Error('页面检查异常，请检查 CSS 选择器和页面状态');
    return value.result.value;
  }
  try {
    const { targetInfos } = await send('Target.getTargets');
    const target =
      targetInfos.find((t) => t.type === 'page' && t.url === 'about:blank') ??
      (await send('Target.createTarget', { url: 'about:blank' }));
    const { targetId } = target;
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await Promise.all(
      ['Page', 'Runtime', 'Network'].map((domain) =>
        send(
          domain + '.enable',
          domain === 'Network'
            ? {
                maxPostDataSize: 131072,
                maxResourceBufferSize: 2 * 1024 * 1024,
                maxTotalBufferSize: 12 * 1024 * 1024,
              }
            : {},
        ),
      ),
    );
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    await send('Target.activateTarget', { targetId }, null);
    return {
      send,
      events,
      evaluate,
      close,
      get dead() {
        return dead;
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}

// Passive listeners in a named isolated world. No UI is injected or modified.
function observe(origin, channel) {
  if (top !== window || location.origin !== origin) return;
  const notify = (name) => window[channel](name);
  for (const type of ['pointerdown', 'keydown', 'input', 'click'])
    addEventListener(
      type,
      (e) => {
        if (e.isTrusted) notify('interaction');
      },
      { capture: true, passive: true },
    );
  if (document.readyState !== 'loading') notify('armed');
  else addEventListener('DOMContentLoaded', () => notify('armed'), { once: true });
}

export async function instrument(browser, url, id, signal) {
  const origin = new URL(url).origin;
  const channel = 'skyQA' + id;
  const worldName = 'QA-' + id;
  await browser.send('Runtime.addBinding', { name: channel, executionContextName: worldName });
  browser.events.on('Runtime.bindingCalled', (event) => {
    if (event.name === channel) signal(event.payload);
  });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', {
    source: '(' + observe.toString() + ')(' + JSON.stringify(origin) + ',' + JSON.stringify(channel) + ')',
    worldName,
  });
}

function inspectUI(origin, checks) {
  if (location.origin !== origin) return null;
  return checks.map((rule) => {
    let elements;
    try {
      elements = document.querySelectorAll(rule.selector);
    } catch {
      return { ok: false, invalid: true, detail: 'CSS 选择器无效' };
    }
    if (rule.check === 'absent')
      return { ok: elements.length === 0, detail: '匹配 ' + elements.length + ' 个元素' };
    if (elements.length !== 1) return { ok: false, detail: '匹配 ' + elements.length + ' 个元素' };
    const el = elements[0];
    const visible =
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      el.getClientRects().length > 0;
    if (!visible) return { ok: false, detail: '元素不可见' };
    if (rule.check === 'visible') return { ok: true, detail: '可见' };
    const actual =
      rule.check === 'checked' ? el.checked : rule.check === 'value' ? el.value : el.innerText?.trim();
    const ok =
      rule.check === 'contains'
        ? typeof actual === 'string' && actual.includes(rule.expected)
        : actual === rule.expected;
    return { ok, detail: ok ? '符合预期' : '与预期不符，原文已隐藏' };
  });
}
export async function uiChecks(browser, plan) {
  const results = await browser.evaluate(
    '(' +
      inspectUI.toString() +
      ')(' +
      JSON.stringify(new URL(plan.url).origin) +
      ',' +
      JSON.stringify(plan.ui) +
      ')',
  );
  if (!results) throw Error('目标页离开了测试站点');
  if (results.some((r) => r.invalid)) throw Error('CSS 选择器无效');
  return results.map((r, i) => ({ ...r, label: plan.ui[i].selector + ' · ' + plan.ui[i].check }));
}
