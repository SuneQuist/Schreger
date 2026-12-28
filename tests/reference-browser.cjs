// Run node tests/reference-browser.cjs [Vite URL] with CHROMIUM_PATH set.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');

function signal(){
  // Stereo calibration tone only. No external files.
  const rate=44100,n=rate*2,b=Buffer.alloc(44+4*n);
  b.write('RIFF',0);b.writeUInt32LE(36+4*n,4);b.write('WAVEfmt ',8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(2,22);
  b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*4,28);b.writeUInt16LE(4,32);b.writeUInt16LE(16,34);
  b.write('data',36);b.writeUInt32LE(n*4,40);
  for(let i=0;i<n;i++) {
    const sample=Math.round(5000*Math.sin(Math.PI*2*220*i/rate));
    b.writeInt16LE(sample,44+4*i);
    b.writeInt16LE(sample,46+4*i);
  }
  return b;
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const desktop={width:1366,height:935};
    const page=await browser.newPage({viewport:desktop});
    page.setDefaultTimeout(30000);
    const errors=[];
    page.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
    await page.goto(process.argv[2]||'http://127.0.0.1:5173');
    const board=page.locator('dialog.soundboard');
    const control=(role,name)=>board.getByRole(role,{name,exact:true});
    const button=name=>control('button',name);
    const click=name=>button(name).click();
    const scope=board.locator('[aria-label="Reference comparison"]');
    const file=scope.locator('input[type=file]');
    const openReference=async()=>{
      await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
      await click('Advanced');
      await click('Reference');
    };
    const enterEditor=async()=>{
      await page.locator('[title="Ctrl+Right"]').waitFor();
      await page.keyboard.press('Control+ArrowRight');
    };
    await enterEditor();
    await openReference();
    assert.equal(await scope.locator('details[open]').count(),0);
    await click('Enable audio');
    await button('Audition note').waitFor();
    const recording={name:'tone.wav',mimeType:'audio/wav',buffer:signal()};
    await file.setInputFiles(recording);
    const start=control('spinbutton','Start · s');
    const length=control('spinbutton','Length · s');
    const selection=control('slider','Scroll reference selection');
    async function checkTrimStart(){
      assert.equal(await start.inputValue(),'0.42');
      assert.equal(await selection.inputValue(),'0.417');
    }
    await start.fill('0.417');
    await start.press('Tab');
    await checkTrimStart();
    await length.fill('1.25');
    await length.press('Tab');
    const overview=control('img','Reference overview');
    const waveform=()=>overview.locator('path').last().getAttribute('d');
    const originalWave=await waveform();
    assert.ok(originalWave);
    async function checkRecording(){
      assert.ok(await scope.getByText(recording.name).isVisible());
      assert.ok(await overview.isVisible());
      assert.ok(await waveform()===originalWave,'The reference waveform changed');
      await checkTrimStart();
      assert.equal(await length.inputValue(),'1.25');
      assert.ok(await button('Play A').isEnabled());
    }
    async function checkEmpty(){
      assert.ok(await button('Choose a WAV or MP3').isVisible());
      assert.equal(await overview.count(),0);
      assert.equal(await button('Play A').count(),0);
      assert.ok(await button('Compare audio').isDisabled());
    }
    await click('Compare audio');
    await button('Play B').waitFor({timeout:60000});
    await scope.getByText('Measurements · whole clip').click();
    assert.match(await scope.locator('table').innerText(),/220(\.\d+)? Hz/);
    await control('combobox','Spectrum window').selectOption({label:'Tail'});
    await control('slider','Inspect partial').press('ArrowRight');
    assert.equal(await control('spinbutton','Partial').inputValue(),'2');
    await click('Play A');
    await click('Play B');
    assert.equal(await button('Play B').getAttribute('aria-pressed'),'true');
    await click('Stop comparison');
    console.log('Recording trim, pitch, spectrum, harmonics and A/B playback passed');
    if(process.env.R26_PATH) await board.screenshot({path:process.env.R26_PATH});
    await scope.getByText('Try a change',{exact:false}).click();
    const tone=control('slider','Preview Tone');
    const initial=Number(await tone.inputValue());
    await tone.press('ArrowDown');
    await scope.getByPlaceholder('My colour').fill('Warm');
    await click('Save preset');
    await click('Reset preview');
    assert.equal(Number(await tone.inputValue()),initial);
    await click('Load Warm');
    assert.equal(Number(await tone.inputValue()),initial-1);
    await click('Render C');
    await button('Play C').waitFor({timeout:60000});
    await click('Play C');
    await click('Stop comparison');
    await click('Apply to instrument');
    await button('Undo').click();
    assert.equal(Number(await tone.inputValue()),initial);
    assert.equal(await button('Play C').count(),0);
    await control('combobox','Audition source').selectOption('model');
    await click('Compare audio');
    await button('Play B').waitFor({timeout:60000});
    await page.setViewportSize({width:320,height:680});
    await page.waitForTimeout(100);
    assert.ok(await scope.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await click('Velocity test');
    await scope.waitFor({state:'hidden'});
    await click('Reference');
    await checkRecording();
    await scope.getByText('Try a change',{exact:false}).click();
    await click('Load Warm');
    await click('Remove Warm');
    console.log('Preview C, preset recall, undo, isolated model and mobile layout passed');
    await page.setViewportSize(desktop);
    await click('Close Soundboard');
    await board.waitFor({state:'detached'});
    await openReference();
    await checkRecording();
    await click('Play A');
    await board.getByRole('button',{name:'Play A',exact:true,pressed:true}).waitFor();
    await click('Stop comparison');
    await click('Close Soundboard');
    await board.waitFor({state:'detached'});
    await page.getByRole('button',{name:'Add track',exact:true}).first().click();
    await openReference();
    await checkRecording();
    assert.equal(await button('Play B').count(),0);
    console.log('Reference waveform and trim survived panel, dialog and track changes, with playback after reopening');

    await page.reload();
    await enterEditor();
    await openReference();
    await checkEmpty();
    await file.setInputFiles(recording);
    await click('Clear recording');
    await checkEmpty();
    await click('Velocity test');
    await click('Reference');
    await checkEmpty();
    assert.deepEqual(errors,[]);
    console.log('Page reload and manual clear both removed the reference');
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
