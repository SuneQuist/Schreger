// Run node tests/excitation-ui-browser.cjs [studio URL] with CHROMIUM_PATH set.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:1366,height:935}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(15000);
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    const grid=page.locator('.grid-notes');
    await grid.waitFor();
    for(const [pitch,x] of [['C4',3],['E4',123]]) {
      const row=await page.locator('.grid-label-row[title="'+pitch+'"]').boundingBox();
      await page.mouse.click((await grid.boundingBox()).x+x,row.y+row.height/2);
    }
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const board=page.locator('dialog.soundboard'), panel=board.locator('details[data-excitation]');
    const button=(name,root=panel)=>root.getByRole('button',{name,exact:true});
    const slider=name=>panel.getByRole('slider',{name,exact:true});
    const check=(instrument,note)=>page.waitForFunction(([s,n])=>{
      const t=JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0];
      return t?.notes.length===2 && !t.notes[0].excitation &&
        (t.excitation?.blend ?? null)===s && (t.notes[1].excitation?.blend ?? null)===n;
    },[instrument,note]);
    await button('Shaping',board).click();
    if (!await panel.evaluate(el=>el.open)) await panel.locator(':scope > summary').click();
    assert.equal(await panel.getByRole('slider').count(),9);
    const blend=slider('Excitation blend');
    assert.equal(await blend.inputValue(),'0');
    await blend.press('ArrowUp');
    await check(1,null);
    await button('Selected notes').click();
    await button('Firm attack').click();
    await check(1,71);
    assert.equal(await blend.inputValue(),'72');
    assert.equal(await slider('Grip').inputValue(),'66');
    await slider('Grip').press('ArrowDown');
    assert.equal(await slider('Grip').inputValue(),'65');
    await check(1,71);
    await button('Reset excitation').click();
    await check(1,null);
    assert.equal(await blend.inputValue(),'1');
    await button('Undo',board).click();
    await check(1,71);
    await button('Redo',board).click();
    await check(1,null);
    await button('Whole instrument').click();
    await button('Reset excitation').click();
    await check(null,null);
    assert.deepEqual(errors,[]);
    console.log('Excitation knobs, note presets, scoped resets, undo and redo passed');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
