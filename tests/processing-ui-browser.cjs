// Optional Vite integration test. Install Playwright Core and set CHROMIUM_PATH.
// Run node tests/processing-ui-browser.cjs [studio URL].
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(60000);
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const board = page.locator('dialog.soundboard');
    const control = (role, name) => board.getByRole(role, { name, exact: true });
    const click = name => control('button', name).click();
    const check = name => control('checkbox', name);
    const field = name => control('spinbutton', name);
    const knob = name => control('slider', name);

    await click('EQ');
    assert.equal(await check('Enable EQ').isChecked(), false);
    await click('Slap bass');
    assert.ok(await check('Enable EQ').isChecked());
    assert.equal(await field('Frequency').inputValue(), '35');
    assert.ok(await field('Gain').isDisabled());
    await click('Band 2');
    assert.equal(await field('Gain').inputValue(), '-4');
    const point = control('button', 'EQ point 2');
    const bounds = await point.boundingBox();
    const x = bounds.x + bounds.width/2, y = bounds.y + bounds.height/2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x+42, y-32, { steps: 8 });
    await page.mouse.up();
    const moved = await field('Gain').inputValue();
    assert.ok(Number(moved) > -4);
    await click('Undo');
    assert.equal(await field('Frequency').inputValue(), '70');
    assert.equal(await field('Gain').inputValue(), '-4');
    await click('Redo');
    assert.equal(await field('Gain').inputValue(), moved);
    await point.press('ArrowDown');
    assert.equal(Number(await field('Gain').inputValue()), Number(moved)-.5);
    await check('Band 2 on').uncheck();
    await check('Automatic gain compensation').check();
    await board.locator('.parameters select').selectOption('notch');
    assert.ok(await field('Gain').isDisabled());
    await field('Q').fill('2.34');
    await field('Q').press('Enter');
    assert.equal(await field('Q').inputValue(), '2.34');
    await click('Dynamics');
    await click('Slap bass');
    assert.equal(await knob('Sidechain HP').count(),0);
    await board.getByText('Advanced compression', { exact:true }).click();
    assert.equal(await knob('Sidechain HP').inputValue(), '68');
    await knob('Attack').press('ArrowUp');
    assert.equal(await knob('Attack').inputValue(), '9.1');
    await click('Effects');
    await click('Reset effects');
    await click('EQ');
    await click('Band 2');
    assert.ok(await check('Enable EQ').isChecked());
    assert.ok(await check('Automatic gain compensation').isChecked());
    assert.ok(!(await check('Band 2 on').isChecked()));
    assert.equal(await field('Q').inputValue(), '2.34');
    console.log('EQ drag, keyboard adjustment, band bypass, undo/redo and independent reset passed');

    await click('Advanced');
    await click('Master');
    await click('Master EQ');
    assert.ok(!(await check('Enable EQ').isChecked()));
    await check('Enable EQ').check();
    await click('Compressor');
    assert.ok(!(await check('Enable compressor').isChecked()));
    await check('Enable compressor').check();
    await click('Limiter');
    await check('Enable limiter').check();
    assert.equal(await knob('Ceiling').inputValue(), '-1');
    await knob('Ceiling').press('ArrowDown');
    await click('Level & FX');
    await click('Reset effects');
    await click('Limiter');
    assert.equal(await knob('Ceiling').inputValue(), '-1.1');
    await click('Harmonics');
    await field('Harmonic reference').fill('55');
    await field('Harmonic reference').press('Enter');
    assert.equal(await field('Harmonic reference').inputValue(), '55');
    assert.ok((await board.locator('.loudness').textContent()).includes('Limiter reduction'));
    console.log('Master EQ, compressor, limiter, signal analysis and independent reset passed');

    // Set SKIP_AUDIO to run only the editor checks in a browser with no audio support.
    if (!process.env.SKIP_AUDIO) {
      await click('EQ');
      await click('Enable audio');
      await control('button', 'Audition note').click({ timeout: 30000 });
      const hasPeak = () => page.waitForFunction(() =>
        /[0-9] dBFS/.test(document.querySelector('dialog.soundboard .loudness').textContent));
      await hasPeak();
      await click('B · Matched dry');
      assert.equal(await control('button', 'B · Matched dry').getAttribute('aria-pressed'), 'true');
      await click('Advanced');
      await click('Master');
      assert.equal(await control('button', 'A · Processed').getAttribute('aria-pressed'), 'true');
      await click('Limiter');
      await click('B · Matched dry');
      await click('Audition note');
      await hasPeak();
      await click('A · Processed');
      console.log('Instrument and master signal meters, audition and A/B reset passed');
    }

    for (const [width, height] of [[1366,900], [880,700], [670,375], [375,812], [320,700]]) {
      await page.setViewportSize({width,height});
      for (const name of ['Master', 'Limiter', 'Dynamics', 'EQ']) {
        if (name === 'Master' && !await control('button', name).isVisible()) await click('Advanced');
        await click(name);
        const overflow = await board.locator('.board-scroll, .board-tabs, .board-tabs button, .parameters').evaluateAll(elements =>
          elements.filter(e => e.scrollWidth > e.clientWidth+1).map(e => e.tagName + '.' + e.className + ' by ' + (e.scrollWidth-e.clientWidth)));
        assert.deepEqual(overflow, [], name + ' at ' + width + ' px ' + overflow.join(', '));
      }
    }
    assert.deepEqual(errors, []);
    console.log('Responsive layout checks passed down to 320px');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
