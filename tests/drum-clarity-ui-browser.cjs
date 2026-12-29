// CHROMIUM_PATH=/path/to/chromium node tests/drum-clarity-ui-browser.cjs [Vite URL]
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(30000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    const open=async()=>{
      await page.locator('[title="Ctrl+Right"]').waitFor();
      await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
      await board.waitFor();
    };
    const board=page.locator('dialog.soundboard');
    const slider=board.getByRole('slider',{name:'Drum clarity',exact:true});
    const mic=board.getByRole('combobox',{name:/Drum mic/});
    const search=board.getByRole('combobox',{name:'Search Soundboard settings'});
    const saved=v=>page.waitForFunction(value=>{
      const song=JSON.parse(localStorage.getItem('music-studio-v1-project'));
      return song?.name==='Clarity' && (song.tracks[0].drumClarity??null)===value;
    },v);
    await open();
    assert.equal(await slider.count(),0);
    assert.equal(await mic.count(),0);
    await page.keyboard.press('Escape');
    await board.waitFor({state:'hidden'});
    const song=await page.evaluate(async()=>{
      const {createProject,makeTrack,gm}=await import('/src/core/project.ts');
      const {spacePreset}=await import('/src/core/space.ts');
      return {...createProject(),name:'Clarity',space:spacePreset('field'),tracks:[makeTrack(gm(0,'Kit',true))]};
    });
    await page.locator('input[accept*=".schreger"]').setInputFiles({
      name:'clarity.music.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(song))
    });
    await saved(null);
    await open();
    assert.equal(await slider.inputValue(),'65');
    await board.getByRole('button',{name:'Shaping',exact:true}).click();
    await search.fill('Drum clarity');
    await search.press('Enter');
    await slider.waitFor();
    assert.equal(await slider.evaluate(el=>document.activeElement===el),true);
    await slider.press('Home');
    await saved(0);
    await slider.press('Control+z');
    await saved(null);
    assert.equal(await slider.inputValue(),'65');
    await slider.press('Control+y');
    await saved(0);
    await page.reload();
    await open();
    assert.equal(await slider.inputValue(),'0');
    await board.getByRole('button',{name:/Reset Drum clarity/}).dblclick();
    await saved(65);
    assert.equal(await slider.inputValue(),'65');
    const button=name=>board.getByRole('button',{name,exact:true});
    const stored=value=>page.waitForFunction(value=>{
      const score=JSON.parse(localStorage.getItem('music-studio-v1-project'));
      return !!score.tracks[0].drumInRoom===value && score.space?.preset==='field';
    },value);
    assert.equal(await mic.inputValue(),'direct');
    await mic.selectOption('room');
    await stored(true);
    await button('Recording Space').click();
    assert.equal(await mic.inputValue(),'room');
    await mic.selectOption('direct');
    await stored(false);
    await board.getByText('Direct kit · stage bypassed').waitFor();
    await button('Undo').click();
    await stored(true);
    assert.equal(await mic.inputValue(),'room');
    await button('Redo').click();
    await stored(false);
    await search.fill('Drum mic');
    await search.press('Enter');
    await slider.waitFor();
    assert.equal(await mic.evaluate(el=>document.activeElement===el),true);
    await mic.selectOption('room');
    await stored(true);
    await page.reload();
    await open();
    assert.equal(await mic.inputValue(),'room');
    await page.setViewportSize({width:320,height:740});
    await slider.scrollIntoViewIfNeeded();
    const box=await slider.boundingBox();
    assert.ok(box.width>=76 && box.x>=0 && box.x+box.width<=320);
    assert.ok(await board.locator('.drum-clarity').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    console.log('Drum-only visibility, search, zero, undo, redo, reload, mic routing in both panels, 320px layout and reset passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
