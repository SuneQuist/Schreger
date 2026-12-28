// End-to-end browser probe. Prepare audio, start Vite, install Playwright Core
// and set CHROMIUM_PATH. Run node tests/physical-audio-browser.cjs [studio URL].
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    const result = await page.evaluate(async () => {
      const { AudioEngine } = await import('/src/audio/engine.ts');
      const { createProject, makeNote, parseProject, PPQ } = await import('/src/core/project.ts');
      const { DEFAULT_ARTICULATION, fallbackTechnique } = await import('/src/core/articulation.ts');
      const { eightStringBass } = await import('/src/core/physical.ts');
      const engine = await AudioEngine.create();
      const p = createProject(), t = p.tracks[0], physical = eightStringBass();
      p.bars = 1;
      p.bpm = 120;
      p.seed = 616;
      t.id = 'course-probe';
      t.instrument.program = 33;
      t.sound.reverb = 0;
      t.articulation = { ...DEFAULT_ARTICULATION, blend: 100, physical };
      // The unmarked first note tests automatic excitation. Then verify
      // connected actions and dead strikes on the two rendering paths.
      t.notes = [{...makeNote(45, 0, PPQ, 96),id:'unmarked'}];
      for (const [key, strike, mute = 'none', transition = 'normal'] of [
        [40,'slap'], [44,'finger','none','hammer'], [41,'finger','none','pull'],
        [45,'pick','none','slide'], [45,'pop','palm'], [45,'slap','dead'],
        [45,'tap','light'], [45,'pick','none','bend'], [45,'pop']
      ]) {
        const actions = { strike, mute, transition, bend:2 };
        t.notes.push({ ...makeNote(key, PPQ + (t.notes.length - 1) * PPQ / 3, PPQ / 3, 104),
          id:'action-' + t.notes.length, actions, articulation:fallbackTechnique(actions) });
      }
      const rms = buffer => Math.sqrt(buffer.reduce((n, v) => n + v*v, 0) / buffer.length);
      const delta = (a,b) => a.reduce((max,v,i) => Math.max(max,Math.abs(v-b[i])),0);
      async function run(method = 'renderWav') {
        const reopened = parseProject(JSON.stringify(p));
        const wave = await engine[method](reopened, new AbortController().signal, () => {});
        const bytes = await wave.arrayBuffer();
        const pcm = new Int16Array(bytes, 44);
        const rate = new DataView(bytes).getUint32(24, true);
        if (pcm.length !== 8 * rate) throw Error('Unexpected stereo WAV duration');
        const levels = t.notes.map(note => rms(pcm.subarray(Math.round(note.start * rate / PPQ),
          Math.round((note.start + note.duration) * rate / PPQ))));
        return { pcm, rate, levels };
      }
      function octaveAmplitude(a,b) {
        const frequency = 220 * 2 ** (3/1200);
        const start = Math.round(a.rate * .08), end = Math.round(a.rate * .43);
        let x=0, y=0;
        for (let frame=start; frame<end; frame++) {
          const phase = 2*Math.PI*frame*frequency/a.rate;
          const v = a.pcm[2*frame] - b.pcm[2*frame];
          x += v*Math.cos(phase);
          y += v*Math.sin(phase);
        }
        return 2*Math.hypot(x,y)/(end-start);
      }
      const ratios = (live,offline) => live.levels.map((v,i)=>v / offline.levels[i]);
      try {
        const pair = await run(), pairLive = await run('recordWav');
        const repeat = delta(pair.pcm, (await run()).pcm);
        physical.companion.enabled = false;
        const main = await run();
        physical.companion.enabled = true;
        t.articulation.blend = 55;
        const hybrid = await run(), hybridLive = await run('recordWav');
        t.articulation.blend = 0;
        const sample = await run();
        return {
          rate:pair.rate, repeat, pairLevels:pair.levels.map(Math.round), octave:octaveAmplitude(pair,main),
          livePair:ratios(pairLive,pair), liveHybrid:ratios(hybridLive,hybrid),
          sample:sample.levels[0], hybridFromSample:delta(hybrid.pcm,sample.pcm),
          hybridFromModel:delta(hybrid.pcm,pair.pcm)
        };
      } finally { engine.dispose(); }
    });
    console.log('Physical string WAV probes', result);
    assert.deepEqual(errors, []);
    assert.equal(result.repeat, 0);
    assert.ok(result.octave > 5);
    assert.ok(result.pairLevels.every(level => level > 10));
    assert.ok(result.sample > 20);
    assert.ok(result.hybridFromSample > 50 && result.hybridFromModel > 50);
    for (const ratios of [result.livePair,result.liveHybrid])
      assert.ok(ratios.every(ratio => ratio > .75 && ratio < 1.25));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
