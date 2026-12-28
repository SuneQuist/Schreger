// Run node tests/space-ui-browser.cjs [Vite URL] with CHROMIUM_PATH set.
const { chromium }=require('playwright-core');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page=await browser.newPage({viewport:{width:1366,height:935}});
    page.setDefaultTimeout(25000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.on('dialog',d=>d.accept());
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    const p=await page.evaluate(async()=>{
      const {createProject,makeNote,makeTrack,gm,PPQ}=await import('/src/core/project.ts');
      const {defaultEnsemble,musicianPreset}=await import('/src/core/musicians.ts');
      const { spacePreset } = await import('/src/core/space.ts');
      const p=createProject();
      p.bars=16;
      p.name='Room placement';
      p.space = { ...spacePreset('custom'), enabled: false, width: 12.345678, length: 19.9997 };
      p.tracks[0].name='Piano';
      p.tracks[0].notes=Array.from({length:32},(_,i)=>makeNote(60,PPQ*i,PPQ/2,80));
      p.ensemble=defaultEnsemble(124);
      p.tracks[0].musician=musicianPreset('jazz');
      p.tracks.push(makeTrack(gm(33,'Bass')),makeTrack(gm(0,'Kit',true)));
      return p;
    });
    await page.locator('input[accept*=".schreger"]').setInputFiles({
      name:'space.music.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(p))
    });
    const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')));
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.name==='Room placement');
    await page.keyboard.press('Control+ArrowRight');
    const board=page.locator('dialog.soundboard');
    const control=(role,name)=>board.getByRole(role,{name,exact:true});
    const button=name=>control('button',name);
    const check=name=>control('checkbox',name);
    const knob=name=>control('slider',name);
    const field=name=>control('combobox',name);
    const open=async()=>{
      await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
      await button('Recording Space').click();
    };
    await open();
    assert.equal(await check('Enable room').isChecked(),false);
    assert.equal(await field('Environment').locator('option').count(),22);
    await board.getByText('12.35 × 20 m', { exact: true }).waitFor();
    const widthOutput = board.locator('label.meter:has(input[aria-label="Width"]) output');
    assert.equal(await widthOutput.textContent(), '12.35 m');
    const room = (await saved()).space;
    assert.equal(room.width, p.space.width);
    assert.equal(room.length, p.space.length);
    console.log('Room dimensions display at most two decimals and retain imported precision');
    await button('Enable audio').click();
    await button('▶ Play song').click();
    await button('Ⅱ Pause song').waitFor();
    await field('Environment').selectOption('garage');
    assert.ok(await check('Enable room').isChecked());
    const pin=button('Move Piano');
    const start=await pin.boundingBox();
    const x=await knob('Left to right').inputValue();
    await page.mouse.move(start.x+15,start.y+15);
    await page.mouse.down();
    await page.mouse.move(start.x+77,start.y+104,{steps:10});
    await page.mouse.up();
    const after=await knob('Left to right').inputValue();
    assert.ok(+after>+x+5);
    await button('Undo').click();
    assert.equal(await knob('Left to right').inputValue(),x);
    await button('Redo').click();
    assert.equal(await knob('Left to right').inputValue(),after);
    await button('Ⅱ Pause song').waitFor();
    await check('Compensate for distance').check();
    await check('Enable room').uncheck();
    await check('Enable room').check();
    await button('Move Room mic B').click();
    await field('Microphone').selectOption('ribbon');
    await field('Pattern').selectOption('eight');
    await knob('Room mic B blend').press('ArrowRight');
    await button('Move Room mic B').press('ArrowLeft');
    await button('Ⅱ Pause song').click();
    await button('▶ Play song').waitFor();
    console.log('Live room routing, source drag, single undo, redo, compensation, bypass and second microphone passed');
    await board.getByText('Room shape and surfaces',{exact:true}).click();
    await field('Floor').selectOption('carpet');
    await knob('Ceiling height').press('ArrowUp');
    assert.equal(await field('Environment').inputValue(),'custom');
    await board.getByText('Room shape and surfaces',{exact:true}).click();
    await board.getByText(/Background sound ·/).first().click();
    await field('Ambience').selectOption('rain');
    assert.equal(await knob('Ambience level').inputValue(),'0');
    await knob('Ambience level').press('ArrowUp');
    await pin.click();
    if(process.env.STAGE_IMAGE) await board.screenshot({path:process.env.STAGE_IMAGE});
    for(const width of [768,375,320]){
      await page.setViewportSize({width,height:820});
      const overflow=await board.locator('.board-scroll').evaluate(el=>el.scrollWidth-el.clientWidth);
      assert.ok(overflow<=1,'overflow at '+width+': '+overflow);
      assert.ok((await board.locator('.board-scroll').boundingBox()).height>100);
    }
    await page.setViewportSize({width:1366,height:935});
    await button('Close Soundboard').click();
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.space?.ambience?.level===1);
    const song=await saved();
    assert.equal(song.space.sources[p.tracks[0].id].x,+after);
    assert.equal(song.space.mic.kind,'ribbon');
    assert.equal(song.space.micBlend,1);
    assert.equal(song.space.floor,'carpet');
    assert.equal(song.tracks[0].notes[0].start,0);
    assert.equal(song.bars,p.bars);
    const menu=page.locator('details.export-menu:visible').first();
    await menu.locator('summary').click();
    await menu.getByLabel('Bake performance into MIDI').check();
    const download=page.waitForEvent('download');
    await menu.getByRole('button',{name:'MIDI',exact:true}).click();
    const data=require('node:fs').readFileSync(await (await download).path());
    const expected=await page.evaluate(async song=>{
      const {exportMidi}=await import('/src/export/midi.ts');
      return [...exportMidi(song,false,true)];
    },song);
    assert.deepEqual(data,Buffer.from(expected));
    assert.deepEqual(errors,[]);
    console.log('Surfaces, background, phone layout, autosave and performed MIDI download passed');
  } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
