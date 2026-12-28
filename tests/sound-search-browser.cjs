// Run against the development server with Playwright Core and CHROMIUM_PATH.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1520, height: 935 }, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
    page.setDefaultTimeout(15000);
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();

    const board = page.locator('dialog.soundboard');
    const field = board.getByRole('combobox', { name: 'Search Soundboard settings' });
    const results = board.getByRole('listbox', { name: 'Matching settings' });
    const button = name => board.getByRole('button', { name, exact: true });
    const active = () => board.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    const snapshot = () => page.evaluate(() => localStorage.getItem('music-studio-v1-project'));
    const shot = async name => {
      if (process.env.SEARCH_IMAGE) await board.screenshot({path: process.env.SEARCH_IMAGE + name + '.png'});
    };
    const advanced = button('Advanced');
    const extra = ['Velocity test', 'Reference', 'Master'];
    const checkAdvanced = async expanded => {
      assert.equal(await advanced.getAttribute('aria-expanded'), String(expanded));
      const links = board.getByRole('group', { name: 'Advanced panels' }).getByRole('button');
      assert.deepEqual(await links.allInnerTexts(), expanded ? extra : []);
    };
    await checkAdvanced(false);
    await button('Shaping').click();
    await advanced.press('Enter');
    await checkAdvanced(true);
    assert.equal(await button('Shaping').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Tab');
    assert.ok(await button('Velocity test').evaluate(el => el === document.activeElement));
    await page.keyboard.press('Enter');
    await button('Master').click();
    await button('Limiter').click();
    await advanced.click();
    await checkAdvanced(false);
    assert.equal(await button('Shaping').getAttribute('aria-pressed'), 'true');
    await button('Model').click();
    await button('Test velocity').click();
    await checkAdvanced(true);
    assert.equal(await button('Velocity test').getAttribute('aria-pressed'), 'true');
    await button('Sound').click();
    await checkAdvanced(false);
    assert.ok(await button('Undo').isDisabled());

    // Exercise every family against real controls. A conditional result may
    // resolve to its prerequisite, but never to the wrong pane.
    const audit = await board.evaluate(async root => {
      const { FAMILIES } = await import('/src/core/families.ts');
      const { panelNames, settingIndex } = await import('/src/ui/sound-search.ts');
      const { locateControl } = await import('/src/ui/reveal-setting.ts');
      const stages = {effects: 'Level & FX', eq: 'Master EQ', compressor: 'Compressor', limiter: 'Limiter'};
      const missing = new Set();
      let count = 0;
      const frame = () => new Promise(resolve => setTimeout(resolve, 0));
      async function show(selector, text) {
        const tab = [...root.querySelectorAll(selector)].find(el => el.textContent.trim() === text);
        if (!tab) throw Error('Missing button ' + text);
        tab.click();
        await frame();
      }
      for (const { id } of FAMILIES) {
        await show('.board-tabs button', 'Model');
        const select = root.querySelector('select[aria-label="Instrument family"]');
        select.value = id;
        select.dispatchEvent(new Event('change', {bubbles:true}));
        await frame();
        const index = settingIndex(id);
        const names = panelNames(id);
        const main = ['Sound', 'Shaping', 'Automation', names.impact, names.sustain, names.articulation,
          names.material, names.strings, 'Effects', 'Dynamics', 'Model', 'Musicians', 'EQ', 'Recording Space', 'Advanced']
          .filter(Boolean);
        const visible = [...root.querySelectorAll('.board-tabs button')].map(el => el.textContent.trim());
        if (main.join() !== visible.join()) throw Error(id + ' has unexpected tab order ' + visible.join());
        for (const [panel, text] of Object.entries(names)) {
          if (['test', 'reference', 'master'].includes(panel) && root.querySelector('.board-tabs [aria-expanded=false]'))
            await show('.board-tabs button', 'Advanced');
          await show('.board-tabs button', text);
          for (const stage of panel === 'master' ? Object.keys(stages) : [undefined]) {
            if (stage) await show('.master-pages button', stages[stage]);
            const pane = root.querySelector('.board-pane:not(.inactive)');
            const settings = index.filter(x => x.panel === panel && x.stage === stage && !x.pageOnly && !x.analyzer);
            for (const setting of settings) {
              count++;
              if (!locateControl(pane, setting).field) missing.add(setting.path + ' / ' + setting.label);
            }
            for (const knob of pane.querySelectorAll('input.knob-input')) {
              const name = knob.getAttribute('aria-label');
              if (!settings.some(x => (x.target ?? x.label) === name))
                missing.add('Unindexed knob in ' + text + ' / ' + name);
            }
          }
        }
      }
      return { missing: [...missing], count };
    });
    console.log('Checked', audit.count, 'control destinations across 16 families.', audit.missing);
    assert.deepEqual(audit.missing, []);
    await button('Model').click();
    await board.getByLabel('Instrument family', {exact:true}).filter({visible:true}).last().selectOption('bass');
    await button('Sound').click();
    const before = await snapshot();

    for (const name of extra) {
      await checkAdvanced(false);
      await field.fill(name);
      await field.press('Enter');
      await checkAdvanced(true);
      assert.equal(await button(name).getAttribute('aria-pressed'), 'true');
      await button('Sound').click();
    }
    await field.fill('signal inspection');
    await field.press('Enter');
    await checkAdvanced(true);
    assert.equal(await button('Reference').getAttribute('aria-pressed'), 'true');
    assert.ok(await board.locator('details[data-inspection][open] > summary').evaluate(el => el === document.activeElement));
    await button('Sound').click();
    await checkAdvanced(false);
    assert.equal(await snapshot(), before);
    console.log('Advanced disclosure, family ordering, keyboard navigation, search and Signal inspection passed');

    await page.keyboard.press('Control+k');
    await page.keyboard.type('master attack');
    assert.equal(await field.inputValue(), 'master attack');
    await field.press('Enter');
    assert.equal(await active(), 'Attack');
    await checkAdvanced(true);
    assert.equal(await button('Compressor').getAttribute('aria-pressed'), 'true');
    await field.fill('threshold');
    const selected = () => results.getByRole('option', { selected:true }).innerText();
    assert.match(await selected(), /Dynamics/);
    await field.press('ArrowDown');
    assert.match(await selected(), /Master · Compressor/);
    await field.press('ArrowUp');
    await field.press('Enter');
    assert.equal(await button('Dynamics').getAttribute('aria-pressed'), 'true');
    assert.equal(await active(), 'Threshold');

    await field.fill('lookahead');
    await results.getByRole('option').first().click();
    assert.equal(await button('Limiter').getAttribute('aria-pressed'), 'true');
    assert.equal(await active(), 'Lookahead');
    assert.ok(await board.locator('details[open] input[aria-label="Lookahead"]').isVisible());
    await field.fill('attack');
    await shot('desktop');
    await field.fill('nothing matches this');
    assert.match(await results.innerText(), /No matches/);
    await field.press('Escape');
    assert.equal(await field.inputValue(), '');
    assert.ok(await board.isVisible());
    await field.fill('MIDI cc74');
    await field.press('Enter');
    assert.equal(await board.locator('.automation-toolbar select').first().inputValue(), 'tone');
    await field.fill('fundamental');
    await field.press('Enter');
    assert.equal(await active(), 'Harmonic reference');
    assert.equal(await snapshot(), before);
    console.log('Keyboard, matching, escape, advanced controls, master stages and automation passed');

    await field.fill('pickup angle');
    await field.press('Enter');
    assert.ok(await board.getByLabel('Pickup preset').evaluate(el => el === document.activeElement));
    assert.match(await board.locator('.search-hint').innerText(), /pickup/i);
    assert.equal(await snapshot(), before);
    await board.getByLabel('Pickup preset').selectOption('double');
    await page.setViewportSize({ width: 320, height: 740 });
    await field.tap();
    await field.fill('pickup');
    await shot('phone');
    await results.getByRole('option', {name:/Pickup angle/}).tap();
    assert.equal(await active(), 'Pickup angle');
    assert.ok(await board.locator('details[open] input[aria-label="Pickup angle"]').isVisible());
    assert.ok(await board.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await shot('jump');
    await advanced.tap();
    await checkAdvanced(true);
    await button('Reference').tap();
    const badTabs = await board.locator('.board-tabs button').evaluateAll(tabs => tabs
      .filter(el => el.offsetHeight < 44 || el.scrollWidth > el.clientWidth + 1)
      .map(el => el.textContent));
    assert.deepEqual(badTabs, []);
    await advanced.tap();
    await checkAdvanced(false);
    assert.equal(await button('Strings').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(errors, []);
    console.log('Conditional controls, touch search, selection and 320 px layout passed');
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
