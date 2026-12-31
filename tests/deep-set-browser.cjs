// Run node tests/deep-set-browser.cjs [studio URL] with CHROMIUM_PATH set.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

// A short mono calibration signal lets us check the Match button with a small search.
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
    page.setDefaultTimeout(90000);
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

    const button=name=>board.getByRole('button',{name,exact:true});
    const select=name=>board.getByRole('combobox',{name,exact:true});
    const checkbox=name=>board.getByRole('checkbox',{name,exact:true});
    if (await button('Advanced').getAttribute('aria-expanded')==='false') await button('Advanced').click();
    await button('Reference').click();
    if (await button('Enable audio').isVisible()) await button('Enable audio').click();
    await button('Audition note').waitFor();
    const ref=board.locator('[aria-label="Reference comparison"]');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].notes.length===2);
    const original=await page.evaluate(()=>localStorage.getItem('music-studio-v1-project'));
    await ref.locator('input[aria-label="Reference recording"]').setInputFiles(tone());
    await button('Play A').waitFor();
    await select('Matching depth').selectOption('deep');
    await select('Apply changes to').selectOption('instrument');
    await checkbox('Use source ticks for variation').check();
    const options=ref.locator('details[data-match-options]');
    await options.locator('summary').click();
    await select('Matching strategy').selectOption('effects');
    await select('Matching strategy').selectOption('balanced');
    const event=checkbox('Separate the quiet lead-in from the strike · experimental');
    assert.equal(await event.isChecked(),false);
    await event.check();
    const refinement=select('Offline refinement');
    assert.equal(await refinement.inputValue(),'original');
    const budget=checkbox('Limit single-note searches to 300 trials');
    assert.equal(await budget.isChecked(),false);
    for(const mode of ['diverse','reserved','joint'])await refinement.selectOption(mode);
    const review=checkbox('Review protected finalists');
    assert.equal(await review.isChecked(),false);
    await review.check();
    await refinement.selectOption('original');
    assert.equal(await review.count(),0);
    await refinement.selectOption('joint');
    assert.equal(await review.isChecked(),true);
    await budget.check();
    assert.equal(await budget.isChecked(),true);
    await checkbox('Protect spectral balance').check();
    await checkbox('Focus on the instrument in a live recording').check();
    assert.ok(await refinement.isDisabled());
    const set=ref.locator('details[data-match-set]');
    await set.locator('summary').click();
    await select('Source note').selectOption({index:0});
    await set.locator('input[type=file]').setInputFiles(tone());
    await set.locator('.take').first().waitFor();
    await select('Source note').selectOption({index:1});
    await select('Role').selectOption('check');
    await set.locator('input[type=file]').setInputFiles(tone());
    await set.locator('.take').nth(1).waitFor();
    assert.match(await set.locator('summary').innerText(),/2 to fit · 1 to check/);
    const locks=ref.locator('[data-match-locks]');
    await locks.locator('summary').click();
    await button('Lock all knobs').click();
    await checkbox('Lock Shaping Ring air').uncheck();
    await locks.locator('summary').click();
    await button('Match reference').click();
    const report=ref.locator('[data-deep-report]');
    await report.waitFor({timeout:240000});
    const [download]=await Promise.all([page.waitForEvent('download'),button('Save report').click()]);
    const json=JSON.parse(await require('node:fs/promises').readFile(await download.path(),'utf8'));
    assert.equal(json.examples.length,3);
    assert.deepEqual(json.examples.map(e=>e.validation),[false,false,true]);
    assert.ok(json.live && json.guard && json.render.projectTiming);
    assert.equal(json.examples[0].before.weights.noise,17.5);
    assert.ok(json.examples.every(e=>e.phaseBefore && e.phaseAfter));
    assert.ok(Number.isInteger(json.coordinated));
    assert.ok(json.examples.every(e=>e.before.motion?.a.gates.length===3&&e.after.motion?.b.gates.length===3));
    assert.ok(!JSON.stringify(json.examples).includes('"left"'));
    const motion=report.locator('[data-motion]');
    await motion.locator(':scope > summary').click();
    assert.ok(json.examples[0].after.motion.onsets.every(x=>x.jitter.length===5));
    assert.ok(json.examples.every(e=>e.after.motion.sweep.length===7));
    const strike=motion.locator('[data-strike]');
    await strike.locator('summary').click();
    assert.equal(await strike.getByRole('table',{name:'Strike threshold sweep'}).locator('tbody tr').count(),7);
    await strike.locator('summary').click();
    const sensitivity=motion.locator('details').filter({hasText:'Sensitivity to a one or two sample shift'});
    await sensitivity.locator('summary').click();
    assert.equal(await sensitivity.locator('tbody tr').count(),3);
    await sensitivity.locator('summary').click();
    const ranges=motion.getByRole('table',{name:'Comparison frames'});
    assert.equal(await ranges.locator('tbody tr').count(),2);
    const span=json.examples[0].after.motion.windows.audible;
    assert.ok(span && span.count>0);
    assert.equal(await ranges.locator('tbody tr').last().locator('td').last().innerText(),
      span.bFrame+'–'+(span.bFrame+span.count-1));
    for(const n of [10,5,1]){
      const gate=motion.getByRole('button',{name:n+'% onset',exact:true});
      await gate.click();
      assert.equal(await gate.getAttribute('aria-pressed'),'true');
    }
    const phases=report.locator('[data-match-phases]');
    await phases.locator('summary').click();
    const measure=select('Measure');
    const heatmap=checkbox('Heatmap');
    assert.equal(await measure.inputValue(),'high');
    await measure.selectOption('level');
    await heatmap.check();
    assert.equal(await phases.locator('table').count(),2);
    const cell=phases.locator('table').first().locator('tbody tr').first().locator('td').nth(1);
    async function checkPhase(index,side){
      const label=side==='phaseBefore'?'B · Before':'C · After';
      await button(label).click();
      assert.equal(await button(label).getAttribute('aria-pressed'),'true');
      const value=json.examples[index][side].perWindow[0].rows[0].level.b;
      assert.ok(Math.abs(Number(await cell.innerText())-value)<.006);
      assert.equal(await measure.inputValue(),'level');
      assert.ok(await heatmap.isChecked());
    }
    await checkPhase(0,'phaseBefore');
    await checkPhase(0,'phaseAfter');
    await select('Comparison take').selectOption({index:2});
    await checkPhase(2,'phaseBefore');
    await checkPhase(2,'phaseAfter');
    await measure.selectOption('high');
    assert.ok(await phases.getByText('Early ringing',{exact:false}).first().isVisible());
    assert.ok(Math.abs(json.after+json.cost.total-json.error)<1e-10);
    await report.locator('summary').filter({hasText:'Score breakdown'}).click();
    await report.locator('summary').filter({hasText:'Spectral balance and decay'}).click();
    await page.setViewportSize({width:320,height:740});
    for(const area of [report,set,options,ref])
      assert.ok(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1),await area.evaluate(el=>el.outerHTML.slice(0,100)));
    await page.setViewportSize({width:1200,height:800});
    await ref.getByRole('button',{name:/Trace (B|C) through signal stages/}).click();
    await ref.getByText('Where the sound changes',{exact:true}).waitFor();
    await checkbox('Mono audition').check();
    assert.ok(await checkbox('Mono audition').isChecked());
    await checkbox('Loop comparison').check();
    await ref.getByRole('spinbutton',{name:'From · ms'}).fill('10');
    await button('Play A').click();
    await button('Play B').click();
    await button('Stop comparison').click();
    assert.equal(await page.evaluate(()=>localStorage.getItem('music-studio-v1-project')),original);
    assert.deepEqual(errors,[]);
    console.log('Refinement modes, protected finalist review, cap and live fallback, sustained strike, threshold sweep, additional training take, check-only take, source seed, live weights, locks, guard, JSON report, phase table and heatmap, A/B loop and 320px layout passed.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
