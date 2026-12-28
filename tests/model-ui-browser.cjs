// Run node tests/model-ui-browser.cjs [Vite URL] with CHROMIUM_PATH set.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:1366,height:935}});
    page.setDefaultTimeout(30000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const board=page.locator('dialog.soundboard');
    const control=(role,name)=>board.getByRole(role,{name,exact:true});
    const button=name=>control('button',name);
    const click=name=>button(name).click();
    const check=name=>control('checkbox',name);
    const field=name=>control('combobox',name);
    const knob=name=>control('slider',name);
    const use=async family=>{
      await click('Model');
      await field('Instrument family').selectOption(family);
    };
    assert.equal(await button('Strings').count(),0);
    await click('Hammer');
    assert.equal(await check('Impact simulation').isChecked(),false);
    await check('Impact simulation').check();
    await knob('Felt hardness').press('ArrowUp');
    await use('keys');
    await click('Hammer');
    await check('Impact simulation').check();
    await field('Exciter').selectOption('reed');
    await use('piano');
    await click('Hammer');
    assert.equal(await knob('Felt hardness').inputValue(),'47');
    await use('drums');
    await click('Kit');
    await check('Impact simulation').check();
    await check('Edit this key only').check();
    await field('Drum key').selectOption('38');
    await field('Technique').selectOption('brush');
    await field('Drum key').selectOption('36');
    assert.equal(await field('Technique').inputValue(),'normal');
    await field('Drum key').selectOption('38');
    assert.equal(await field('Technique').inputValue(),'brush');
    await use('flute');
    assert.equal(await button('Strings').count(),0);
    assert.equal(await button('Hammer').count(),0);
    assert.equal(await button('Kit').count(),0);
    await click('Apply Flute colour');
    await click('EQ');
    await click('Apply Flute EQ');
    await click('Dynamics');
    await click('Apply Flute compressor');
    await use('bass');
    await click('Strings');
    await click('Load Bass guitar model');
    assert.ok(await check('Dynamic fret contact').isChecked());
    await field('Fret material').selectOption('brass');
    await knob('Residual energy').press('ArrowUp');
    await use('nylon');
    await click('Strings');
    await click('Load Nylon guitar model');
    assert.equal(await field('Material').inputValue(),'nylon');
    assert.equal(await button('Eight-string bass').count(),0);
    await use('bass');
    await click('Strings');
    assert.equal(await field('Fret material').inputValue(),'brass');
    assert.equal(await knob('Residual energy').inputValue(),'29');
    console.log('Auto piano, electric piano, kit overrides, family presets and independent string profiles passed');
    await click('Velocity test');
    assert.equal(await field('Test note').inputValue(),'33');
    await click('Enable audio');
    await click('Run velocity test');
    await button('Matched').waitFor({timeout:60000});
    const values=await board.locator('.readings').innerText();
    console.log('Velocity response',values.replace(/\s+/g,' '));
    assert.ok(values.includes('Reference') && values.includes('124'));
    await click('Matched');
    assert.equal(await button('Matched').getAttribute('aria-pressed'),'true');
    await click('Stop test');
    await field('Test source').selectOption('sample');
    assert.equal(await button('Matched').count(),0);
    for(const width of [375,320]){
      await page.setViewportSize({width,height:820});
      for (const tab of ['Model','Strings','Velocity test']){
        await click(tab);
        const overflow=await board.locator('.board-scroll').evaluate(el=>el.scrollWidth-el.clientWidth);
        assert.ok(overflow<=1,tab+' overflow by '+overflow);
      }
    }
    await click('Close Soundboard');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].modelling?.override==='bass');
    const t=await page.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0]);
    assert.equal(t.notes.length,0);
    assert.equal(t.modelling.impacts.drums.overrides[38].technique,'brush');
    assert.equal(t.modelling.impacts.keys.pickup,'reed');
    assert.equal(t.modelling.strings.nylon.physical.material.preset,'nylon');
    assert.equal(t.articulation.physical.frets.residual,29);
    assert.equal(t.mixEffects.processing.eq.enabled,true);
    assert.ok(t.mixEffects.processing.compressor.enabled);
    assert.deepEqual(errors,[]);
    console.log('A1 eight-strike test, matched replay, source change, mobile layout and autosaved settings passed');
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
