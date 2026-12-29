// Run node tests/inspection-ui-browser.cjs [studio URL] with CHROMIUM_PATH set.
// The built-in piano and bass model need no uploaded reference recording.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1520, height: 935 }, hasTouch: true });
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();

    const board = page.locator('dialog.soundboard');
    const panel = board.locator('details[data-inspection]');
    const control = (role, name) => board.getByRole(role, { name, exact: true });
    const button = name => control('button', name);
    const select = name => control('combobox', name);
    const check = name => control('checkbox', name);
    const stage = select('Signal stage');
    const snapshot = () => page.evaluate(() => localStorage.getItem('music-studio-v1-project'));
    const change = async (name, value) => {
      const field = control('spinbutton', name);
      await field.fill(String(value));
      await field.press('Tab');
      assert.equal(Number(await field.inputValue()), value);
    };
    const reading = name => panel.locator('tbody tr').filter({
      has: page.getByText(name, { exact: true })
    }).locator('td').first().innerText();
    async function inspect() {
      assert.equal(await stage.count(), 0, 'Stale analysis after changing the source');
      await button('Inspect B').click();
      try {
        await stage.waitFor({ timeout: 60000 });
      } catch (error) {
        console.error(await board.locator('[role=status]').allInnerTexts());
        throw error;
      }
      assert.match(await reading('RMS'), /\d[\d.]* dBFS/);
      const options = await stage.locator('option').allTextContents();
      assert.ok(options.some(name => name.includes('Final output')), options.join(', '));
      return options;
    }

    assert.equal(await button('Advanced').getAttribute('aria-expanded'), 'false');
    await button('Advanced').click();
    await button('Reference').click();
    assert.ok(!await panel.evaluate(el => el.open));
    await panel.locator('summary').first().click();
    await button('Enable audio').click();
    await button('Audition note').waitFor();
    assert.ok(await button('Choose a WAV or MP3').isVisible());
    assert.ok(await button('Compare audio').isDisabled());
    const initial = await snapshot();
    const sample = await inspect();
    assert.ok(sample.some(name => name.includes('SoundFont')), sample.join(', '));
    await select('Audition source').selectOption({ label: 'Model only' });
    const model = await inspect();
    const physical = model.find(name => name.includes('Physical model'));
    assert.ok(physical && !model.some(name => name.includes('SoundFont')), model.join(', '));
    console.log('Inspected the default sample and isolated model without uploading a recording');

    await stage.selectOption({ label: model.find(name => name.includes('Final output')) });
    await select('Overlay').selectOption({ label: physical });
    assert.ok(await button('Play II').isEnabled());
    const original = await reading('RMS');
    await check('Match playback RMS').uncheck();
    assert.equal(await reading('RMS'), original);
    await check('Match playback RMS').check();
    for (const name of ['Play I', 'Play II']) {
      await button(name).click();
      await board.getByText('Playing inspection', { exact: true }).waitFor();
      assert.ok(await button('Audition note').isDisabled(), name + ' should own the audition');
      await button('Stop inspection').click();
      assert.ok(await button('Audition note').isEnabled());
    }
    await check('Align onsets').uncheck();
    await select('Time window').selectOption('Attack');
    assert.notEqual(await reading('RMS'), original);
    await select('Time window').selectOption('Custom');
    await change('From · ms', 40);
    await change('To · ms', 90);
    await change('Band low · Hz', 3000);
    await change('Band high · Hz', 3300);
    await change('Expected pitch · Hz', 220);
    await change('Track partial', 3);
    assert.ok(await control('img', 'Partial 3 over time').isVisible());
    assert.match(await reading('Band level'), /\d[\d.]* dBFS/);
    await check('Show spectrogram for I').check();
    assert.ok(await panel.locator('canvas').evaluate(canvas => {
      const { width, height } = canvas;
      const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
      return width > 1 && height > 1 && data.some((value, i) => value !== data[i % 4]);
    }), 'Expected a non-uniform spectrogram');
    assert.ok(await button('Undo').isDisabled());
    assert.equal(await snapshot(), initial, 'Inspection should not change the project');
    console.log('Stage playback, overlay, RMS, time and frequency windows, partial trace and spectrogram passed');

    await button('Model').click();
    await select('Instrument family').selectOption('bass');
    await page.setViewportSize({ width: 320, height: 740 });
    const search = select('Search Soundboard settings');
    await search.tap();
    await search.fill('Signal inspection');
    await board.getByRole('option', { name: /Signal inspection/ }).tap();
    assert.equal(await button('Advanced').getAttribute('aria-expanded'), 'true');
    assert.ok(await panel.evaluate(el => el.open));
    await select('Pitch').selectOption('43');
    await select('Audition source').selectOption('model');
    const bass = await inspect();
    assert.ok(bass.some(name => name.includes('String vibration')), bass.join(', '));
    assert.match(await panel.innerText(), /\b0 SoundFont attacks/);
    await panel.getByText(/String excitation/).tap();
    const modeTable = control('table', 'Initial string modes');
    await modeTable.waitFor();
    assert.ok(await modeTable.locator('tbody tr').count() > 1);
    assert.match(await modeTable.locator('thead').innerText(), /Actual Hz.*Ideal Hz/);
    await panel.getByText(/Motion and fret contact/).tap();
    await panel.getByText(/Estimated peak initial displacement/).waitFor();
    const modal = select('Track physical mode');
    const ids = await modal.locator('option').evaluateAll(nodes => nodes.map(el => el.value));
    await modal.selectOption(ids.at(-1));
    const graph = control('img', 'Mode ' + ids.at(-1) + ' energy over time');
    assert.ok(await graph.isVisible());
    const clock = control('slider', 'Physical mode time');
    await clock.press('ArrowRight');
    assert.ok(Number(await clock.inputValue()) > 0);
    await clock.press('End');
    assert.ok(Number(await clock.inputValue()) > 800);
    await clock.tap();
    assert.match(await clock.getAttribute('aria-valuetext'), /[0-9]+ ms/);
    assert.ok(Number(await clock.inputValue()) < 800);
    assert.equal(await modal.inputValue(), ids.at(-1));
    console.log('Direct mode tracking, contact diagnostics, keyboard and touch scrubbing passed');
    await check('Show spectrogram for I').check();
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await board.locator('.board-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const bassProject = await snapshot();
    await board.getByText(/Try a change/).tap();
    const evolving = check('Preview evolving harmonics');
    await evolving.setChecked(!await evolving.isChecked());
    await button('Inspect C').tap();
    await stage.locator('option').filter({ hasText: 'C · Adjusted' }).waitFor({ state: 'attached', timeout: 60000 });
    await stage.selectOption({ label: 'C · Adjusted' });
    await select('Overlay').selectOption({ label: 'B · Instrument' });
    const waves = await control('img', 'Stage waveform overlay').locator('path').evaluateAll(paths =>
      paths.slice(1).map(path => path.getAttribute('d')));
    assert.equal(waves.length, 2);
    assert.notEqual(waves[0], waves[1], 'The evolving harmonics switch should change the audio');
    assert.ok(await button('Apply to instrument').isDisabled(), 'The model is enabled only for audition');
    assert.equal(await snapshot(), bassProject);
    console.log('Initial string modes and a temporary C preview with evolving harmonics passed');
    await button('Advanced').tap();
    assert.equal(await panel.count(), 0);
    assert.equal(await button('Model').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(errors, []);
    console.log('Bass signal capture, direct search, 320 px touch layout and return to Model passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
