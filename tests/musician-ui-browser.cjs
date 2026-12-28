// Run node tests/musician-ui-browser.cjs [Vite URL] with Playwright Core
// installed and CHROMIUM_PATH pointing to a local Chromium executable.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:1366,height:935}});
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('dialog',dialog=>dialog.accept());
    page.setDefaultTimeout(30000);
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    const fixture=await page.evaluate(async()=>{
      const {createProject,makeTrack,makeNote,gm,PPQ}=await import('/src/core/project.ts');
      const p=createProject();
      p.name='Ensemble checks';
      const kit=makeTrack(gm(0,'Test kit',true));
      kit.notes=[makeNote(36,0,PPQ,112)];
      p.tracks.push(kit);
      return p;
    });
    await page.locator('input[accept*=".schreger"]').setInputFiles({
      name:'musicians.music.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))
    });
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.name==='Ensemble checks');
    await page.keyboard.press('Control+ArrowRight');
    const grid=page.locator('.grid-notes');
    await grid.waitFor();
    const row=await page.locator('.grid-label-row[title="C4"]').boundingBox();
    const bounds=await grid.boundingBox();
    await page.mouse.click(bounds.x+3,row.y+row.height/2);
    const board=page.locator('dialog.soundboard');
    const control=(role,name)=>board.getByRole(role,{name,exact:true});
    const button=name=>control('button',name);
    const check=name=>control('checkbox',name);
    const knob=name=>control('slider',name);
    const field=name=>control('combobox',name);
    const choose=name=>board.getByRole('region',{name:'Human performance'}).getByText(name,{exact:true}).click();
    const open=async()=>{
      await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
      await button('Musicians').click();
    };
    await open();
    assert.equal(await button('A · Original').getAttribute('aria-pressed'),'true');
    await button('Protect selected').click();
    assert.ok(await button('Unprotect selected').isEnabled());
    await button('Unprotect selected').click();
    await button('Protect selected').click();
    await field('Musician preset').selectOption('funk');
    assert.equal(await button('B · Performed').getAttribute('aria-pressed'),'true');
    await knob('Global humanization').press('ArrowRight');
    assert.equal(await knob('Global humanization').inputValue(),'71');
    await field('Soundboard scope').selectOption({index:1});
    await field('Musician preset').selectOption('jazz');
    await field('Soundboard scope').selectOption({index:0});
    assert.equal(await field('Musician preset').inputValue(),'funk');
    await field('Soundboard scope').selectOption({index:1});
    assert.equal(await field('Musician preset').inputValue(),'jazz');
    await button('Use instrument').click();
    assert.equal(await field('Musician preset').inputValue(),'funk');
    await button('Undo').click();
    assert.equal(await field('Musician preset').inputValue(),'jazz');
    console.log('Implicit section override, inheritance, note protection and undo passed');
    await choose('Ensemble clock');
    await field('Rhythmic reference').selectOption(fixture.tracks[1].id);
    await check('Follow kick drum').check();
    await choose('Timing');
    await knob('Beat offset').press('ArrowUp');
    assert.equal(await field('Musician preset').inputValue(),'custom');
    await choose('Expression');
    await choose('Movement');
    await check('Show playability checks').check();
    await board.getByText('No playability issues detected for this part.').waitFor();
    const seed=control('spinbutton','Performance seed');
    await seed.fill('42');
    await seed.press('Tab');
    assert.equal(await seed.inputValue(),'42');
    await button('Generate new performance').click();
    assert.notEqual(await seed.inputValue(),'42');
    await check('Freeze performance').check();
    assert.ok(await knob('Beat offset').isDisabled());
    assert.ok(await button('Generate new performance').isDisabled());
    assert.ok(await field('Musician preset').isDisabled());
    await button('A · Original').click();
    assert.equal(await button('A · Original').getAttribute('aria-pressed'),'true');
    await button('B · Performed').click();
    await check('Freeze performance').uncheck();
    await button('Reset performance').click();
    assert.equal(await button('A · Original').getAttribute('aria-pressed'),'true');
    assert.equal(await field('Musician preset').inputValue(),'studio');
    await button('Undo').click();
    assert.equal(await field('Musician preset').inputValue(),'custom');
    assert.ok(await check('Follow kick drum').isChecked());
    console.log('Follower, custom controls, A/B, seed, freeze and reset passed');
    for (const width of [375,320]){
      await page.setViewportSize({width,height:820});
      const overflow=await board.locator('.board-scroll').evaluate(el=>el.scrollWidth-el.clientWidth);
      assert.ok(overflow<=1,'Musician controls overflow by '+overflow);
    }
    await button('Close Soundboard').click();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.ensemble?.kick);
    const p=await page.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')));
    assert.equal(p.tracks[0].notes[0].protected,true);
    assert.equal(p.tracks[0].notes[0].velocity,100);
    assert.equal(p.tracks[0].notes[0].start,0);
    assert.equal(p.tracks[0].musician.preset,'funk');
    assert.equal(p.tracks[0].sections[0].musician.preset,'custom');
    assert.equal(p.tracks[0].sections[0].sound,undefined);
    assert.equal(p.ensemble.leader,fixture.tracks[1].id);
    assert.equal(p.ensemble.amount,71);
    await page.setViewportSize({width:1366,height:935});
    await page.reload();
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    await open();
    assert.equal(await field('Musician preset').inputValue(),'funk');
    await choose('Ensemble clock');
    assert.ok(await check('Follow kick drum').isChecked());
    assert.deepEqual(errors,[]);
    console.log('Mobile controls, immutable notes, autosave and reload passed');
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
