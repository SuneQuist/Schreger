// Run against the dev server with Playwright Core and CHROMIUM_PATH.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e=>errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    const stats = await page.evaluate(async ()=>{
      const { AudioEngine } = await import('/src/audio/engine.ts');
      const { createProject, makeNote, parseProject, PPQ } = await import('/src/core/project.ts');
      const { DEFAULT_ARTICULATION } = await import('/src/core/articulation.ts');
      const { eightStringBass } = await import('/src/core/physical.ts');
      const engine = await AudioEngine.create();
      const p = createProject(), t = p.tracks[0], physical = eightStringBass(), c = physical.companion;
      p.bars = 1;
      p.bpm = 120;
      t.sound.reverb = 0;
      t.instrument.program = 33;
      t.notes = [{...makeNote(45,0,PPQ*2,100),articulation:'slap'}];
      t.articulation = { ...DEFAULT_ARTICULATION, blend:100, physical };
      const rms = samples=>Math.sqrt(samples.reduce((s,v)=>s+v*v,0)/samples.length);
      const diff = (a,b)=>rms(a.map((x,i)=>x-b[i]));
      async function render(method='renderWav') {
        const wav = await engine[method](parseProject(JSON.stringify(p)),new AbortController().signal,()=>{});
        return new Int16Array(await wav.arrayBuffer(),44);
      }
      try {
        c.enabled=false;
        const single = await render();
        c.enabled=true;
        const pair = await render();
        c.alternate={ name:'Organ', bankMSB:0, bankLSB:0,program:16 };
        const sampled = await render();
        const live = await render('recordWav');
        c.alternate.program=24;
        const other = await render();
        c.volume=0;
        const silent = await render();
        c.volume=35;
        t.notes[0].articulation='dead';
        const dead=await render();
        c.enabled=false;
        // The performance keyboard uses modelled courses until key-up.
        c.enabled=true;
        const held = await engine.openPerformance(t);
        const monitor = engine.openMasterMonitor();
        const signal = new Float32Array(monitor.analyser.fftSize);
        held.press(45,105);
        held.press(50,86);
        await new Promise(resolve=>setTimeout(resolve,240));
        monitor.analyser.getFloatTimeDomainData(signal);
        const heldRms = rms(signal);
        held.release(45);
        held.release(50);
        held.close();
        monitor.close();
        return { heldRms, sample:diff(sampled,single), patch:diff(sampled,other), pair:diff(sampled,pair),
          liveRatio:rms(live)/rms(sampled), muted:diff(silent,single), dead:diff(dead,await render()) };
      } finally { engine.dispose(); }
    });
    console.log('Optional SF companion, PCM deltas and live ratio',stats);
    for(const k of ['sample','patch','pair']) assert.ok(stats[k]>5,k);
    assert.ok(Math.abs(stats.liveRatio-1)<.12);
    assert.ok(stats.heldRms>.00001);
    assert.equal(stats.muted,0);
    assert.equal(stats.dead,0);
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
