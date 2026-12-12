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
  // Exercise draft rendering without saving settings or creating releases.
  await page.route('**/api/collections/COL000002/layout', async route => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({json:{revision:'test-only'}});
    }
    const response = await route.fetch();
    const json = await response.json();
    const items = json.snapshot.items;
    assert.equal(items.length, 6);
    json.snapshot.options.cover = true;
    json.snapshot.options.options_layout = 'auto';
    json.layout.items = {};
    items.forEach((item, i) => {
      const settings = {space_mm:40, page_break_before:false};
      if (!i) Object.assign(settings, {options_layout:'vertical', keep_together:false});
      json.layout.items[item.id] = settings;
      Object.assign(item, settings);
    });
    Object.assign(json.base_items.find(row => row.id === items[0].id), {space_mm:40, page_break_before:false});
    return route.fulfill({response, json});
  });
  await open('layout/COL000002', '.paper-stem .katex');
  const choices = page.locator('.paper-choices').first();
  assert.match(await choices.getAttribute('class'), /vertical/);
  await page.locator('[data-item-settings] summary').click();
  await page.locator('[data-reset]').click();
  assert.match(await choices.getAttribute('class'), /horizontal/);
  assert.equal(await page.locator('[data-item="keep_together"]').isChecked(), true);
  for (const [version, pages] of [['student',3], ['answer',2], ['teacher',3]]) {
    await page.selectOption('[data-version]', version);
    let previous;
    for (const zoom of ['1','0.8','0.65']) {
      await page.selectOption('[data-zoom]', zoom);
      const distribution = await page.locator('.layout-paper').evaluateAll(sheets =>
        sheets.map(sheet => [...sheet.querySelectorAll('article')].map(row => row.dataset.paperItem)));
      assert.equal(distribution.length, pages);
      if (previous) assert.deepEqual(distribution, previous);
      previous = distribution;
      assert.equal(await page.locator('.paper-stem').first().evaluate(el => getComputedStyle(el).fontSize), '16px');
      assert.equal(await page.locator('.layout-paper :is(.tex-src, .katex-error)').count(), 0);
      const blanks = await page.locator('.paper-space').evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().height));
      assert.equal(blanks.length, version === 'student' ? 6 : 0);
      for (const height of blanks) assert.ok(Math.abs(height / Number(zoom) * 25.4 / 96 - 40) < .1);
      if (version !== 'student') assert.match(await page.locator('.paper-solution').first().textContent(), /选 C/);
    }
  }
  await page.waitForFunction(() => document.querySelector('[data-save-state]').textContent === '已保存');
  assert.deepEqual(errors, []);
  console.log('Browser checks passed at 5 viewport widths.');
} finally {
  await browser.close();
}
