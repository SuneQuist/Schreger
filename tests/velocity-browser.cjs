// Optional integration test. Start Vite, install Playwright + Chromium in
// the test environment, then run node tests/velocity-browser.cjs [studio URL].
const { chromium } = require('playwright');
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
    await check(100);
    await clickNote('C4', 30);
    await field.fill('37');
    await clickNote('E4', 150);
    await check(100);
    await clickNote('C4', 30);
    await check(37);
    await field.fill('0');
    await clickNote('G4', 244);
    await check(0, false);
    await clickNote('G4', 244);
    await check(100);
    await clickNote('C4', 30);
    await check(0);
    await page.keyboard.down('Shift');
    await clickNote('E4', 150);
    await page.keyboard.up('Shift');
    await check('');
    assert.equal(await field.getAttribute('placeholder'), 'Mixed');
    await field.fill('84');
    await field.press('Enter');
    await check(84);
    await page.keyboard.press('Control+z');
    await check(0, false);
    await clickNote('C4', 30);
    await check(0);
    await clickNote('E4', 150);
    await check(100);
    await page.keyboard.press('Control+Shift+z');
    await check(0, false);
    await clickNote('E4', 150);
    await check(84);
    await field.fill('231');
    await field.press('Tab');
    await check(127);
    await field.fill('');
    await field.press('Tab');
    await check(127);
    await field.fill('9');
    await field.press('Escape');
    await check(127);
    console.log('Piano roll, instant switching, silence, mixed group, undo/redo and input normalization passed');

    await page.getByRole('button', { name: 'Scoresheet', exact: true }).click();
    await check(127);
    const heads = page.locator('.score-surface .vf-notehead');
    await heads.first().waitFor();
    await field.fill('64');
    // VexFlow overlays each notehead with a transparent hit target.
    await heads.first().click({ force: true });
    await check(84);
    await heads.nth(2).click({ force: true }); // Index 1 is the intervening rest.
    await check(64);
    await page.getByRole('button', { name: 'Keyboard', exact: true }).click();
    await check(64);
    await clickNote('G4', 270);
    await check(100);
    console.log('Scoresheet editing and switching back to the grid passed');

    await page.setViewportSize({ width: 390, height: 844 });
    const dismiss = page.locator('.toast-dismiss');
    if (await dismiss.isVisible()) await dismiss.click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.locator('.settings-category').filter({ hasText: 'Instrument, notation' }).click();
    await check(100);
    await field.fill('20');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.setViewportSize({ width: 1366, height: 935 });
    await check(20);
    assert.deepEqual(errors, []);
    console.log('Mobile editing and desktop synchronization passed');
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
