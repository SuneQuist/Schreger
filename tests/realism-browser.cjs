// Optional integration test against the Vite dev server with GeneralUser installed.
// Run with Playwright Core and CHROMIUM_PATH set to the browser executable.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 935 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    const board = page.locator('dialog.soundboard');
    const button = name => board.getByRole('button', { name, exact: true });
    const slider = name => board.getByRole('slider', { name, exact: true });
    await button('Effects').click();
    await button('Natural').click();
    assert.equal(await slider('Timing').count(),0);
    await board.getByText('Advanced variation ranges',{exact:true}).click();
    for (const [label, expected] of [['Timing',5],['Detune',3],['Velocity spread',5],['Attack spread',5],['Decay spread',8],['Release spread',8],['Tone spread',5]]) {
      assert.equal(await slider(label).inputValue(), String(expected));
    }
    await button('Undo').click();
    assert.equal(await slider('Timing').inputValue(), '0');
    await button('Redo').click();
    await board.getByText('Mechanical noise',{exact:true}).click();
    await board.getByLabel('Noise source').selectOption('bow');
    await slider('Noise level').press('PageUp');
    await board.getByText('Harmonics, cabinet and room',{exact:true}).click();
    await slider('Cabinet').press('PageUp');
    await button('Advanced').click();
    await button('Master').click();
    await board.getByText('Recording texture',{exact:true}).click();
    await slider('Wow').press('PageUp');
    await slider('Tape hiss').press('PageUp');
    await button('Effects').click();
    await board.getByText('Mechanical noise',{exact:true}).click();
    assert.equal(await slider('Noise level').inputValue(), '10');
    assert.equal(await board.getByLabel('Noise source').inputValue(), 'bow');
    await page.setViewportSize({width:375,height:812});
    for (const name of ['Effects','Master']) {
      if (name === 'Master') await button('Advanced').click();
      await button(name).click();
      assert.ok(await board.locator('.board-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1), name);
    }
    console.log('Instrument and recording controls, Natural ranges, history and mobile width passed');
    const sf3 = process.env.SCHREGER_TEST_SF3;
    if (sf3) await page.route('**/fixture.sf3', route => route.fulfill({ path: sf3 }));
    const result = await page.evaluate(async testSF3 => {
      const { AudioEngine } = await import('/src/audio/engine.ts');
      const { createProject, makeNote, PPQ } = await import('/src/core/project.ts');
      const { straight, cleanMix, natural } = await import('/src/core/mix.ts');
      const { performanceFor } = await import('/src/audio/feel.ts');
      const project = createProject();
      project.bars = 1;
      project.bpm = 240;
      project.seed = 81;
      const t = project.tracks[0];
      t.id = 'organ';
      t.instrument.program = 16;
      t.sound.reverb = 0;
      t.notes = [makeNote(69, 0, PPQ * 3.8, 92)];
      const engine = await AudioEngine.create();
      const detune = { ...straight, pitch: 12 };
      let cents = 0;
      for (let n = 0; n < 1000 && cents < 10; n++) {
        t.notes[0].id = String(n);
        cents = Math.round(performanceFor(detune, project.seed, t.id + '/' + n + '/0', 0).pitch);
      }
      async function render() {
        const blob = await engine.recordWav(project, new AbortController().signal, () => {});
        const bytes = await blob.arrayBuffer();
        const samples = new Int16Array(bytes, 44);
        const rate = new DataView(bytes).getUint32(24, true);
        let power = 0, peak = 0, freq = 0;
        const lo = Math.round(rate * .16), hi = Math.round(rate * .86);
        for (let i = lo; i < hi; i++) power += samples[2*i] ** 2;
        for (let f = 435; f < 448; f += .1) {
          let c = 0, s = 0;
          for (let i = lo; i < hi; i += 4) {
            const angle = 2 * Math.PI * i * f / rate;
            c += samples[2*i] * Math.cos(angle);
            s += samples[2*i] * Math.sin(angle);
          }
          if (c*c+s*s > peak) { peak = c*c+s*s; freq = f; }
        }
        return { freq, rms: Math.sqrt(power / (hi - lo)) };
      }
      try {
        const dry = await render();
        t.feel = detune;
        const varied = await render();
        const repeat = await render();
        t.feel = natural;
        t.variation = { mode: 'velocity', threshold: 92, fade: 12,
          alternate: { name: 'Organ', bankMSB: 0, bankLSB: 0, program: 17 } };
        t.mixEffects = { ...cleanMix, model:'amp', noise:75, profile:'bow', room:35, cabinet:40, harmonics:30 };
        project.mixEffects = { ...cleanMix, model:'tape', hiss:15, wow:23, flutter:8, mic:21, room:10, crosstalk:25 };
        const studio = await render();
        let secondBank;
        if (testSF3) {
          const { soundFontId } = await import('/src/core/soundfont.ts');
          const data = await (await fetch('/fixture.sf3')).blob();
          const id = await soundFontId(await data.arrayBuffer());
          await engine.importSoundFont({ id, name:'Test SF3', data });
          t.instrument = engine.presets.find(p => p.bankId === id && !p.isDrum && p.program === 0 && !p.bankMSB && !p.bankLSB);
          if (!t.instrument) throw Error('SF3 piano preset not available');
          t.variation = undefined;
          t.mixEffects.profile = 'hammer';
          project.mixEffects.hiss = 0;
          secondBank = await render();
        }
        return { dry, varied, repeat, cents, studio, secondBank, measured: 1200 * Math.log2(varied.freq/dry.freq) };
      } finally { engine.dispose(); }
    }, Boolean(sf3));
    console.log('WAV probe', result);
    if (sf3) assert.ok(result.secondBank.rms > 20);
    assert.ok(result.dry.rms > 20 && result.studio.rms > 20);
    assert.ok(Math.abs(result.measured - result.cents) < 1.5);
    assert.ok(Math.abs(result.varied.freq - result.repeat.freq) < .25);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
