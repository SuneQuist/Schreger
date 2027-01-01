// Run node tests/reference-match-browser.cjs [studio URL] with CHROMIUM_PATH set.
// Uses the public project importer and WAV exporter on either Vite or a production build.
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright-core');

// Same pitch, gate and velocity on every attack. The target has a brighter first
// and darker second strike. Strike three is outside both selection and reference.
function fixture(target) {
  const name = target ? 'Reference target' : 'Reference source';
  const notes = [0, 960, 2880].map((start, i) => ({
    id: 'hit' + i, key: 43, start, duration: 430, velocity: 98, articulation: 'pop',
    actions: { strike: 'pop', mute: 'none', transition: 'normal', bend: 2 },
    fingering: { string: 0 },
    ...(target && i === 1 && { noteColour: { profile: 'bass:material', offsets: { harmonics: -64 } } })
  }));
  const physical = {
    enabled: true, quality: 'high',
    vibration: { enabled: true, coupling: 42, body: 45 },
    material: { preset: 'custom', stiffness: 83, density: 73, damping: 15, roughness: 64,
      hardness: 87, harmonics: target ? 72 : 40, decay: 6, inharmonicity: 58, resonance: 78 },
    strings: { gauge: 50, tension: 41, scale: 34.21, action: 90, sympathy: 30, pickup: 28, winding: 'round' },
    contact: { hardness: 85, duration: 33, displacement: 65, impact: 50, brightness: 50, tail: 50, releaseNoise: 15 },
    companion: { enabled: false, count: 1, material: 'steel', interval: 12, volume: 35, velocity: 50,
      offset: 2.5, detune: 3, duration: 90, damping: 42, attack: 23, release: 41, pan: 0, noise: 18, strike: 'shared' }
  };
  return {
    version: 2, name, bpm: 120, timeSignature: [4, 4], bars: 1, seed: 634, masterVolume: 65,
    tracks: [{
      id: 'bass', name: 'Slap Bass 1', muted: false, solo: false, notes, modelling: { override: 'bass' },
      instrument: { name: 'Slap Bass 1', program: 36, bankMSB: 0, bankLSB: 0, isDrum: false },
      sound: { volume: 80, pan: 0, reverb: 0, echo: 0, pitch: 0, tone: 50,
        repetition: { voices: 1, offsetMs: 0, random: false } },
      articulation: { enabled: true, blend: 100, strength: 55, stiffness: 33, damping: 14, buzz: 35,
        contact: 45, friction: 30, position: 64, legato: 80, variation: 0, physical }
    }]
  };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const desktop = { width: 1520, height: 935 };
  const page = await browser.newPage({ viewport: desktop, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  page.on('dialog', d => d.accept());
  page.setDefaultTimeout(20000);
  const board = page.locator('dialog.soundboard');
  const panel = board.locator('[aria-label="Reference comparison"]');
  const report = panel.locator('[aria-label="Reference match results"]');
  const button = name => board.getByRole('button', { name, exact: true });
  const click = name => button(name).click();
  const select = name => board.getByRole('combobox', { name, exact: true });
  const snapshot = () => page.evaluate(() => JSON.parse(localStorage.getItem('music-studio-v1-project')));
  async function load(project) {
    await page.locator('input[accept*=".schreger"]').setInputFiles({
      name: project.name + '.music.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project))
    });
    await page.waitForFunction(name => JSON.parse(localStorage.getItem('music-studio-v1-project'))?.name === name, project.name);
  }
  async function selectHits(count) {
    const plot = page.locator('.velocity-plot');
    await plot.waitFor();
    const positions = await plot.locator('path').evaluateAll(paths =>
      paths.filter((_, i) => i % 2 === 0)
        .flatMap(p => [...p.getAttribute('d').matchAll(/M([.\d]+) /g)].map(m => +m[1])).sort((a, b) => a - b));
    assert.equal(positions.length, 3);
    const { height } = await plot.boundingBox();
    for (let i = 0; i < count; i++) {
      await plot.click({ position: { x: positions[i], y: height / 2 }, modifiers: i ? ['Shift'] : [] });
    }
    await page.locator('.instrument-soundboard:visible, button:visible:text-is("Soundboard")').first().click();
    if (await button('Advanced').getAttribute('aria-expanded') === 'false') await click('Advanced');
    await click('Reference');
    assert.equal(await select('Compare with').inputValue(), 'notes');
    assert.equal(await select('Compare with').locator('option:checked').innerText(), 'Selected notes (' + count + ')');
  }

  try {
    await page.goto(process.argv[2] || 'http://127.0.0.1:5173');
    await page.locator('[title="Ctrl+Right"]').waitFor();
    await load(fixture(true));
    await page.getByRole('button', { name: 'Enable audio', exact: true }).click();
    const menu = page.locator('.export-menu:visible');
    await menu.locator('summary').click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60000 }),
      menu.getByRole('button', { name: 'WAV (offline)', exact: true }).click()
    ]);
    const recording = { name: 'hits.wav', mimeType: 'audio/wav', buffer: await readFile(await download.path()) };
    await menu.locator('summary').click();
    await load(fixture(false));
    await page.keyboard.press('Control+ArrowRight');
    await selectHits(2);
    const original = await snapshot();
    const hadUndo = await button('Undo').isEnabled();
    await panel.locator('input[type=file]').setInputFiles(recording);
    await button('Play A').waitFor();
    console.log('Read WAV exported by Schreger and selected the first two hits');
    const scope = select('Apply changes to');
    assert.equal(await scope.inputValue(), 'notes');
    await select('Audition source').selectOption('sample');
    assert.ok(await button('Match reference').isDisabled());
    await select('Audition source').selectOption('model');
    await click('Match reference');
    await click('Cancel');
    assert.ok(await button('Match reference').isEnabled());
    assert.equal(await report.count(), 0);
    assert.deepEqual(await snapshot(), original);

    // Check an instrument-wide preview and discard it before fitting notes.
    const length = panel.getByRole('spinbutton', { name: 'Length · s', exact: true });
    const setLength = async seconds => {
      await length.fill(String(seconds));
      await length.press('Tab');
      assert.equal(Number(await length.inputValue()), seconds);
    };
    const match = async () => {
      await click('Match reference');
      await report.waitFor({ timeout: 240000 });
      const result = await report.innerText();
      assert.match(result, /Measured difference from A fell by [\d.]+%/);
      assert.match(result, /Upper harmonics/);
      if(await scope.inputValue()==='notes')assert.ok(await button('Keep changes').isEnabled());
      else {
        assert.ok(await button('Keep changes').isDisabled());
        assert.ok(await button('Compare phrase').isEnabled());
      }
      assert.ok(await scope.isDisabled());
      assert.deepEqual(await snapshot(), original);
    };
    await setLength(.4);
    await scope.selectOption('instrument');
    await match();
    assert.match(await report.innerText(), /Whole instrument/);
    await click('Discard changes');
    assert.equal(await button('Play C').count(), 0);
    assert.equal(await report.count(), 0);
    assert.deepEqual(await snapshot(), original);
    assert.equal(await button('Undo').isEnabled(), hadUndo);
    console.log('Cancellation and discarding a shared adjustment left history and settings untouched');

    await setLength(1);
    await scope.selectOption('notes');
    await match();
    assert.match(await report.innerText(), /2 of 2 selected notes/);
    const changes = report.locator('.change');
    assert.equal(await changes.count(), 2);
    const settings = [];
    for (const [i, stamp] of ['G2 · 0 s', 'G2 · 0.5 s'].entries()) {
      const row = changes.nth(i);
      assert.equal(await row.locator('strong').innerText(), stamp);
      const reported = await row.locator('.value').filter({ hasText: 'Upper harmonics' }).innerText();
      const knob = reported.match(/40 → (\d+)/);
      assert.ok(knob, reported);
      settings.push(Number(knob[1]));
    }
    assert.ok(settings[0] > 40 && settings[1] < 40, 'Different strikes need opposite changes');
    await page.setViewportSize({ width: 320, height: 740 });
    for (const area of [report, panel, board.locator('.board-scroll')])
      assert.ok(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Horizontal overflow');
    for (const label of ['Play A', 'Play B', 'Play C']) {
      await button(label).tap();
      assert.equal(await button(label).getAttribute('aria-pressed'), 'true');
      assert.ok(await button('Audition note').isDisabled());
      await button('Stop comparison').press('Enter');
      await button('Stop comparison').waitFor({state:'hidden'});
    }
    await page.setViewportSize(desktop);
    assert.deepEqual(await snapshot(), original);
    console.log('Per-note report, A/B/C playback and 320 px layout passed', settings);

    await click('Keep changes');
    await button('Clear note adjustments').waitFor();
    assert.equal(await button('Play C').count(), 0);
    const saved = await snapshot();
    const [first, second] = saved.tracks[0].notes;
    for (const [i, note] of [first, second].entries()) {
      assert.equal(note.noteColour.profile, 'bass:material');
      assert.equal(note.noteColour.offsets.harmonics, settings[i] - 40);
    }
    const withoutEdits = structuredClone(saved);
    for (const note of withoutEdits.tracks[0].notes.slice(0, 2)) delete note.noteColour;
    assert.deepEqual(withoutEdits, original, 'Only the two selected attacks should change');
    await click('Clear note adjustments');
    assert.deepEqual(await snapshot(), original);
    await click('Undo');
    assert.deepEqual(await snapshot(), saved, 'Undo must restore the whole pair');
    await click('Undo');
    assert.deepEqual(await snapshot(), original, 'A single undo must revert the entire match');
    await click('Redo');
    assert.deepEqual(await snapshot(), saved);
    assert.deepEqual(errors, []);
    console.log('Keep, clear, undo and redo preserved the unselected attack and shared controls');
    await click('Undo');
    // Undo clears piano-roll selection. Restore the two source attacks for the next search.
    await click('Close Soundboard');
    await board.waitFor({state:'detached'});
    await selectHits(2);
    await setLength(1);
    const depth=select('Matching depth');
    assert.equal(await depth.inputValue(),'quick');
    const locks=panel.locator('[data-match-locks]');
    const lock=name=>locks.getByRole('checkbox',{name:'Lock '+name,exact:true});
    await locks.locator('summary').click();
    await lock('Material Harmonic decay').check();
    await lock('Material panel').check();
    assert.ok(await lock('Material Upper harmonics').isDisabled());
    await depth.selectOption('detailed');
    assert.ok(await lock('Material Stiffness').isDisabled());
    await lock('Material panel').uncheck();
    assert.ok(await lock('Material Harmonic decay').isChecked());
    await depth.selectOption('deep');
    await select('Audition source').selectOption('current');
    await scope.selectOption('combined');
    await lock('Effects panel').check();
    assert.ok(await lock('Effects Cabinet').isDisabled());
    await lock('Strings panel').check();
    assert.ok(await lock('Articulation Fret buzz').isDisabled());
    await page.setViewportSize({width:320,height:740});
    for(const area of [locks,panel,board.locator('.board-scroll')])
      assert.ok(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Deep matching overflow');
    await page.setViewportSize(desktop);
    await click('Clear all locks');
    await scope.selectOption('notes');
    await select('Audition source').selectOption('model');
    await click('Lock all knobs');
    assert.ok(await button('Match reference').isDisabled());
    await lock('Material Upper harmonics').uncheck();
    await locks.locator('summary').click();
    await match();
    assert.ok(await depth.isDisabled());
    assert.match(await report.innerText(),/Waveform correlation/);
    assert.equal(await report.locator('.value').count(),2);
    assert.equal(await page.locator('iframe[data-match-trial]').count(),0);
    await click('Keep changes');
    await button('Clear note adjustments').waitFor();
    const deep=await snapshot();
    const hits=deep.tracks[0].notes;
    assert.ok(hits[0].noteColour.offsets.harmonics>0 && hits[1].noteColour.offsets.harmonics<0);
    for(const n of hits.slice(0,2)){
      assert.deepEqual(Object.keys(n.noteColour.offsets),['harmonics']);
      delete n.noteColour;
    }
    assert.deepEqual(deep,original);
    await click('Undo');
    assert.deepEqual(await snapshot(),original);
    assert.deepEqual(errors,[]);
    console.log('Depth, panel/knob locks, 320px layout, Deep audio trials, report, keep and undo passed');
  } catch (e) {
    console.error(await panel.locator('[role=status]').allInnerTexts().catch(() => []));
    throw e;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
