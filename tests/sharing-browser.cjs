// Optional integration test. Start Vite, install Playwright Core + Chromium in
// the test environment, then run node tests/sharing-browser.cjs [studio URL].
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
    const open = async () => {
      await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
      await button('Effects').click();
      await board.getByText('Advanced variation ranges',{exact:true}).click();
      await board.getByText('Mechanical noise',{exact:true}).click();
    };
    const board = page.locator('dialog.soundboard');
    const button = name => board.getByRole('button', { name, exact: true });
    const slider = name => board.getByRole('slider', { name, exact: true });
    const picker = board.getByLabel('Realism preset', {exact:true});
    const close = () => button('Close Soundboard').click();
    await open();
    assert.equal(await picker.inputValue(), 'piano');
    await button('Apply').click();
    assert.equal(await slider('Noise level').inputValue(), '10');
    assert.equal(await slider('Timing').inputValue(), '5');
    await button('Undo').click();
    assert.equal(await slider('Noise level').inputValue(), '0');
    assert.equal(await slider('Timing').inputValue(), '0');
    await button('Redo').click();
    await picker.selectOption('acoustic');
    await button('Apply').click();
    assert.equal(await slider('Noise level').inputValue(), '14');
    await slider('Noise level').press('ArrowUp');
    await board.getByText('Active · Custom').waitFor();
    await button('Advanced').click();
    await button('Master').click();
    await board.getByText('Recording texture',{exact:true}).click();
    await slider('Wow').press('PageUp');
    await close();
    console.log('Suggested, manual and customized presets, undo and redo passed');
    const menu = page.locator('.export-menu:visible');
    const checkbox = menu.getByLabel('Include Schreger project');
    const getFile = async name => {
      await menu.locator('summary').click();
      assert.equal(await checkbox.isChecked(),false);
      await checkbox.check();
      const [download] = await Promise.all([page.waitForEvent('download'),menu.getByRole('button',{name,exact:true}).click()]);
      assert.equal(await checkbox.isChecked(),false);
      await menu.locator('summary').click();
      return { name:download.suggestedFilename(),mimeType:'application/octet-stream',
        buffer: await require('node:fs/promises').readFile(await download.path()) };
    };
    const midi = await getFile('MIDI');
    const xml = await getFile('MusicXML');
    const { BasicMIDI } = await import('spessasynth_core');
    const conventional = BasicMIDI.fromArrayBuffer(Uint8Array.from(midi.buffer).buffer);
    assert.ok(conventional.tracks.length >= 2);
    console.log('Both file downloads passed, SpessaSynth read the MIDI tracks');
    for (const file of [midi,xml]) {
      await open();
      await button('Clear').click();
      await button('Advanced').click();
      await button('Master').click();
      await button('Reset effects').click();
      await close();
      await page.getByRole('button',{name:'Import',exact:true}).first().click();
      const dialog = page.locator('dialog.score-import-dialog');
      await dialog.getByLabel('Choose score file').setInputFiles(file);
      await dialog.getByRole('button',{name:'Restore Schreger project'}).waitFor();
      await dialog.getByText('Open standard score',{exact:true}).click();
      await dialog.getByRole('button',{name:'Open composition'}).waitFor();
      await dialog.getByText('Schreger project',{exact:true}).click();
      await dialog.getByRole('button',{name:'Restore Schreger project'}).click();
      await dialog.waitFor({state:'hidden'});
      await open();
      assert.equal(await slider('Noise level').inputValue(),'15');
      assert.equal(await slider('Timing').inputValue(),'6');
      await button('Advanced').click();
      await button('Master').click();
      await board.getByText('Recording texture',{exact:true}).click();
      assert.equal(await slider('Wow').inputValue(),'10');
      await close();
      console.log(file.name, 'restored custom settings and master wow');
    }
    await page.getByRole('button',{name:'Add track',exact:true}).first().click();
    await page.getByRole('button',{name:'Add track',exact:true}).first().click();
    await open();
    await button('Apply suggestions to unset tracks (2)').click();
    await board.getByText('Active · Acoustic piano').waitFor();
    assert.ok(await button('Apply suggestions to unset tracks (0)').isDisabled());
    await button('Undo').click();
    assert.ok(await button('Apply suggestions to unset tracks (2)').isEnabled());
    await button('Redo').click();
    assert.ok(await button('Apply suggestions to unset tracks (0)').isDisabled());
    await close();
    console.log('Batch applied only to the two new tracks and used one undo step');
    await page.setViewportSize({width:375,height:812});
    await page.locator('.mobile-soundboard:visible').first().click();
    await button('Effects').click();
    assert.ok(await board.locator('.board-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.deepEqual(errors,[]);
    console.log('Narrow preset controls passed');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
