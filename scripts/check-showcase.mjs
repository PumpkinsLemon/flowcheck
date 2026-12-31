import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { openBrowser } from '../lib/ui/chrome.mjs';

const site = resolve(process.argv[2] ?? 'dist/pages');
const makeCards = process.argv.includes('--cards');
const dir = resolve('dist/preview');
await mkdir(dir, { recursive: true });
const { rounds, cases } = JSON.parse(await readFile(join(site, 'sample.json'), 'utf8'));
if (!process.argv[2]) {
  // The public artifact has a strict allowlist. Neither app reports nor fixture
  // databases may appear even if a previous build left files in the directory.
  const files = await readdir(site, { recursive: true });
  assert.deepEqual(files.sort(), [
    'flowcheck-en.png',
    'flowcheck-zh.png',
    'index.html',
    'sample.json',
    'zh',
    'zh/index.html',
  ]);
}
const browser = await openBrowser(true);
async function snap(name) {
  const png = await browser.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  await writeFile(join(dir, name + '.png'), Buffer.from(png.data, 'base64'));
}
const resize = (width, height) =>
  browser.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
try {
  await browser.send('Emulation.setScrollbarsHidden', { hidden: true });
  for (const lang of ['en', 'zh']) {
    const page = join(site, lang === 'zh' ? 'zh' : '', 'index.html');
    const loaded = once(browser.events, 'Page.loadEventFired', { signal: AbortSignal.timeout(15000) });
    await browser.send('Page.navigate', { url: pathToFileURL(page).href });
    await loaded;
    for (const width of [1280, 812, 390, 320]) {
      await resize(width, width === 1280 ? 890 : 865);
      const stats = await browser.evaluate(`({
        lang:document.documentElement.lang,
        width:document.documentElement.scrollWidth,
        cases:document.querySelectorAll('details').length,
        top:document.querySelector('.top').offsetHeight,
        link:document.querySelector('.lang').href
      })`);
      assert.equal(stats.lang.slice(0, 2), lang);
      assert.equal(stats.cases, cases.length);
      assert.equal(stats.width, width, 'Horizontal overflow on ' + lang + ' ' + width);
      assert.equal(stats.link, pathToFileURL(join(site, lang === 'zh' ? '' : 'zh', 'index.html')).href);
      for (const [i, round] of rounds.entries()) {
        await browser.evaluate(`document.querySelectorAll('input[name=run]')[${i}].click()`);
        const result = await browser.evaluate(`({
          receipt:[...document.querySelectorAll('.paper')].filter(e=>e.offsetWidth).map(e=>e.querySelector('.total strong').innerText),
          count:document.querySelector('.trail strong').innerText
        })`);
        assert.deepEqual(result.receipt, ['¥' + round.amount]);
        assert.equal(
          result.count,
          Object.values(round.passed).filter(Boolean).length + ' / ' + cases.length,
        );
        if ([1280, 390].includes(width) || (width === 320 && i === 0))
          await snap(lang + '-' + width + '-' + i);
      }
      console.log(lang, width, stats.top, 'OK');
    }
    const detailsOK = await browser.evaluate(`(()=>{
      const rows=[...document.querySelectorAll('details')];
      return rows.every(row=>{
        const wasOpen=row.open;
        row.querySelector('summary').click();
        const worked=row.open!==wasOpen;
        row.querySelector('summary').click();
        return worked && row.open===wasOpen;
      });
    })()`);
    assert(detailsOK, 'Evidence rows must expand and collapse');
    await resize(1180, 940);
    await browser.evaluate("document.querySelector('#cases').scrollIntoView()");
    await snap(lang + '-details');
    if (makeCards) {
      assert.equal(cases.length, 5);
      await resize(1280, 640);
      const bottom = await browser.evaluate(`(()=>{
        document.querySelector('input[value="0"]').click();
        const style=document.createElement('style');
        style.textContent='body{overflow:hidden}html{overflow:hidden}.top{height:640px}header{height:104px}header nav{font:18px var(--mono)}.brand{font-size:31px}.brand svg{width:40px;height:40px}.hero{height:480px;padding:0;gap:10px}.trail{display:none}.story p{max-width:534px;font-size:21px}.sample{font:600 19px/1.5 var(--mono);margin-top:35px;color:#c6fa68}.receipt{transform:rotate(5deg) scale(1.14)}';
        document.head.append(style);
        document.querySelector('nav').textContent='github.com/PumpkinsLemon/flowcheck';
        const text=document.createElement('div');text.className='sample';
        text.innerText='${lang === 'zh' ? '修复前后 · 通过用例' : 'Tests passed'}   ${rounds.map((r) => Object.values(r.passed).filter(Boolean).length + ' / ' + cases.length).join('   →   ')}';
        document.querySelector('fieldset').replaceWith(text);
        window.scrollTo(0,0);
        return Math.max(text.getBoundingClientRect().bottom,document.querySelector('.receipt').getBoundingClientRect().bottom)
      })()`);
      assert(bottom < 634, 'Poster content exceeds canvas');
      await snap('flowcheck-' + lang);
    }
  }
} finally {
  await browser.close();
}
