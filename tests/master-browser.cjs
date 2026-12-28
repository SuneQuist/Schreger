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
    const master = page.getByRole('slider', { name: 'Master volume', exact: true });
    await master.press('End');
    assert.equal(await master.getAttribute('aria-valuetext'), '200%, +6.02 dB');
    await page.locator('.instrument-soundboard:visible, .transport button:visible:text-is("Soundboard"), button:visible:text-is("Soundboard")').first().click();
    const board = page.locator('dialog.soundboard');
    const button = name => board.getByRole('button', { name, exact: true });
    const slider = name => board.getByRole('slider', { name, exact: true });
    await slider('Volume').press('End');
    assert.equal(await slider('Volume').getAttribute('aria-valuetext'), '200%, +6.02 dB');
    await button('Undo').click();
    assert.equal(await slider('Volume').inputValue(), '80');
    await button('Redo').click();
    assert.equal(await slider('Volume').inputValue(), '200');
    await button('Effects').click();
    await button('Tape').click();
    await slider('Body').press('End');
    await button('Undo').click();
    assert.equal(await slider('Body').inputValue(), '0');
    await button('Redo').click();
    assert.equal(await slider('Body').inputValue(), '100');
    await button('Advanced').click();
    await button('Master').click();
    assert.equal(await button('Clean').getAttribute('aria-pressed'), 'true');
    assert.equal(await slider('Body').inputValue(), '0');
    await button('Effects').click();
    assert.equal(await button('Tape').getAttribute('aria-pressed'), 'true');
    await button('Shaping').click();
    const alternate = board.getByRole('combobox', { name: 'Alternate preset', exact: true });
    await alternate.locator('option').nth(1).waitFor({ state: 'attached' });
    await board.getByRole('slider', { name: /Audition velocity/ }).press('PageDown');
    await alternate.selectOption({ index: 1 });
    await board.getByRole('combobox', { name: 'Switching', exact: true }).selectOption('velocity');
    await board.getByRole('slider', { name: /Alternate from velocity/ }).press('End');
    await button('Advanced').click();
    await button('Master').click();
    assert.equal(await slider('Master').inputValue(), '200');
    await button('Tape').click();
    await slider('Drive').press('PageUp');
    await slider('Body').press('PageUp');
    await button('Amp').click();
    await button('Undo').click();
    assert.equal(await button('Tape').getAttribute('aria-pressed'), 'true');
    await slider('Master').press('Home');
    assert.equal(await slider('Master').getAttribute('aria-valuetext'), '0%, −∞ dB');
    await slider('Master').press('End');
    await button('Enable audio').click();
    await button('Audition note').click();
    await board.locator('.analyzer-readouts').getByText(/dBFS/).first().waitFor();
    console.log('Live output', await board.locator('.analyzer-readouts').innerText());
    await page.setViewportSize({ width: 375, height: 812 });
    for (const name of ['Effects', 'Master', 'Shaping', 'Sound', 'Automation']) {
      if (name === 'Master') await button('Advanced').click();
      await button(name).click();
      assert.equal(await board.locator('.board-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, name);
    }
    await button('Advanced').click();
    await button('Master').click();
    await button('Reset effects').click();
    assert.equal(await button('Clean').getAttribute('aria-pressed'), 'true');
    assert.equal(await slider('Body').inputValue(), '0');
    await page.setViewportSize({ width: 1366, height: 935 });
    await board.getByRole('button', { name: 'Close Soundboard' }).click();
    await page.reload();
    await master.waitFor();
    assert.equal(await master.inputValue(), '200');

    // Render synthetic impulses and a held tone through the production bus.
    const probes = await page.evaluate(async () => {
      const { MasterEffects } = await import('/src/audio/master-effects.ts');
      async function render(model, body = 0, blend = 100) {
        const context = new OfflineAudioContext(2, 24000, 48000);
        const bus = new MasterEffects(context, context.destination);
        bus.set({ model, drive: 65, blend, body });
        const source = context.createBufferSource();
        const signal = context.createBuffer(2, 24000, 48000);
        const x = signal.getChannelData(0);
        x[5800] = .5;
        for (let i = 12000; i < x.length; i++) x[i] = Math.sin(i * 2 * Math.PI * 200 / 48000) * .5;
        source.buffer = signal;
        source.connect(bus.input);
        source.start();
        const rendered = await context.startRendering();
        const y = rendered.getChannelData(0);
        return {
          error: Math.max(...y.map((v, i) => Math.abs(v - x[i]))),
          tail: Math.max(...y.slice(5900, 6050).map(Math.abs)),
          silentRight: rendered.getChannelData(1).every(v => v === 0),
          finite: y.every(Number.isFinite)
        };
      }
      return Promise.all([render('clean'), render('tape'), render('amp'), render('clean', 70), render('amp', 0, 0)]);
    });
    assert.ok(probes.every(test => test.silentRight && test.finite));
    assert.equal(probes[0].error, 0);
    assert.equal(probes[4].error, 0);
    assert.ok(probes[1].error > .01 && probes[2].error > .01);
    assert.ok(probes[3].tail > .00001);
    console.log('Offline stereo bypass, saturation, resonance and silence passed');

    const capture = await page.evaluate(async () => {
      const { AudioEngine } = await import('/src/audio/engine.ts');
      const { createProject, makeNote, makeTrack, PPQ } = await import('/src/core/project.ts');
      const engine = await AudioEngine.create();
      try {
        const project = createProject();
        project.bars = 1;
        project.bpm = 240;
        project.mixEffects = { model: 'amp', blend: 50, drive: 35, body: 10 };
        const track = project.tracks[0];
        track.mixEffects = { model: 'tape', blend: 60, drive: 30, body: 15 };
        // Exercise two stems 16 channels apart, which would collide on
        // the stock visualization outputs. Only the last track is audible.
        const group = Array.from({ length: 17 }, (_, i) => {
          const t = makeTrack(track.instrument);
          t.sound.volume = i === 16 ? 90 : 0;
          t.notes = [makeNote(60, 0, PPQ * 3, 110)];
          return t;
        });
        group[0].mixEffects = track.mixEffects;
        if (!await engine.play({ ...project, tracks: group }, () => {}, {
          loop: true, metronome: false, editVelocities: true
        })) throw Error('Playback failed');
        engine.setInstrumentEffects(group[16].id, project.mixEffects);
        const routes = engine.banks.get('generaluser').routes;
        const meters = [0, 16].map(i => {
          const meter = engine.context.createAnalyser();
          routes.node.connect(meter, routes.inserts.get(group[i].id).slot);
          return meter;
        });
        const levels = [0, 0];
        for (let k = 0; k < 12; k++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          meters.forEach((meter, i) => {
            const data = new Float32Array(meter.fftSize);
            meter.getFloatTimeDomainData(data);
            levels[i] = Math.max(levels[i], ...data.map(Math.abs));
          });
        }
        meters.forEach(meter => routes.node.disconnect(meter));
        // Verify that the running transport receives the edit.
        engine.setVelocities(group[16].id, new Map([[group[16].notes[0].id, 0]]));
        const cell = engine.session.plan.attacks.get(group[16].id).get(group[16].notes[0].id);
        if (cell.value !== 0) throw Error('Live velocity update was lost');
        engine.stop();
        if (levels[0] > .000001 || !(levels[1] > .001)) throw Error('Stem isolation ' + levels);

        track.sound.volume = 130;
        track.variation = { mode: 'roundRobin', threshold: 96, alternate: {
          name: 'Bright Grand Piano', program: 1, bankMSB: 0, bankLSB: 0
        } };
        track.notes = [0, 1].map(i => makeNote(60, PPQ * i, PPQ / 2, 75));
        const voice = await engine.openPerformance(track);
        voice.press(60, 75);
        voice.release(60);
        voice.press(60, 75);
        voice.release(60);
        voice.close();
        const blob = await engine.recordWav(project, new AbortController().signal, () => {});
        const bytes = await blob.arrayBuffer();
        const samples = new Int16Array(bytes, 44);
        const rate = new DataView(bytes).getUint32(24, true);
        return { levels, frames: samples.length / 2, rate, audible: samples.some(v => Math.abs(v) > 10) };
      } finally {
        engine.dispose();
      }
    });
    assert.equal(capture.frames, capture.rate * 3);
    assert.ok(capture.audible);
    console.log('Real-time WAV capture passed', capture);
    assert.deepEqual(errors, []);
    console.log('Controls, gain, history, audition, analyzer and mobile layout passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
