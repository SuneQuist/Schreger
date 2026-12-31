// Optional Vite integration test. Install Playwright Core and set CHROMIUM_PATH.
// Run node tests/physical-ui-browser.cjs [studio URL].
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 935 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(24000);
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
    await button('Adjust note').click();
    const modal = page.locator('dialog.combine-dialog[open]');
    await modal.getByLabel('Damping').selectOption('palm');
    await modal.getByLabel('Transition').selectOption('bend');
    await modal.getByLabel('Bend in semitones').fill('-1.5');
    await modal.getByText('Apply', { exact:true }).click();
    assert.equal(await technique.inputValue(), 'custom');
    assert.equal(await grid.locator('rect title').first().textContent(), 'C4 · Slap · Palm mute · Bend -1.5 st');
    await button('Adjust note').click();
    await modal.getByLabel('Damping').selectOption('dead');
    assert.ok(await modal.getByLabel('Transition').isDisabled());
    await modal.getByText('Cancel').click();
    await technique.selectOption('normal');
    await technique.press('Tab');
    await page.keyboard.press('Control+z');
    await clickNote('C4',3);
    assert.equal(await technique.inputValue(),'custom');
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const board = page.locator('dialog.soundboard');
    const control = (role, name)=>board.getByRole(role,{ name,exact:true });
    const panel = name=>control('button',name).click();
    const slider = name=>control('slider',name);
    await panel('Strings');
    await panel('Eight-string bass');
    assert.equal(await slider('Interval').inputValue(),'12');
    assert.equal(await slider('Delay').count(),0);
    await board.getByText('Advanced companion settings',{exact:true}).click();
    assert.equal(await slider('Delay').inputValue(),'2.5');
    assert.equal(await slider('Detune').inputValue(),'3');
    await select('Companion voice').selectOption({index:1});
    await select('Per string').selectOption('2');
    await select('Winding').selectOption('flat');
    await slider('Relative volume').press('ArrowUp');
    await panel('Undo');
    assert.equal(await slider('Relative volume').inputValue(),'35');
    await panel('Redo');
    assert.equal(await slider('Relative volume').inputValue(),'36');
    for (const width of [1366,375,320]) {
      await page.setViewportSize({width,height:820});
      for (const name of ['Strings','Material','Articulation']) {
        await panel(name);
        if (name==='Articulation') await board.locator('summary').filter({hasText:'Contact and release'}).click();
        const extra = await board.locator('.board-scroll').evaluate(el=>el.scrollWidth-el.clientWidth);
        assert.ok(extra<=1, name+' overflow at '+width+' by '+extra);
      }
    }
    await slider('Release noise').press('ArrowUp');
    await panel('Material');
    await select('Material').selectOption('bronze');
    await slider('Harmonic decay').press('ArrowDown');
    assert.equal(await select('Material').inputValue(),'custom');
    await select('Quality').selectOption('eco');
    await panel('Close Soundboard');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].articulation?.physical?.quality==='eco');
    await page.setViewportSize({width:1366,height:935});
    await page.reload();
    await page.locator('[title="Ctrl+Right"]').waitFor();
    const t = await page.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0]);
    assert.deepEqual(t.notes[0].actions,{strike:'slap',mute:'palm',transition:'bend',bend:-1.5});
    const p=t.articulation.physical;
    assert.equal(p.material.decay,30);
    assert.equal(p.strings.winding,'flat');
    assert.equal(p.contact.releaseNoise,16);
    assert.equal(p.companion.volume,36);
    assert.equal(p.companion.count,2);
    assert.ok(p.companion.alternate);
    assert.deepEqual(errors,[]);
    console.log('Combined actions, history, octave setup, alternate preset, material edits, 320px layout and project persistence passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
