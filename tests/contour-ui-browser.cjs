// Run node tests/contour-ui-browser.cjs [studio URL] with CHROMIUM_PATH set.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

// A short mono calibration signal lets us check the Match button without a search.
function tone() {
  const b = Buffer.alloc(44 + 1600);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(16000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(1600, 40);
  for (let i=0; i<800; i++) b.writeInt16LE(Math.round(4000 * Math.sin(i * Math.PI * 220 / 4000)), 44 + i*2);
  return { name:'tone.wav', mimeType:'audio/wav', buffer:b };
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage({viewport:{width:1366,height:935}});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(20000);
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    const grid = page.locator('.grid-notes');
    await grid.waitFor();
    for (const [pitch, x] of [['C4',3], ['E4',123]]) {
      const row = await page.locator('.grid-label-row[title="'+pitch+'"]').boundingBox();
      await page.mouse.click((await grid.boundingBox()).x + x, row.y + row.height/2);
    }
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const board = page.locator('dialog.soundboard');
    const shaping = board.locator('details.contours');
    const button = (name, root=board) => root.getByRole('button',{name,exact:true});
    const air = shaping.getByRole('slider',{name:'Ring air',exact:true});
    const check = (shared, note) => page.waitForFunction(([s,n]) => {
      const t = JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0];
      return t?.notes.length===2 && (t.contour?.air ?? null)===s &&
        !t.notes[0].contour && (t.notes[1].contour?.air ?? null)===n;
    }, [shared,note]);

    await button('Shaping').click();
    if (!await shaping.evaluate(el=>el.open)) await shaping.locator(':scope > summary').click();
    await button('Whole instrument',shaping).click();
    assert.equal(await air.inputValue(),'0');
    await air.press('ArrowUp');
    await check(1,null);
    await button('Selected notes',shaping).click();
    assert.equal(await air.inputValue(),'1');
    await air.press('ArrowDown');
    await check(1,-1);
    const pulse=band=>[
      ...['onset','rise','hold','fall'].map(name=>[band+' '+name,.05]),
      [band+' compensation',1],[band+' transient phase',1]
    ];
    const evolution=[4,6.3,8,12.5].flatMap(hz=>
      ['early','body','late'].map(stage=>[hz+' kHz '+stage,.1]));
    for(const [section,...controls] of [
      ['Second harmonic',['H2 late',.1]],['First contact',['Attack presence',.1]],
      ['Sustained peaks',['Peak A ratio',.01]],
      ['Attack development',['Mid timing',.1],['Contact blend',1],['Early mids',.1]],
      ['Attack recovery',['Second accent',.1],['Recovery start',.1],['Treble return',.1]],
      ['Contact edge',['Pick rotation',1]],
      ['Contact reflections',['Contact 1/8 cycle trim',1]],
      ['Release reflections',['Release direct trim',1]],
      ['Bridge and valleys',['Coupled motion',1],['Valley width',.01]],
      ['H5 evolution',['H5 body angle',1]],
      ['Mid pulse',...pulse('Mid')],['Treble pulse',...pulse('Treble')],
      ['Treble evolution',...evolution],
      ['Low-frequency phase',['Low attack lead',.01],['Low punch',.1],['Low transient phase',1]],
      ['Metallic ring',['Ring spread',1]],['String modes',['Main tuning',1]],['Late resonance',['Late main level',.1]]]){
      const summary=shaping.locator('summary').filter({hasText:section});
      await summary.click();
      for(const [label,increment] of controls) {
        const knob=shaping.getByRole('slider',{name:label,exact:true});
        const before=Number(await knob.inputValue());
        await knob.press('ArrowUp');
        assert.ok(Math.abs(Number(await knob.inputValue())-before-increment)<1e-5,label);
        await button('Undo').click();
        assert.equal(Number(await knob.inputValue()),before,label);
      }
      await summary.click();
    }
    await shaping.locator('summary').filter({hasText:'Harmonic motion'}).click();
    const phase=shaping.getByRole('slider',{name:'H1 phase',exact:true});
    await phase.press('ArrowUp');
    await page.waitForFunction(()=>{
      const track=JSON.parse(localStorage.getItem('music-studio-v1-project')).tracks[0];
      return !track.contour.phase1 && !track.notes[0].contour && track.notes[1].contour?.phase1===1;
    });
    await button('Undo').click();
    assert.equal(await phase.inputValue(),'0');
    await button('Redo').click();
    assert.equal(await phase.inputValue(),'1');
    await button('Reset shaping',shaping).click();
    await check(1,null);
    await button('Undo').click();
    await check(1,-1);
    await button('Redo').click();
    await check(1,null);
    await button('Whole instrument',shaping).click();
    await shaping.getByText('Reuse tone',{exact:true}).click();
    await button('Save tone',shaping).click();
    await button('Reset shaping',shaping).click();
    await check(null,null);
    await button('Use saved tone',shaping).click();
    await check(1,null);
    await button('Undo').click();
    await check(null,null);

    if (await button('Advanced').getAttribute('aria-expanded')==='false') await button('Advanced').click();
    await button('Reference').click();
    if (await button('Enable audio').isVisible()) await button('Enable audio').click();
    // Decoding the complete local bank can outlast the normal UI timeout.
    await button('Audition note').waitFor({timeout:90000});
    const ref = board.locator('[aria-label="Reference comparison"]');
    await ref.locator('input[type=file]').setInputFiles(tone());
    await button('Play A').waitFor();
    const depth = ref.getByRole('combobox',{name:'Matching depth'});
    const controls = ref.locator('details[data-match-priorities]');
    await depth.selectOption('deep');
    assert.equal(await controls.evaluate(el=>el.open),false);
    await controls.locator('summary').click();
    const sliders = controls.getByRole('slider');
    assert.equal(await sliders.count(),20);
    for(const name of ['Ring texture priority','Energy timing priority','Low-frequency phase priority','Contact waveform priority','Phase evolution priority','H2 evolution priority','Upper peaks priority','First contact priority','Early ringing priority','Onset timing priority'])
      assert.ok(await controls.getByRole('slider',{name,exact:true}).isVisible());
    const match = button('Match reference');
    assert.ok(await match.isEnabled());
    for (const slider of await sliders.all()) await slider.press('Home');
    assert.ok(await match.isDisabled());
    await controls.getByRole('slider',{name:'Sustained brightness priority'}).press('End');
    assert.ok(await match.isEnabled());
    await button('Reset priorities').click();
    assert.deepEqual(await sliders.evaluateAll(nodes=>nodes.map(el=>el.valueAsNumber)),Array(20).fill(50));
    await depth.selectOption('detailed');
    assert.equal(await controls.count(),0);
    await check(null,null);
    assert.deepEqual(errors,[]);
    console.log('Shared shaping, pulse, recovery, reflection, bridge, harmonic and treble controls, selected offsets, reset, undo, redo and Deep matching priorities passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
