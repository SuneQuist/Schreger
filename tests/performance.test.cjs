const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const root = path.resolve(__dirname, '..');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { gm, createProject, makeTrack, makeNote, PPQ, barTicks, MAX_PROJECT_BARS, parseProject } = require(path.join(build, 'core/project.js'));
const { layoutFor, instrumentFamily, rowsFor, tuning } = require(path.join(build, 'core/instruments.js'));
const { PerformanceCapture, playingKeys, drumPads, quantizeTake, reviewProject, performanceKind } = require(path.join(build, 'core/performance.js'));
const { heldVoice } = require(path.join(build, 'audio/performance.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { placeCopies, capturePattern, insertPattern } = require(path.join(build, 'core/composition.js'));
const { fitArrangement } = require(path.join(build, 'core/duration.js'));
const { generateHarmony, harmonyStyles } = require(path.join(build, 'core/harmony.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));
const read = file => readFileSync(path.join(root, file), 'utf8');

test('all pitched presets default to piano roll while explicit editor layouts and drums remain available', () => {
  for (let program = 0; program < 128; program++)
    assert.equal(layoutFor(gm(program, 'Instrument')), 'keyboard');

  const guitar = gm(24, 'Guitar');
  assert.equal(layoutFor({ ...guitar, layout: 'tablature' }), 'tablature');
  assert.equal(layoutFor({ ...gm(40, 'Violin'), layout: 'strings' }), 'strings');
  assert.equal(layoutFor({ ...gm(0, 'Drums', true), layout: 'keyboard' }), 'percussion');
  assert.equal(rowsFor(guitar, []).length, 128);
});

test('instrument identity and harmony stay independent of the selected editing layout', () => {
  const guitar = { ...gm(24, 'Guitar'), layout: 'keyboard' };
  const violin = { ...gm(40, 'Violin'), layout: 'keyboard' };
  assert.equal(instrumentFamily(guitar), 'tablature');
  assert.equal(performanceKind(makeTrack(violin)), 'strings');
  assert.equal(performanceKind(makeTrack(gm(33, 'Bass'))), 'tablature');
  assert.equal(performanceKind(makeTrack(gm(11, 'Vibraphone'))), 'mallet');
  assert.equal(performanceKind(makeTrack(gm(73, 'Flute'))), 'melodic');
  assert.equal(performanceKind(makeTrack(gm(0, 'Kit', true))), 'percussion');
  assert.equal(instrumentFamily({ ...guitar, bankId: 'custom', layout: undefined }), 'melodic');
  assert.equal(instrumentFamily({ ...guitar, bankId: 'custom', layout: 'tablature' }), 'tablature');
  assert.deepEqual(tuning(violin), [76, 69, 62, 55]);
  assert.deepEqual(harmonyStyles(violin), ['arpeggio', 'root-fifth', 'root']);
  const notes = generateHarmony(guitar, { chords: [{ root: 0, quality: 'major' }], octave: 3, style: 'block', ticksPerChord: PPQ, step: PPQ / 2, velocity: 100 });
  assert.equal(new Set(notes.map(note => note.fingering.string)).size, 3);
});

test('two-octave keyboard includes all chromatic notes with unique computer shortcuts', () => {
  const keys = playingKeys(4);
  assert.deepEqual(keys.map(key => key.key), Array.from({ length: 24 }, (_, index) => 60 + index));
  assert.equal(keys.filter(key => key.black).length, 10);
  assert.equal(keys.filter(key => !key.black).length, 14);
  assert.equal(keys[0].code, 'KeyA');
  assert.equal(keys[1].code, 'KeyW');
  const codes = keys.flatMap(key => key.code ? [key.code] : []);
  assert.equal(codes.length, new Set(codes).size);
  assert.ok(playingKeys(7).every(key => key.key <= 127));
});

test('drum banks expose every supported key exactly once, with named GM kit and generic custom pads', () => {
  const track = makeTrack(gm(0, 'Drums', true));
  const pads = Array.from({ length: 4 }, (_, page) => drumPads(track, page)).flat();
  assert.equal(pads.length, 47);
  assert.equal(new Set(pads.map(pad => pad.key)).size, 47);
  assert.ok(pads.slice(0, 12).some(pad => pad.label.includes('Kick')));
  assert.equal(pads[0].kind, 'cymbal');
  const custom = makeTrack({ ...track.instrument, bankId: 'custom' });
  const generic = Array.from({ length: 11 }, (_, page) => drumPads(custom, page)).flat();
  assert.equal(generic.length, 128);
  assert.equal(generic[127].label, 'Drum · 127');
  assert.ok(generic.every(pad => pad.kind === 'pad'));
});

test('capture uses elapsed audio-clock timing and retains leading rests and overlapping held notes', () => {
  const project = createProject();
  const snapshot = JSON.stringify(project);
  const capture = new PerformanceCapture(project, PPQ, 10);
  capture.press('first', { key: 60, velocity: 90 }, 10.25);
  capture.press('second', { key: 64, velocity: 102 }, 10.5);
  capture.release('first', 10.75);
  const take = capture.finish(11);
  assert.deepEqual(take.notes.map(note => [note.key, note.start, note.duration, note.velocity]), [[60, 480, 960, 90], [64, 960, 960, 102]]);
  assert.equal(take.duration, 1920);
  assert.equal(JSON.stringify(project), snapshot);
  assert.equal(new Set(take.notes.map(note => note.id)).size, 2);
});

test('recording and review preserve tempo changes relative to the insertion marker', () => {
  const project = createProject();
  project.tempoChanges = [{ tick: PPQ * 2, bpm: 60 }, { tick: PPQ * 3, bpm: 180 }];
  const capture = new PerformanceCapture(project, PPQ, 4);
  capture.press('note', { key: 64, velocity: 100, fingering: { string: 1 } }, 4.25);
  const take = capture.finish(5.5);
  assert.equal(take.notes[0].start, PPQ / 2);
  assert.equal(take.notes[0].duration, PPQ * 1.5);
  assert.deepEqual(take.notes[0].fingering, { string: 1 });
  const review = reviewProject(project, project.tracks[0], take, PPQ);
  const originalTempo = new TempoMap(project);
  const reviewTempo = new TempoMap(review);
  assert.equal(reviewTempo.secondsAt(PPQ * 2), originalTempo.secondsAt(PPQ * 3) - originalTempo.secondsAt(PPQ));
  assert.equal(review.tracks.length, 1);
  assert.equal(review.tracks[0].muted, false);
  assert.ok(buildPlan(review).events.length > 0);
  assert.deepEqual(parseProject(JSON.stringify(review)).tracks[0].notes, take.notes);
});

test('capturing at the end of the project cannot exceed the maximum duration and a zero-length tap remains playable', () => {
  const project = createProject();
  const marker = MAX_PROJECT_BARS * barTicks(project) - 5;
  const capture = new PerformanceCapture(project, marker, 1);
  capture.press('tap', { key: 38, velocity: 100 }, 1);
  capture.release('tap', 1);
  capture.press('long', { key: 36, velocity: 100 }, 1);
  capture.press('too-late', { key: 42, velocity: 100 }, 2);
  const take = capture.finish(2);
  assert.equal(take.duration, 5);
  assert.equal(take.notes.length, 2);
  assert.ok(take.notes.every(note => note.duration > 0 && note.start + note.duration <= 5));
});

test('quantization is optional, immutable, and bounded at the end of the allowed timeline', () => {
  const note = makeNote(60, 103, 70, 99);
  const take = { notes: [note], duration: 173 };
  assert.equal(quantizeTake(take, 0, PPQ), take);
  const quantized = quantizeTake(take, 240, 200);
  assert.equal(quantized.notes[0].start, 0);
  assert.equal(quantized.notes[0].duration, 200);
  assert.equal(note.start, 103);
  assert.equal(note.duration, 70);
});

test('intentional short recording taps survive insertion, but collision-created tiny fragments do not', () => {
  const guitar = gm(24, 'Guitar');
  const original = makeNote(60, 100, 240);
  const short = makeNote(64, 0, 40);
  const collided = makeNote(60, 0, 120);
  const result = placeCopies([original], [short, collided], guitar, undefined, true);
  assert.deepEqual(result.inserted.map(note => note.id), [short.id]);
  assert.ok(result.notes.includes(original));
  assert.equal(placeCopies([], [short], guitar).inserted.length, 0);
});

test('accepted performance extends the arrangement and retains string positions across piano-roll copy/paste', () => {
  const project = createProject();
  const track = makeTrack(gm(24, 'Guitar'));
  project.tracks = [track];
  const note = { ...makeNote(64, 0, PPQ), fingering: { string: 1 } };
  const pattern = capturePattern([note], 'Take', track.instrument);
  assert.deepEqual(insertPattern(pattern, 0, PPQ * 4, track.instrument)[0].fingering, note.fingering);
  const marker = project.bars * barTicks(project);
  const placement = placeCopies([], [{ ...note, start: marker }], track.instrument, undefined, true);
  const fitted = fitArrangement({ ...project, tracks: [{ ...track, notes: placement.notes }] });
  assert.equal(fitted.bars, project.bars + 1);
  assert.deepEqual(parseProject(JSON.stringify(fitted)).tracks[0].notes[0].fingering, note.fingering);
});

test('held audio voices release shared pitches only when the last input releases, and close is idempotent', () => {
  const events = [];
  const voice = heldVoice(() => 9, (key, velocity) => events.push(['on', key, velocity]), key => events.push(['off', key]), () => events.push(['silence']));
  assert.equal(voice.now(), 9);
  voice.press(60, 100);
  voice.press(60, 80);
  voice.press(64, 90);
  voice.release(60);
  assert.deepEqual(events, [['on', 60, 100], ['on', 64, 90]]);
  voice.release(60);
  voice.release(60);
  voice.close();
  voice.close();
  voice.press(70, 100);
  assert.deepEqual(events, [['on', 60, 100], ['on', 64, 90], ['off', 60], ['silence']]);
});

test('Realistic dialog is wired to one project commit, independent review, and cancellation of held audio', () => {
  const app = read('src/App.svelte');
  const editor = read('src/editors/PerformanceEditor.svelte');
  const surface = read('src/editors/InstrumentSurface.svelte');
  const engine = read('src/audio/engine.ts');
  assert.ok(app.includes('onKeep={keepPerformance}'));
  assert.ok(app.includes('!soundboardOpen && !performanceOpen'));
  assert.ok(app.includes('commitPlacement(placement)'));
  assert.ok(editor.includes('reviewProject(project, track, preparedTake, timelineMarker)'));
  assert.ok(editor.includes('engine.play(playback,'));
  assert.ok(editor.includes('onKeep(preparedTake, marker)'));
  assert.ok(editor.includes('dialog.showModal()'));
  assert.ok(editor.includes('voice?.close()'));
  assert.ok(surface.includes('onpointercancel={releasePointer}'));
  assert.ok(surface.includes('onlostpointercapture={releasePointer}'));
  assert.ok(engine.includes('this.performanceVoice?.close()'));
});
