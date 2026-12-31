import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';

const repo = 'https://github.com/PumpkinsLemon/flowcheck';
const home = 'https://pumpkinslemon.github.io/flowcheck/';
const mark = `<svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect width="36" height="36" rx="10" fill="#c6fa68"/><path d="M9 9v9q0 8 8 8h9M9 15h6l4 4 8-9" stroke="#102f31" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="9" cy="9" r="2.8" fill="#102f31"/></svg>`;
const svg = (d) =>
  `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const arrow = svg('M5 19 19 5M6 5h13v13');
const tick = svg('m4 12 5 5L20 6');
const cross = svg('M6 6 18 18M18 6 6 18');
const plus = svg('M5 12h14M12 5v14');
const down = svg('M12 3v17m-6-6 6 6 6-6');

function evidence(sample, t) {
  const names = {
    pricing: [
      t('Discount threshold', '满减门槛'),
      'api/pricing.test.mjs',
      t(
        'The unit test checks both sides of the boundary and the exact threshold. A nonzero exit means the test failed.',
        '单测覆盖门槛两侧和恰好满额的订单。退出码非零表示测试失败。',
      ),
    ],
    checkout: [
      t('Create and read back an order', '创建订单并回查金额'),
      'POST /api/orders  ·  orders.amount',
      t(
        'Reading the order back agrees with SQLite in both runs. That comparison alone misses the bug. The expected total of ¥80 catches it.',
        '两轮中，回查接口和 SQLite 的金额都一致。只比较两者会漏掉这个错误，独立断言应付 80 元才能发现它。',
      ),
    ],
    reject: [
      t('Reject an empty order', '拒绝数量为零的订单'),
      'HTTP 422  ·  orders',
      t(
        'A quantity of zero should fail validation and create no order row for this request.',
        '数量为 0 时应拒绝请求，数据库里不能出现该请求的订单。',
      ),
    ],
    control: [
      t('Keep the price below the threshold', '未满门槛时保持原价'),
      'POST /api/quote',
      t(
        'A single ¥50 item is the control case. The discount should never apply.',
        '用一件 50 元的商品做对照。没有达到门槛，两轮都不应享受优惠。',
      ),
    ],
    cart: [
      t('Recalculate the cart', '购物车重新计价'),
      '#amount  ·  POST /api/quote',
      t(
        'Headless Chrome clicks the cart button once. FlowCheck checks the visible text and the request and response triggered on that tab.',
        '无头 Chrome 点击一次重新计价。FlowCheck 核对页面文本，以及这个标签页实际发出的请求和收到的响应。',
      ),
    ],
  };
  const yesNo = (ok) => (ok ? t('Match', '符合') : t('Mismatch', '不符'));
  const cases = {
    pricing: [['exit code', 0, (r) => r.exit]],
    checkout: [
      ['POST /api/orders', 201, (r) => r.status],
      ['response.amount', '¥80', (r) => '¥' + r.amount],
      ['orders.amount', '¥80', (r) => '¥' + r.saved],
      [t('Matching rows', '匹配记录数'), 1, (r) => r.rows],
      [t('GET vs. stored amount', '回查与落库比较'), yesNo(true), (r) => yesNo(r.readBack === r.saved)],
    ],
    reject: [
      ['POST /api/orders', 422, (r) => r.rejected],
      [t('Orders written', '新增订单数'), 0, (r) => r.rejectedRows],
    ],
    control: [['response.amount', '¥50', (r) => '¥' + r.below]],
    cart: [
      ['#amount = ¥80', yesNo(true), (r) => yesNo(r.cartTextMatched)],
      ['POST /api/quote', yesNo(true), (r) => yesNo(r.quoteMatched)],
    ],
  };
  const verdict = (ok) =>
    `<span class="verdict ${ok ? 'ok' : 'bad'}">${ok ? tick : cross}${ok ? t('Pass', '通过') : t('Fail', '失败')}</span>`;
  const headers = ['', t('Expected', '预期'), t('Before', '首轮'), t('After', '复测')];
  const list = ['checkout', 'cart', 'pricing', 'reject', 'control'].filter((id) =>
    sample.cases.includes(id),
  );
  return list
    .map((id) => {
      const [name, source, note] = names[id];
      return `<details ${id === 'checkout' ? 'open' : ''}><summary><span class="name"><b>${name}</b><code>${source}</code></span>
    ${sample.rounds.map((r) => verdict(r.passed[id])).join('')}${plus}</summary>
    <div class="body"><table><thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
    <tbody>${cases[id].map(([field, want, actual]) => `<tr><th scope="row">${field}</th><td>${want}</td>${sample.rounds.map((r) => `<td class="${actual(r) === want ? 'right' : 'wrong'}">${actual(r)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    <p>${note}</p></div></details>`;
    })
    .join('');
}

function receipt(r, t) {
  const ok = r.amount === r.expected;
  return `<div class="paper ${ok ? 'fixed' : 'broken'}">
    <div class="paperTop"><span>${t('Sample shop', '示例商店')}</span><span>${t('Order', '订单')} / 0${ok ? 2 : 1}</span></div>
    <div class="item"><span>${t('Items', '商品小计')}<small>${r.quantity} × ¥${r.below}</small></span><strong>¥${r.quantity * r.below}</strong></div>
    <div><span>${t('Discount', '满减优惠')}</span><strong>${ok ? '−' : ''}¥${r.quantity * r.below - r.amount}</strong></div>
    <div class="total"><span>${t('Order total', '订单金额')}</span><strong>¥${r.amount}</strong></div>
    <div><span>${t('Expected', '应付金额')}</span><strong>¥${r.expected}</strong></div>
    <div class="stamp"><div class="barcode"></div><b>${ok ? tick : cross} ${ok ? t('PASS', '通过') : t('FAIL', '失败')}</b></div>
  </div>`;
}

const swap = (a, b) => `<span class="before">${a}</span><span class="after">${b}</span>`;
const count = (r) => Object.values(r.passed).filter(Boolean).length;

export function render(sample, css, zh = false, publicSite = false) {
  const t = (en, cn) => (zh ? cn : en);
  const [a, b] = sample.rounds;
  const total = sample.cases.length;
  const web = sample.cases.includes('cart');
  const label = t('Before fix', '故障版'),
    fixed = t('After fix', '修复版');
  const homePath = zh ? '../' : './';
  const title = t(
    'Skydive tests the UI. Codex fixes the code. FlowCheck retests.',
    'Skydive 自动测试，Codex 修复代码，FlowCheck 按原用例复测',
  );
  const pitch = t(
    'Let Skydive use your app on macOS. When a check fails, Codex can attempt a fix and FlowCheck runs the same tests again.',
    '让 Skydive 在 Mac 上操作页面。断言失败后，Codex 根据证据尝试修复代码，FlowCheck 用原来的用例再测一遍。',
  );
  const description = web
    ? t(
        'FlowCheck traced the pricing change to the order and quote APIs, the orders table and the cart.',
        'FlowCheck 根据计价改动，找到了下单、报价、订单表和购物车相关的测试。',
      )
    : t(
        'Follow one pricing change through a unit test, a real API and SQLite.',
        '从一行计价改动追踪到单测、真实接口和 SQLite。',
      );
  const lang = t('en', 'zh-CN');
  const link = t('./zh/index.html', '../index.html');
  const header = `<header><a class="brand" href="#top">${mark}FlowCheck</a>
    <nav><a href="#live">${t('Try on macOS', 'Mac 实机试跑')}</a><a href="#replay">${t('Sample replay', '样例回放')}</a>
    <a class="lang" hreflang="${t('zh-CN', 'en')}" href="${link}">${t('简体中文', 'English')}</a>
    <a class="gh" href="${repo}">GitHub ${arrow}</a></nav></header>`;
  const flow = `<div class="mast"><div class="wrap">${header}
    <div class="loop">
      <div class="intro">
        <h1><span>Skydive ${t('tests.', '自动测。')}</span><span>Codex ${t('fixes.', '自动修。')}</span><span>${t('FlowCheck retests.', '原用例自动复测。')}</span></h1>
        <p>${t('Skydive drives the browser. If a check fails, FlowCheck sends the evidence to Codex for one repair attempt, then reruns the same tests.', 'Skydive 像用户一样操作页面。断言失败时，FlowCheck 把页面、接口和数据库证据交给 Codex 尝试修复一次，再用相同的检查验证结果。')}</p>
        <div class="actions"><a class="gh" href="#live">${t('Try on macOS', '在 Mac 上实机试跑')} ${down}</a><a href="#replay">${t('Explore sample results', '查看样例回放')} ${down}</a></div>
      </div>
      <div class="flow-map">
        <div class="cap">${t('Example workflow', '工作流程示意')}<span>macOS</span></div>
        <ol>
          <li><i>${svg('M4 3l16 9-7 1 4 6-3 2-4-6-4 5z')}</i><div><strong>Skydive</strong><span>${t('Click “Recalculate”', '点击「重新计价」')}</span>
            <code>#amount <b>¥100</b> <small>${t('expected ¥80', '预期 ¥80')}</small></code></div></li>
          <li><i>${svg('M8 5l-6 7 6 7M16 5l6 7-6 7M14 4l-4 16')}</i><div><strong>Codex</strong><span>${t('Patch the pricing rule', '修复计价逻辑')}</span>
            <code><b>&gt; 100</b> → <em>&gt;= 100</em></code></div></li>
          <li><i>${svg('M20 9a8 8 0 1 0 0 6m0-11v5h-5M9 12l2 2 4-4')}</i><div><strong>FlowCheck</strong><span>${t('Repeat the same checks', '按原用例再次验证')}</span>
            <code>${t('UI · API · Database', '页面 · 接口 · 数据库')} <em>¥80</em></code></div></li>
        </ol>
      </div>
    </div>
    </div></div>`;
  const live = `<section class="wrap live" id="live">
      <div><div class="eyebrow"><i></i>${t('Live demo · macOS', '实机试跑 · macOS')}</div>
        <h2>${t('Watch the second run.', '让 Skydive 再点一次。')}</h2>
        <p>${t('The live demo starts a separate copy of the shop with a pricing bug. Skydive clicks the cart. On a confirmed failure Codex CLI gets one attempt, then FlowCheck restarts the shop and runs the original cases with Skydive again.', '命令会创建一份带有计价错误的独立示例商店。Skydive 先点击购物车，FlowCheck 核对金额。确认失败后，Codex CLI 尝试改代码，FlowCheck 重启商店，让 Skydive 按原用例再操作一遍。')}</p>
        <p>${t('Requires Node.js 24+, Git, Chrome, Swift, a configured Skydive desktop app and a signed-in Codex CLI. Type RUN to allow desktop control, code edits in the sample and account usage.', '需要 Node.js 24+、Git、Chrome、Swift、已配置的 Skydive 和已登录的 Codex CLI。输入 RUN 后才会占用桌面、在示例副本中改代码并消耗额度。')}</p>
      </div>
      <div><pre><code>git clone --depth 1 https://github.com/PumpkinsLemon/flowcheck.git
cd flowcheck
npm ci --ignore-scripts
npm run demo:skydive -- --check
npm run demo:skydive${zh ? ' -- --lang zh' : ''}</code></pre>
      <p>${t('A blocked step stops automatic repair. Review the reports in', '有步骤受阻时不会自动修复。两轮结果保存在')} <code>dist/skydive/</code></p>
      <a class="setup" href="${repo}/blob/main/docs/${zh ? 'codex.md' : 'guide.md'}">${t('Run it in your own project', '接入自己的项目')} ${arrow}</a>
      </div>
    </section>`;
  const data = `<div class="grid" aria-hidden="true"></div>
      <div class="story">
        <div class="endpoint"><span>POST</span> /api/orders <b>${tick} ${a.status} Created</b></div>
        <h2>${t('Order created.', '下单成功，')}<br>${swap(t('¥20 too high.', '却多算了 20 元。'), t('Total correct.', '金额也对了。'))}</h2>
        <p>${swap(web ? t('A missing equals sign drops a ¥20 discount. FlowCheck traces it from a code change to the API, database and cart.', '少了一个等号，满 100 减 20 没生效。FlowCheck 追踪到接口、数据库和购物车。') : t('A missing equals sign drops a ¥20 discount. Check the HTTP response and the saved order against the same rule.', '少了一个等号，满 100 减 20 没生效。用同一条规则核对订单接口和实际入库金额。'), t('Restoring ≥ applies the discount at exactly ¥100. The order and the stored amount now agree with the ¥80 rule.', '补回等号，恰好满 100 元也能减 20 元。接口和数据库中的订单金额都符合 80 元的预期。'))}</p>
        <fieldset><legend class="sr">${t('Select a recorded run', '选择记录的轮次')}</legend>
        ${[a, b].map((r, i) => `<label><input type="radio" name="run" value="${i}" ${!i ? 'checked' : ''}><span>${i ? fixed : label}<code>subtotal ${i ? '&gt;=' : '&gt;'} 100</code></span></label>`).join('')}
        </fieldset>
      </div>
      <div class="receipt" aria-live="polite">${receipt(a, t)}${receipt(b, t)}</div>`;
  const checkout = `<section class="wrap evidence" id="cases">
    <div class="eyebrow"><i></i>${t('Recorded test runs', '两轮真实测试记录')}</div>
    <h2>${t('One change. The same ' + (web ? 'five' : 'four') + ' tests.', '只改一处，复测同一组 ' + total + ' 条用例。')}</h2>
    <p>${description} ${t('Expand any case to compare its assertions.', '展开用例可查看具体断言。')}</p>
    <div class="results"><div class="rows"><strong>${t('Test case', '用例')}</strong><span>${label} <b>${count(a)}/${total}</b></span><span>${fixed} <b>${count(b)}/${total}</b></span></div>
    ${evidence(sample, t)}</div>
    <div class="links"><a href="${repo}/blob/main/examples/shop/api/pricing.mjs">${t('Pricing rule', '计价源码')} ${arrow}</a>
    <a href="${repo}/blob/main/examples/shop/flowcheck.json">${t('Test configuration', '测试配置')} ${arrow}</a>
    <a href="${homePath}sample.json">${t('Recorded values (JSON)', '示例数据 (JSON)')} ${arrow}</a>
    ${publicSite ? `<a href="${repo}/actions/workflows/ci.yml">GitHub Actions ${arrow}</a>` : `<a href="${homePath}report.html">${t('Full report (中文)', '完整报告')} ${arrow}</a>`}</div>
    </section>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="${pitch}"><title>FlowCheck · ${title}</title>
<meta name="color-scheme" content="light"><meta name="theme-color" content="#102c30">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(mark.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '))}">
${
  publicSite
    ? `<link rel="canonical" href="${home}${zh ? 'zh/' : ''}"><link rel="alternate" hreflang="en" href="${home}"><link rel="alternate" hreflang="zh-CN" href="${home}zh/">
<meta property="og:title" content="FlowCheck · ${title}"><meta property="og:type" content="website">
<meta property="og:description" content="${pitch}"><meta property="og:image" content="${home}flowcheck-${t('en', 'zh')}.png">
<meta property="og:url" content="${home}${zh ? 'zh/' : ''}"><meta name="twitter:card" content="summary_large_image">`
    : ''
}
<style>${css}</style>
</head>
<body id="top">
${flow}<main>
${live}
<div class="top" id="replay"><div class="wrap">
<div class="replay-note"><strong>${t('Recorded example', '示例回放')}</strong><span>${web ? t('Headless Chrome · Scripted fix · No Skydive or Codex run', '无头 Chrome 实测，脚本恢复正确代码。此回放未调用 Skydive 或 Codex。') : t('Backend tests · Scripted fix · No browser or AI', '后端实测，脚本恢复正确代码。未使用浏览器或 AI。')}</span></div>
<div class="hero">${data}</div>
<div class="trail"><span>${t('Changed file', '变更文件')}</span><code>${sample.file}</code><i></i>
<span>${t('Passing tests', '通过用例')}</span><strong>${swap(count(a), count(b))} / ${total}</strong>
<a href="#cases">${t('Inspect results', '查看结果')} ${down}</a></div></div></div>
${checkout}
<section id="run" class="wrap run"><div class="eyebrow"><i></i>${t('Reproduce it', '本地复现')}</div>
<h2>${t('Reproduce the recorded example.', '在本机复现回放结果。')}</h2>
<p>${t('Use Node.js 24+, npm and Git. The full demo also needs Chrome or Chromium.', '需要 Node.js 24 及以上版本、npm 和 Git。完整演示还需要 Chrome 或 Chromium。')}</p>
<pre><code>git clone --depth 1 https://github.com/PumpkinsLemon/flowcheck.git
cd flowcheck
npm ci --ignore-scripts
npm run ${web ? 'demo' : 'demo:api'}${zh ? ' -- --lang zh' : ''}</code></pre>
<p>${t('Run ', '运行 ')}<code>npm run demo:api</code> ${t('for four cases without Chrome. The demo restores the original rule in a temporary Git repository. It never invokes Codex or Skydive.', '可以跳过浏览器，只测后端的 4 条用例。演示会在临时 Git 仓库中恢复正确规则，不调用 Codex 或 Skydive。')}</p></section>
</main><footer class="wrap"><b>FlowCheck</b><a href="${repo}">${t('View source on GitHub', '在 GitHub 查看源码')} ${arrow}</a><a href="#top">${t('Back to top', '回到顶部')} ↑</a></footer>
</body></html>`;
}

export async function buildPages(sample, dest, { publicSite = false } = {}) {
  const css = await readFile(new URL('page.css', import.meta.url), 'utf8');
  await mkdir(join(dest, 'zh'), { recursive: true });
  for (const zh of [false, true]) {
    await writeFile(join(dest, zh ? 'zh' : '', 'index.html'), render(sample, css, zh, publicSite));
    if (publicSite) {
      const name = 'flowcheck-' + (zh ? 'zh' : 'en') + '.png';
      await copyFile(new URL('../docs/assets/' + name, import.meta.url), join(dest, name));
    }
  }
  await writeFile(join(dest, 'sample.json'), JSON.stringify(sample, null, 2) + '\n');
}
