// Run node tests/sound-help-browser.cjs [Vite URL] with CHROMIUM_PATH set.
// Exercise the actual mounted controls so hidden or reused panels cannot lend
// their explanations or labels to the current family.
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage({viewport:{width:1366,height:935}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    await page.getByRole('button',{name:'Add track',exact:true}).first().click();
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();

    const board = page.locator('dialog.soundboard');
    const pane = board.locator('.board-pane:not(.inactive)');
    const field = name => board.getByRole('combobox',{name,exact:true});
    const click = name => board.getByRole('button',{name,exact:true}).click();
    const seen = new Set();
    async function inspect(name, expected, advanced, fresh=true) {
      // Check default visibility before expanding to measure every control.
      const current = await pane.evaluate(root => {
        const labels = () => [...root.querySelectorAll('.knob-input')].filter(k => !k.closest('details:not([open])') && k.getClientRects().length)
          .map(k => k.getAttribute('aria-label'));
        const visible = labels();
        const open = root.querySelectorAll('details[open]').length;
        for (const summary of root.querySelectorAll('details:not([open]) > summary')) summary.click();
        const missing = [];
        for (const knob of root.querySelectorAll('.hardware-knob')) {
          const slider = knob.querySelector('.knob-input');
          const label = slider?.getAttribute('aria-label');
          const help = document.getElementById(slider?.getAttribute('aria-describedby'));
          if (!label || !knob.contains(help) || !help.textContent.trim() || !help.getClientRects().length)
            missing.push(label ?? '(unnamed)');
        }
        for (const row of root.querySelectorAll('label.meter, .repetition-controls label, .bands-edit label, [aria-label="Instrument variation"] label')) {
          const field = row.querySelector('input, select');
          const linked = field?.getAttribute('aria-describedby');
          const help = linked ? document.getElementById(linked) : row.querySelector('small');
          if (!row.contains(help) || !help.textContent.trim() || !help.getClientRects().length)
            missing.push(field?.getAttribute('aria-label') ?? '(unnamed field)');
        }
        const box = root.closest('.board-scroll');
        return {visible, open, all:labels(), missing, overflow:box.scrollWidth-box.clientWidth};
      });
      if (fresh) assert.equal(current.open,0,name+' should start with technical settings closed');
      assert.deepEqual(current.missing,[],name+' must explain each control');
      assert.ok(current.overflow <= 1,name+' overflowed by '+current.overflow+' px');
      if (expected) assert.ok(current.visible.includes(expected),name+' missing basic '+expected);
      if (advanced) {
        assert.ok(!current.visible.includes(advanced),name+' exposes '+advanced+' on first use');
        assert.ok(current.all.includes(advanced),name+' did not reveal '+advanced);
      }
      for (const label of current.all) seen.add(label);
    }
    const use = async id => {
      await click('Model');
      await field('Instrument family').selectOption(id);
    };
    for (const [tab, basic, extra] of [
      ['Sound','Volume'], ['Shaping','Tone'], ['Effects','Body','Sample start'], ['EQ'],
      ['Dynamics','Ratio','Sidechain HP'], ['Master','Drive','Flutter'],
      ['Compressor','Threshold','Knee'], ['Limiter','Ceiling','Lookahead'],
      ['Musicians',undefined,'Eighth swing'], ['Recording Space']
    ]) {
      if (tab === 'Master') await click('Advanced');
      await click(tab);
      if (tab==='Shaping' && await field('Alternate preset').locator('option').count()>1) {
        await field('Alternate preset').selectOption({index:1});
        await field('Switching').selectOption('velocity');
        await inspect('Sample variation');
        await field('Alternate preset').selectOption({index:0});
      }
      await inspect(tab,basic,extra);
      if (tab==='Musicians') {
        await field('Rhythmic reference').selectOption({index:1});
        if (!await pane.getByRole('slider',{name:'Sync strength'}).count())
          await field('Rhythmic reference').selectOption({index:2});
        await inspect('Follower','Sync strength',undefined,false);
      }
    }
    await click('Move Room mic B');
    assert.ok(await pane.getByRole('slider',{name:'Mic sensitivity'}).isVisible());
    await inspect('Microphone',undefined,undefined,false);
    console.log('Shared panels, master, recording and performance controls passed');

    for (const [family, basic, extra] of [
      ['piano','Felt hardness','Hammer mass'], ['keys','Tip hardness','Pickup proximity'],
      ['drums','Stick hardness','Head tension'], ['metal','Mallet hardness','Inharmonicity']
    ]) {
      await use(family);
      await click('Open impact model');
      await inspect(family,basic,extra);
    }
    await page.setViewportSize({width:320,height:820});
    for (const [family, basic, extra] of [
      ['bowed','Bow pressure','Bow friction'], ['brass','Embouchure','Bell resonance'],
      ['flute','Air angle','Bore resonance'],
      ['reed','Reed bite','Air leakage'], ['freeReed','Bellows pressure','Case resonance'],
      ['voice','Vowel','Vowel focus'], ['synth','Wave shape','Pitch drift']
    ]) {
      await use(family);
      assert.equal(await board.getByRole('button',{name:'Strings',exact:true}).count(),0);
      await click('Open voice model');
      await click('Balanced');
      await inspect(family,basic,extra);
    }
    console.log('Hammer, kit, metal and sustained families including the synthesizer passed');
    for (const family of ['acoustic','nylon','electric','bass']) {
      const electric = family==='electric' || family==='bass';
      await use(family);
      await click('Open strings');
      assert.equal(await field('Pickup preset').count(),Number(electric));
      if (family==='bass') await click('Eight-string bass');
      if (electric) await field('Pickup preset').selectOption('double');
      await inspect(family,'Gauge',electric?'Pickup angle':'Listening point');
    }
    await click('Material');
    await inspect('Material','Harmonic decay','Density');
    await click('Articulation');
    await inspect('Articulation','Strike strength','Release noise');
    await use('other');
    for (const name of ['Open strings','Open voice model','Open impact model'])
      assert.equal(await board.getByRole('button',{name,exact:true}).count(),0,'Generic family should hide '+name);
    await click('Sound');
    await inspect('Generic','Volume');
    assert.deepEqual(errors,[]);
    console.log('Fretted families and companion controls passed. Unique knob labels checked',seen.size);
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
