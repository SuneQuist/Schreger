// Optional integration test. Start Vite, install Playwright Core + Chromium in
// the test environment, then run node tests/velocity-lane-browser.cjs [studio URL].
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 935 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(5000);
    await page.goto(process.argv[2] || 'http://localhost:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    const grid = page.locator('.grid-notes');
    const field = page.getByLabel('Selected notes velocity', { exact: true });
    const clickNote = async (pitch, offset) => {
      const row = await page.locator(`.grid-label-row[title="${pitch}"]`).boundingBox();
      const bounds = await grid.boundingBox();
      await page.mouse.click(bounds.x + offset, row.y + row.height / 2);
    };
    const check = async (expected, enabled = true) => {
      assert.equal(await field.inputValue(), String(expected));
      assert.equal(await field.isEnabled(), enabled);
    };

    await grid.waitFor();
    await check(0, false);
    await clickNote('C4', 3);
    await check(100);
    await clickNote('E4', 123);
    const plot = page.locator('.velocity-plot');
    const { x, y, height } = await plot.boundingBox();
    const [a, b] = await plot.locator('path').evaluateAll(paths =>
      paths.filter((_, i) => i % 2 === 0).flatMap(p => [...p.getAttribute('d').matchAll(/M([.\d]+) /g)].map(m => +m[1])).sort((a,b) => a-b));
    assert.ok(a < 10 && b > 90);
    const mid = y + height / 2;
    const start = async offset => {
      await page.mouse.move(x + offset, mid);
      await page.mouse.down();
    };
    const drag = (offset, delta) => page.mouse.move(x + offset, mid - delta * (height - 14) / 127, { steps: 4 });
    await start(a);
    await drag(a, -40);
    await check(60);
    await page.mouse.up();
    await check(60);
    await page.keyboard.press('Control+z');
    await page.mouse.click(x+a, mid);
    await check(100);
    await page.keyboard.down('Shift');
    await page.mouse.click(x+b, mid);
    await page.keyboard.up('Shift');
    await start(b);
    await drag(b, -20);
    await page.mouse.up();
    await check(80);
    await start(a);
    await drag(a, -25);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await check(80);
    await page.mouse.click(x+b, mid);
    await check(80);
    await page.mouse.click(x+a, mid);
    await check(80);
    await plot.press('ArrowUp');
    await check(81);
    await page.mouse.click(x+b+35, mid);
    await check(0, false);
    await page.locator('.velocity-lane').getByText('Draw').click();
    await page.mouse.move(x+a, y+height-7);
    await page.mouse.down();
    await page.mouse.move(x+b, y+7, { steps: 1 });
    await page.mouse.up();
    await page.locator('.velocity-lane').getByText('Draw').click();
    await page.mouse.click(x+a, mid);
    await check(0);
    await page.mouse.click(x+b, mid);
    await check(127);
    await page.getByRole('button', { name: 'Enable audio', exact: true }).click();
    await page.locator('.transport-play:visible').click({timeout:15000});
    await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    assert.equal(await plot.getAttribute('aria-disabled'), 'false');
    await start(a);
    await drag(a, 55);
    await page.mouse.up();
    await check(55);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.mouse.click(x+a, mid);
    await check(55);
    await page.getByLabel('Velocity lane', { exact: true }).click();
    assert.equal(await plot.count(), 0);
    assert.deepEqual(errors, []);
    console.log('Velocity drag, live field, undo, Shift group, Escape, keyboard, Draw, playback and collapse passed');
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
