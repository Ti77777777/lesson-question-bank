// Optional browser regression test. Run against the seeded demo app, never a live class.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const {chromium} = createRequire(import.meta.url)('playwright-core');
const address = new URL(process.argv[2] || 'http://127.0.0.1:8760');
assert.ok(address.protocol === 'http:' && ['127.0.0.1','localhost'].includes(address.hostname));
const browser = await chromium.launch({channel:'chrome'});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const open = async (route, selector) => {
    await page.goto(address.origin + '/#/' + route);
    await page.locator(selector).first().waitFor({state:'visible'});
    await page.evaluate(() => document.fonts.ready);
  };
  const stem = '已知 $\\frac{' + 'x+'.repeat(46) + '1}{\\sqrt{x^2+1}}$，求值。';
  await page.route('**/api/collections/COL000001', async route => {
    const response = await route.fetch();
    const json = await response.json();
    Object.assign(json.items[0].question, {short_name:'', stem_preview:stem});
    await route.fulfill({response, json});
  });
  const checkFormula = async selector => {
    const field = page.locator(selector).first();
    await field.locator('.katex').first().waitFor({state:'visible'});
    await page.evaluate(() => document.fonts.ready);
    const info = await field.evaluate(el => {
      el.scrollLeft = el.scrollWidth;
      const end = el.querySelector('.katex').getBoundingClientRect().right;
      return { raw:el.dataset.mathRaw, end:end - el.getBoundingClientRect().right,
        width:el.clientWidth, height:el.clientHeight, clipped:el.scrollHeight - el.clientHeight,
        overflow:getComputedStyle(el).overflowX };
    });
    assert.equal(info.raw, stem);
    assert.equal(info.overflow, 'auto');
    assert.ok(info.end < 2 && info.width >= 170 && info.height >= 24 && info.clipped < 3, JSON.stringify(info));
  };

  for (const width of [320, 390, 768, 1024, 1380]) {
    await page.setViewportSize({width, height:850});
    await open('collection/COL000001', '.item-stem .katex');
    await checkFormula('.item-stem');
    await page.locator('[data-settings]').first().click();
    await checkFormula('.item-settings-preview');
    await page.keyboard.press('Escape');

    await open('question/Q000001', '.q-stem-full .katex');
    const top = await page.locator('.detail-top > :first-child').evaluate(el =>
      el.getBoundingClientRect().bottom - el.lastElementChild.getBoundingClientRect().bottom);
    assert.ok(top < 40, 'Extra space below the question heading at width ' + width);
    const sizes = await page.locator('.q-stem-full, .opt [data-rich], .block-text, .steps').evaluateAll(nodes =>
      nodes.map(el => [parseFloat(getComputedStyle(el).fontSize),
        el.querySelector('.katex') && parseFloat(getComputedStyle(el.querySelector('.katex')).fontSize)]));
    assert.ok(sizes.length >= 6);
    for (const [text, math] of sizes) {
      assert.ok(text >= 18);
      if (math) assert.ok(math >= 1.2 * text);
    }
    await page.locator('.detail-actions .compact-actions summary').click();
    const menu = await page.locator('.detail-actions .compact-actions > div').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width);

    await open('sources', '.workspace-bulk summary');
    await page.locator('.workspace-bulk summary').click();
    const overlaps = await page.locator('[data-bulk]').evaluateAll(fields =>
      fields.some(el => el.getBoundingClientRect().right > el.parentElement.getBoundingClientRect().right + 1));
    assert.equal(overlaps, false, 'Overlapping source fields at width ' + width);
  }
  assert.deepEqual(errors, []);
  console.log('Browser checks passed at 5 viewport widths.');
} finally {
  await browser.close();
}
