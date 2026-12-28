// Optional Vite integration test. Install Playwright Core and set CHROMIUM_PATH.
// Use a sustained organ tone to keep detector and meter readings stable.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    const data = await page.evaluate(async () => {
      const { AudioEngine } = await import('/src/audio/engine.ts');
      const { createProject, makeNote, PPQ } = await import('/src/core/project.ts');
      const { defaultProcessing, slapCompressor } = await import('/src/core/processing.ts');
      const { cleanMix } = await import('/src/core/mix.ts');
      const p = createProject(), t = p.tracks[0];
      p.bars = 1;
      p.bpm = 120;
      p.masterVolume = 70;
      t.instrument.program = 16;
      t.sound.reverb = 0;
      t.notes = [makeNote(69, 0, PPQ * 3.9, 105)];
      const engine = await AudioEngine.create();
      const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      async function render(method = 'renderWav') {
        const blob = await engine[method](p, new AbortController().signal, () => {});
        const data = await blob.arrayBuffer();
        const pcm = new Int16Array(data, 44);
        const rate = new DataView(data).getUint32(24, true);
        let peak = 0, power = 0;
        for (const x of pcm) peak = Math.max(peak, Math.abs(x));
        for (const x of pcm.subarray(.8 * rate, 2.8 * rate)) power += x * x;
        return { peak: 20 * Math.log10(peak / 32768), rms: 10 * Math.log10(power / (2 * rate * 32768 ** 2)) };
      }
      try {
        const dry = await render();
        const track = defaultProcessing();
        track.eq.enabled = true;
        track.eq.bands[2] = { enabled: true, type: 'bell', frequency: 440, q: 1, gain: 10 };
        t.mixEffects = { ...cleanMix, processing: track };
        const boosted = await render();
        track.compressor = { ...slapCompressor(), threshold: -38, ratio: 6, attack: 3 };
        const compressed = await render();
        const master = defaultProcessing(true);
        master.limiter = { ...master.limiter, enabled: true, input: 18, threshold: -20, ceiling: -3, truePeak: true };
        p.mixEffects = { ...cleanMix, processing: master };
        const limited = await render();

        let status;
        const monitor = engine.openMonitor(t, s => { status = s; });
        try {
          for (let i = 0; i < 100 && status; i++) await sleep(50);
          if (status) throw Error(status);
          if (!await engine.play(p, () => {}, { loop: true, metronome: false })) throw Error('Playback failed');
          await sleep(950);
          const instrument = engine.meters(t.id), mix = engine.meters();
          engine.compare(t.id, true);
          await sleep(330);
          const compared = engine.meters(t.id);
          engine.compare(t.id, false);
          engine.compare(undefined, true);
          await sleep(275);
          const comparedMaster = engine.meters();
          engine.compare(undefined, false);
          engine.stop();
          monitor.close();
          const realtime = await render('recordWav');
          return { dry, boosted, compressed, limited, realtime, instrument, mix, compared, comparedMaster };
        } finally {
          monitor.close();
        }
      } finally {
        engine.dispose();
      }
    });
    console.log(data);
    assert.deepEqual(errors, []);
    const { dry, boosted, compressed, limited, realtime, instrument, mix, compared, comparedMaster } = data;
    assert.ok(boosted.rms > dry.rms + 2, 'The track EQ must boost the test tone');
    assert.ok(compressed.rms < boosted.rms - 3, 'The track compressor must lower sustained level');
    assert.ok(instrument.compressorReduction > 3 && mix.limiterReduction > 1);
    assert.ok(instrument.compressorInput > instrument.inputPeak + 2);
    assert.ok(instrument.compressorOutput < instrument.compressorInput - 3);
    assert.ok(mix.limiterInput < mix.outputPeak - 3);
    assert.ok(mix.integrated > -70 && mix.momentary > -70 && mix.peak > -20);
    assert.ok(Math.abs(compared.matchGain) > 1 && Math.abs(compared.rms - instrument.rms) < 3);
    for (const m of [mix, comparedMaster]) assert.ok(m.truePeak <= -2.95 && m.peak > -20 && !m.clipping);
    for (const m of [limited, realtime]) assert.ok(m.peak <= -2.95 && m.peak > -4);
    assert.ok(Math.abs(limited.rms - realtime.rms) < 1, 'Real-time and offline WAVs must have similar levels');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
