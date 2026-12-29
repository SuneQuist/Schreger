// Run node tests/note-colour-browser.cjs [Vite URL] with CHROMIUM_PATH set.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    const rows = await page.evaluate(async () => {
      const { AudioEngine } = await import('/src/audio/engine.ts');
      const { createProject, PPQ, gm, makeNote } = await import('/src/core/project.ts');
      const { DEFAULT_ARTICULATION } = await import('/src/core/articulation.ts');
      const { frettedPreset, withImpact } = await import('/src/core/modelling.ts');
      const { defaultStruck } = await import('/src/core/struck.ts');
      const { defaultSustained, withSustained } = await import('/src/core/sustained.ts');
      const { auditionProject, applyColour, colour } = await import('/src/audio/reference.ts');
      const engine = await AudioEngine.create(), signal = new AbortController().signal;
      try {
        const project = createProject(), piano = project.tracks[0];
        piano.id = 'keys';
        piano.notes = [{ ...makeNote(60, 0, PPQ), id: 'key' }];
        const bass = { ...piano, instrument: gm(36, 'Slap Bass 1'),
          articulation: { ...DEFAULT_ARTICULATION, blend: 100, physical: frettedPreset('bass') },
          notes: [{ id: 'pop', key: 43, velocity: 98, start: 0, duration: PPQ, articulation: 'pop' }] };
        const brass = withSustained({ ...piano, instrument: gm(56, 'Trumpet') }, defaultSustained('brass'));
        const hammer = withImpact(piano, defaultStruck('piano'));
        const seconds = .3;
        async function render(t, limit) {
          const session = auditionProject(project, t, { mode: 'notes', selection: [t.notes[0].id], seconds });
          const wav = await engine.renderWav(session, signal, () => {}, undefined, undefined, limit);
          return new Int16Array(await wav.arrayBuffer(), 44, 2 * Math.round(seconds * engine.voiceContext.sampleRate));
        }
        const delta = (a, b) => a.reduce((max, v, i) => Math.max(max, Math.abs(v - b[i])), 0);
        const results = [];
        for (const track of [piano, bass, hammer, brass]) {
          const { id, fields } = colour(track);
          const offsets = {}, values = {};
          for (const f of fields) {
            values[f.id] = f.value > 40 ? 5 : 95;
            offsets[f.id] = values[f.id] - f.value;
          }
          const baseline = await render(track);
          const adjusted = await render(applyColour(track, values));
          const note = { ...track.notes[0], noteColour: { profile: id, offsets } };
          const matched = await render({ ...track, notes: [note] }, seconds);
          results.push({ id, originalDelta: delta(baseline, matched), trackDelta: delta(adjusted, matched) });
        }
        return results;
      } finally { engine.dispose(); }
    });
    console.table(rows);
    for (const { id, originalDelta, trackDelta } of rows) {
      assert.ok(originalDelta > 4, id + ' note controls did not change the audio');
      assert.ok(trackDelta <= 1, id + ' note and instrument controls diverged');
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
