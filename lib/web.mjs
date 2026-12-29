import { setTimeout as delay } from 'node:timers/promises';
import { identity, execute } from './ui/run.mjs';
import { prepare } from './ui/plan.mjs';
import { resolveVars, urlFor } from './config.mjs';
import { Blocked } from './checks.mjs';

function target(selector, origin) {
  if (location.origin !== origin) return null;
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1 || matches[0].disabled) return null;
  const el = matches[0];
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  const { x, y, width, height } = el.getBoundingClientRect();
  const pt = { x: x + width / 2, y: y + height / 2 };
  const hit = document.elementFromPoint(pt.x, pt.y);
  return hit && el.contains(hit) ? pt : null;
}
export async function webStep(s, context) {
  const { base, options, vars, caseName } = context;
  const { click, type, path, ...rules } = s;
  const headless = options.ui === 'headless';
  if (!headless && options.ui !== 'skydive') throw new Blocked('请指定 --ui headless 或 --ui skydive');
  if (headless && !click?.length) throw new Blocked('缺少确定性的无头点击步骤');
  const url = urlFor(base, path, vars);
  const plan = prepare({
    ...rules,
    ui: resolveVars(rules.ui, vars),
    url: url.href,
    title: caseName,
    allowRemote: !!options.allowOrigin,
  });
  async function driver(browser) {
    for (const selector of click) {
      const end = Date.now() + plan.waitMs;
      let point;
      do {
        options.signal?.throwIfAborted();
        point = await browser.evaluate(
          '(' +
            target.toString() +
            ')(' +
            JSON.stringify(selector) +
            ',' +
            JSON.stringify(url.origin) +
            ')',
        );
        if (point) break;
        await delay(100);
      } while (Date.now() < end);
      if (!point) throw Error('指定控件缺失、被遮挡或不唯一');
      for (const type of ['mousePressed', 'mouseReleased']) {
        await browser.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      }
      await delay(80);
    }
  }
  const observation = await execute(plan, identity(plan, headless), {
    signal: options.signal,
    headlessDriver: headless ? driver : undefined,
  });
  const checks = [...observation.ui, ...observation.api].map(({ label, ok, detail }) => ({
    label,
    ok,
    detail,
  }));
  return {
    checks,
    driver: observation.driver,
    observed: observation.interaction,
    blocked: observation.verdict === 'BLOCKED' ? observation.reason : undefined,
  };
}
