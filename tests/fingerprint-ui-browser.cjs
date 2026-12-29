// Run node tests/fingerprint-ui-browser.cjs [studio URL] with CHROMIUM_PATH set.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

// Short calibration signal with one ringing partial, generated entirely in memory.
function calibration(key) {
  const rate=48000, frames=24000, data=Buffer.alloc(44+2*frames);
  data.write('RIFF'); data.writeUInt32LE(data.length-8,4); data.write('WAVEfmt ',8);
  data.writeUInt32LE(16,16); data.writeUInt16LE(1,20); data.writeUInt16LE(1,22);
  data.writeUInt32LE(rate,24); data.writeUInt32LE(2*rate,28); data.writeUInt16LE(2,32);
  data.writeUInt16LE(16,34); data.write('data',36); data.writeUInt32LE(2*frames,40);
  for(let i=0;i<frames;i++) {
    const t=i/rate, phase=t*2*Math.PI*440*2**((key-69)/12);
    const signal=.21*Math.sin(phase)*Math.exp(-5*t)+.28*Math.sin(5*phase)*Math.exp(-9*t);
    data.writeInt16LE(Math.round(32767*signal),44+2*i);
  }
  return {name:'reference-'+key+'.wav',mimeType:'audio/wav',buffer:data};
}

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const desktop={width:1366,height:935};
    const page=await browser.newPage({viewport:desktop});
    const errors=[];
    page.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
    page.setDefaultTimeout(60000);
    const board=page.locator('dialog.soundboard');
    const reference=board.locator('[aria-label="Reference comparison"]');
    const panel=reference.locator('details[data-fingerprint]');
    const button=name=>board.getByRole('button',{name,exact:true});
    const click=name=>button(name).click();
    const gain=panel.getByRole('spinbutton',{name:'Gain · dB'});
    const blend=panel.getByRole('slider',{name:'Fingerprint blend'});
    const project=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('music-studio-v1-project')));
    const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('schreger.reference.fingerprints.1')));
    async function compare(key) {
      await reference.getByRole('combobox',{name:'Pitch',exact:true}).selectOption(String(key));
      await reference.locator('input[type=file]').setInputFiles(calibration(key));
      await reference.getByText('reference-'+key+'.wav',{exact:false}).waitFor();
      assert(await button('Capture fingerprint').isDisabled());
      await click('Compare audio');
      await button('Play B').waitFor();
      await page.waitForFunction(()=>!document.querySelector('[data-fingerprint] .capture')?.disabled);
    }

    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await page.keyboard.press('Control+ArrowRight');
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    await click('Advanced');
    await click('Reference');
    await click('Enable audio');
    await button('Audition note').waitFor();
    assert.equal(await panel.evaluate(el=>el.open),false);
    await panel.locator('summary').click();
    assert(await button('Capture fingerprint').isDisabled());
    await compare(60);
    await click('Capture fingerprint');
    await gain.waitFor();
    await gain.fill('-3.23788');
    await gain.press('Tab');
    assert.equal(await gain.inputValue(),'-3.24');
    await blend.press('ArrowLeft');
    const amount=await blend.inputValue();
    await click('Preview fingerprint');
    await page.waitForFunction(()=>!document.querySelector('[data-fingerprint] .capture')?.disabled);
    assert.ok(!(await project())?.tracks[0].fingerprint);
    await click('Velocity test');
    await click('Reference');
    if(!await panel.evaluate(el=>el.open))await panel.locator('summary').click();
    assert.equal(await gain.inputValue(),'-3.24');
    assert.equal(await blend.inputValue(),amount);
    await compare(72);
    await click('Add reference');
    await panel.getByText('2 references',{exact:false}).waitFor();
    await panel.getByPlaceholder('My fingerprint').fill('Two pitches');
    await click('Save fingerprint preset');
    const [preset]=await saved();
    assert.equal(preset.name,'Two pitches');
    assert.deepEqual(preset.fingerprint.keys,[60,72]);
    assert.deepEqual(Object.keys(preset.fingerprint).sort(),['blend','count','keys','modes']);
    assert.ok(!JSON.stringify(preset).includes('.wav'));
    await click('Reset edits');
    assert.equal(await gain.count(),0);
    await click('Load fingerprint');
    assert.equal(await blend.inputValue(),amount);
    await page.setViewportSize({width:320,height:680});
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.setViewportSize(desktop);
    await click('Apply fingerprint');
    await page.waitForFunction(()=>JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].fingerprint?.count===2);
    assert.deepEqual((await project()).tracks[0].fingerprint,preset.fingerprint);
    await compare(60);
    await click('Add reference');
    await panel.getByText('3 references',{exact:false}).waitFor();
    await click('Reset edits');
    await panel.getByText('2 references',{exact:false}).waitFor();
    await click('Remove fingerprint');
    await page.waitForFunction(()=>!JSON.parse(localStorage.getItem('music-studio-v1-project'))?.tracks[0].fingerprint);
    await click('Undo');
    await button('Remove fingerprint').waitFor();
    await panel.getByRole('combobox',{name:'Saved fingerprints'}).selectOption('Two pitches');
    await click('Delete preset');
    assert.deepEqual(await saved(),[]);
    assert.deepEqual(errors,[]);
    console.log('Fingerprint capture, baseline bypass, preview, merging, editing, local presets, mobile, apply, remove and undo passed');
  } finally { await browser.close(); }
})().catch(err=>{console.error(err);process.exitCode=1;});
