// End-to-end impacts via the shipped app graph. Prepare audio, start Vite,
// install Playwright Core and set CHROMIUM_PATH. Run with the studio URL.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    const data = await page.evaluate(async () => {
      const { AudioEngine } = await import('/src/audio/engine.ts');
      const { createProject, makeTrack, makeNote, parseProject, PPQ } = await import('/src/core/project.ts');
      const { defaultStruck, impactFor } = await import('/src/core/struck.ts');
      const engine = await AudioEngine.create();
      try {
        // Four consecutive half-second windows. Keep pitches, velocities, note IDs
        // and track IDs fixed when switching sample programs or instrument settings.
        const sources = [
          ['piano', 0, 60, 16], ['keys', 4, 60, 6],
          ['drums', 0, 36, 8], ['metal', 11, 72, 24]
        ];
        const patch = (family, program) => {
          const match = engine.presets.find(p => p.program === program && p.isDrum === (family === 'drums')
            && !p.bankLSB && !p.bankMSB);
          if (!match) throw Error('Missing test preset for ' + family + ' program ' + program);
          return match;
        };
        const p = { ...createProject(), bars:1, bpm:120, masterVolume:45, seed:37 };
        p.tracks = sources.map(([family, program, key], i) => {
          const t = makeTrack(patch(family,program));
          t.id = family;
          t.sound.reverb = t.sound.chorus = 0;
          const s = { ...defaultStruck(family), blend:100 };
          if (family === 'drums') s.overrides = { 38:{ ...impactFor(s,38),technique:'rim' } };
          t.modelling = { override:family, impacts:{ [family]:s } };
          t.notes = [{...makeNote(key, i*PPQ, .75*PPQ, 95),id:family+'1'}];
          if (family === 'drums')
            t.notes.push({...makeNote(38, i*PPQ + PPQ/2, PPQ/4, 95),id:family+'2'});
          return t;
        });

        const rms = pcm => Math.sqrt(pcm.reduce((sum,v)=>sum+v*v,0)/pcm.length);
        const delta = (a,b) => a.reduce((max,v,i)=>Math.max(max,Math.abs(v-b[i])),0);
        const ratio = (a,b) => a.levels.map((v,i)=>v / b.levels[i]);
        async function render(method='renderWav') {
          const project = parseProject(JSON.stringify(p));
          const blob = await engine[method](project,new AbortController().signal,()=>{});
          const bytes = await blob.arrayBuffer();
          const rate = new DataView(bytes).getUint32(24,true);
          const pcm = new Int16Array(bytes,44);
          if (pcm.length !== 8*rate) throw Error('Incorrect stereo WAV duration');
          const slices = sources.map((_,i)=>pcm.subarray(i*rate,(i+1)*rate));
          return { pcm, slices, levels:slices.map(rms) };
        }
        const controls = p.tracks.map(t=>t.modelling.impacts[t.id]);
        const model = await render(), live = await render('recordWav');
        const repeat = delta(model.pcm,(await render()).pcm);
        p.tracks.forEach((t,i)=>{ t.instrument=patch(t.id,sources[i][3]); });
        const programChange = delta(model.pcm,(await render()).pcm);
        p.tracks.forEach((t,i)=>{ t.instrument=patch(t.id,sources[i][1]); });
        controls[1].pickup='reed';
        const reed = await render();
        controls[1].pickup='tine';
        controls[2].overrides[38].technique='ghost';
        const altered = await render();
        const pickup = delta(model.slices[1], reed.slices[1]);
        const changes = model.slices.map((v,i)=>delta(v,altered.slices[i]));
        const kick = delta(model.slices[2].subarray(0,model.slices[2].length/2),
          altered.slices[2].subarray(0,altered.slices[2].length/2));
        controls[2].overrides[38].technique='rim';

        controls.forEach(s=>s.blend=55);
        const hybrid = await render(), hybridLive = await render('recordWav');
        controls.forEach(s=>s.blend=0);
        const original = await render();
        controls.forEach(s=>{ s.blend=100; s.enabled=false; });
        const disabled = await render();
        controls.forEach(s=>s.enabled=true);
        // Keep one active track to exercise silence inside the worklet. A
        // muted track should produce no signal even with the model at 100%.
        p.tracks.forEach((t,i)=>{ t.muted=i%2===0; if (!t.muted) t.sound.volume=0; });
        const silent = rms((await render()).pcm);

        return { levels:model.levels.map(Math.round), repeat, programChange, pickup, changes, kick, silent,
          live:ratio(live,model), hybridLive:ratio(hybridLive,hybrid), bypass:ratio(disabled,original),
          hybridFromOriginal:hybrid.slices.map((v,i)=>delta(v,original.slices[i])),
          hybridFromModel:hybrid.slices.map((v,i)=>delta(v,model.slices[i])) };
      } finally { engine.dispose(); }
    });
    console.log('Piano, electric piano, drum kit and metal WAV checks', data);
    assert.deepEqual(errors,[]);
    assert.ok(data.levels.every(v=>v>10));
    assert.equal(data.repeat,0);
    assert.equal(data.programChange,0);
    assert.equal(data.silent,0);
    assert.equal(data.changes[0],0);
    assert.equal(data.changes[1],0);
    assert.ok(data.pickup>20 && data.changes[2]>20);
    assert.equal(data.kick,0);
    assert.ok(data.hybridFromModel.every(v=>v>20) && data.hybridFromOriginal.every(v=>v>20));
    assert.ok(data.bypass.every(v=>Math.abs(v-1)<.01));
    assert.ok(data.live.every(v=>Math.abs(v-1)<.25));
    assert.ok(data.hybridLive.every(v=>Math.abs(v-1)<.25));
  } finally { await browser.close(); }
})().catch(err=>{ console.error(err); process.exitCode=1; });
