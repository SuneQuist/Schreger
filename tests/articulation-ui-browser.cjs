// Optional Vite integration test. Install Playwright Core and set CHROMIUM_PATH.
// Run node tests/articulation-ui-browser.cjs [studio URL].
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 935 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(9000);
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    // RC24 starts a new project on piano. Choose the bass model explicitly
    // to exercise the quick gestures using the same keyboard layout.
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    await page.getByRole('button',{name:'Model',exact:true}).click();
    await page.getByLabel('Instrument family',{exact:true}).filter({visible:true}).last().selectOption('bass');
    await page.getByRole('button',{name:'Close Soundboard'}).click();
    const grid = page.locator('.grid-notes');
    const select = name => page.getByRole('combobox', { name, exact: true });
    const button = name => page.getByRole('button', { name, exact: true });
    const technique = select('Selected notes articulation');
    const string = select('Selected note string');
    const clickNote = async (pitch, offset) => {
      const row = await page.locator('.grid-label-row[title="' + pitch + '"]').boundingBox();
      const bounds = await grid.boundingBox();
      await page.mouse.click(bounds.x + offset, row.y + row.height / 2);
    };
    await grid.waitFor();
    assert.ok(await technique.isDisabled());
    await page.locator('.snap-control select').selectOption({ label: '1/16T' });
    await page.locator('.note-length select').selectOption({ label: '1/16T' });
    await clickNote('C4', 3);
    assert.equal(await technique.inputValue(), 'normal');
    await technique.selectOption('slap');
    assert.equal(await grid.locator('rect title').first().textContent(), 'C4 · Slap');
    await string.selectOption('1');
    assert.equal(await string.inputValue(), '1');
    await clickNote('E4', 124);
    assert.equal(await technique.inputValue(), 'normal');
    await technique.selectOption('pop');
    await page.keyboard.down('Shift');
    await clickNote('C4', 3);
    await page.keyboard.up('Shift');
    assert.equal(await technique.inputValue(), '');
    assert.equal(await technique.locator('option:checked').innerText(), 'Mixed');
    await technique.selectOption('dead');
    await technique.press('Tab');
    await page.keyboard.press('Control+z');
    await clickNote('C4', 3);
    assert.equal(await technique.inputValue(), 'slap');
    assert.equal(await string.inputValue(), '1');
    await page.keyboard.press('Control+Shift+z');
    await clickNote('E4', 124);
    assert.equal(await technique.inputValue(), 'dead');
    console.log('Triplet note entry, individual techniques, explicit string, mixed selection and grouped history passed');

    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const board = page.locator('dialog.soundboard');
    const action = name => board.getByRole('button', { name, exact: true });
    await action('Articulation').click();
    assert.equal(await select('Audition articulation').inputValue(), 'dead');
    await select('Audition articulation').selectOption('pull');
    await action('Enable audio').click();
    await action('Audition note').click({timeout:30000});
    await page.waitForTimeout(600);
    await select('Audition articulation').selectOption('slide');
    await action('Audition note').click();
    await page.waitForTimeout(600);
    console.log('Soundboard paired pull-off and slide audition completed');
    const enabled = board.getByRole('checkbox', { name: 'String simulation' });
    const blend = board.getByRole('slider', { name: 'Simulation blend', exact: true });
    assert.equal(await board.locator('.articulation-knobs input[type=range]').count(), 10);
    const original = Number(await blend.inputValue());
    await blend.press('ArrowUp');
    assert.equal(await blend.inputValue(), String(original + 1));
    await action('Undo').click();
    assert.equal(await blend.inputValue(), String(original));
    await action('Redo').click();
    assert.equal(await blend.inputValue(), String(original + 1));
    await enabled.uncheck();
    assert.ok(await blend.isDisabled());
    await action('Reset articulation').click();
    assert.ok(await enabled.isChecked());
    assert.equal(await blend.inputValue(), String(original));
    await blend.press('ArrowUp');
    await page.setViewportSize({ width: 375, height: 812 });
    for (const selector of ['.board-tabs', '.board-scroll', '.articulation-panel']) {
      assert.ok(await board.locator(selector).evaluate(el => el.scrollWidth <= el.clientWidth + 1), selector);
    }
    await action('Close Soundboard').click();
    console.log('Articulation controls, bypass, reset, undo, redo and phone-width board passed');

    await button('Settings').click();
    await page.locator('.settings-category').filter({ hasText: 'Instrument, notation' }).click();
    assert.ok(await technique.isDisabled());
    await button('Close').click();
    await page.setViewportSize({ width: 1366, height: 935 });
    await clickNote('C4', 3);
    await page.setViewportSize({ width: 375, height: 812 });
    await button('Settings').click();
    await page.locator('.settings-category').filter({ hasText: 'Instrument, notation' }).click();
    await technique.selectOption('palmMute');
    await button('Close').click();
    await page.waitForFunction(() => {
      const track = JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0];
      return track?.notes.some(note => note.articulation === 'palmMute');
    });
    await page.reload();
    await page.locator('.mobile-soundboard').click();
    await action('Articulation').click();
    assert.equal(await blend.inputValue(), String(original + 1));
    await action('Close Soundboard').click();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0]);
    assert.equal(saved.notes.length, 2);
    assert.ok(saved.notes.every(note => note.duration === 160 && note.start % 160 === 0));
    assert.equal(saved.notes.find(note => note.key === 60).articulation, 'palmMute');
    assert.equal(saved.notes.find(note => note.key === 60).fingering.string, 1);
    assert.equal(saved.notes.find(note => note.key === 64).articulation, 'dead');
    assert.equal(saved.articulation.blend, original + 1);
    assert.deepEqual(errors, []);
    console.log('Mobile editing, retained fingerings and autosave of 160-tick triplets with model settings passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
