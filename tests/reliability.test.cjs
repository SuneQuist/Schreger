const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const { DOMParser } = require('@xmldom/xmldom');
global.DOMParser = DOMParser;
const root = path.resolve(__dirname, '..');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const {
  PPQ, MAX_PROJECT_BARS, createProject, makeNote, parseProject, songTicks,
  ticksForBars, barBoundaries, meterForBar, measureAt, barsForTicks, setMeterAtBar,
  importedMeterMap, boundaryIndex
} = require(path.join(build, 'core/project.js'));
const { fitArrangement, trackEditorBars, barsForDuration } = require(path.join(build, 'core/duration.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { buildClicks, countInClicks, playbackWindow } = require(path.join(build, 'audio/transport.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));
const { buildScore } = require(path.join(build, 'core/notation/measure.js'));
const { sectionsForTrack } = require(path.join(build, 'core/arrangement.js'));
const { occupiedPassages, measureSnap } = require(path.join(build, 'core/timeline.js'));
const { parseMusicXml } = require(path.join(build, 'core/import/musicxml.js'));
const { parseMidi } = require(path.join(build, 'core/import/midi.js'));
const { openImportedScore, importParts } = require(path.join(build, 'core/import/placement.js'));
const { exportMusicXml } = require(path.join(build, 'export/musicxml.js'));
const { exportMidi } = require(path.join(build, 'export/midi.js'));
const { PerformanceCapture, reviewProject } = require(path.join(build, 'core/performance.js'));
const { createBackup, restoreBackup } = require(path.join(build, 'core/recovery.js'));
const { abortable } = require(path.join(build, 'audio/abort.js'));
const { ChannelPool } = require(path.join(build, 'audio/channels.js'));
const { acquireBankChannels } = require(path.join(build, 'audio/leases.js'));

function mixedProject() {
  let project = createProject();
  project.bars = 5;
  project = setMeterAtBar(project, 1, [3, 4]);
  project = setMeterAtBar(project, 3, [5, 8]);
  project.tempoChanges = [{ tick: 7 * PPQ, bpm: 90 }];
  project.tracks[0].notes = [
    makeNote(60, 3 * PPQ, 2 * PPQ, 73),
    makeNote(64, 7 * PPQ, PPQ, 91),
    makeNote(67, 12.5 * PPQ, PPQ / 2, 100)
  ];
  return project;
}

const timing = notes => notes.map(note => [note.key, note.start, note.duration, note.velocity]);

test('mixed meter maps every boundary in both directions and extends with the final meter', () => {
  const project = mixedProject();
  const expected = [0, 4, 7, 10, 12.5, 15].map(value => value * PPQ);
  assert.deepEqual(barBoundaries(project, project.bars), expected);
  assert.equal(songTicks(project), 15 * PPQ);
  expected.forEach((tick, bar) => {
    assert.equal(ticksForBars(project, bar), tick);
    assert.equal(barsForTicks(project, tick), bar);
    assert.equal(measureAt(project, tick).bar, bar);
    if (bar) assert.equal(measureAt(project, tick - 1).bar, bar - 1);
  });
  assert.deepEqual(meterForBar(project, 4), [5, 8]);
  assert.equal(ticksForBars(project, 6), 17.5 * PPQ);
});

test('meter changes save, restore and reject malformed or duplicate events', () => {
  const project = mixedProject();
  const restored = restoreBackup(createBackup(project));
  assert.deepEqual(restored.meterChanges, project.meterChanges);
  assert.deepEqual(timing(restored.tracks[0].notes), timing(project.tracks[0].notes));
  for (const changes of [
    [{ bar: 0, timeSignature: [3, 4] }],
    [{ bar: 5, timeSignature: [3, 4] }],
    [{ bar: 1, timeSignature: [3, 3] }],
    [{ bar: 1, timeSignature: [13, 4] }],
    [{ bar: 1, timeSignature: [3, 4] }, { bar: 1, timeSignature: [5, 8] }],
    [{ bar: 3, timeSignature: [3, 4] }, { bar: 2, timeSignature: [5, 8] }]
  ]) assert.throws(() => parseProject(JSON.stringify({ ...project, meterChanges: changes })));
  assert.equal(parseProject(JSON.stringify(createProject())).meterChanges, undefined);
});

test('meter edits and removal never retime notes or tempo points', () => {
  const project = mixedProject();
  const changed = setMeterAtBar(project, 1, [2, 4]);
  assert.equal(changed.tracks, project.tracks);
  assert.equal(changed.tempoChanges, project.tempoChanges);
  const removed = setMeterAtBar(changed, 1, null);
  assert.deepEqual(removed.meterChanges, [{ bar: 3, timeSignature: [5, 8] }]);
  assert.deepEqual(timing(removed.tracks[0].notes), timing(project.tracks[0].notes));
});

test('mixed meter duration conversion, arrangement fitting and track editor length agree', () => {
  const project = mixedProject();
  const map = new TempoMap(project);
  assert.equal(barsForDuration(project, map.duration), 5);
  assert.equal(trackEditorBars(project, project.tracks[0]), 5);
  project.tracks[0].notes.push(makeNote(72, 17.5 * PPQ, PPQ));
  const extended = fitArrangement(project);
  assert.equal(extended.bars, 7);
  assert.equal(songTicks(extended), 20 * PPQ);
  assert.equal(trackEditorBars(extended, extended.tracks[0]), 7);
});

test('metronome accents and local compound count-in follow changing bar lengths and tempo', () => {
  const project = createProject();
  project.bars = 3;
  project.meterChanges = [{ bar: 1, timeSignature: [3, 4] }, { bar: 2, timeSignature: [6, 8] }];
  project.tempoChanges = [{ tick: 7 * PPQ, bpm: 60 }];
  const clicks = buildClicks(project);
  assert.deepEqual(clicks.filter(click => click.accent).map(click => click.time), [0, 2, 3.5]);
  assert.equal(clicks.length, 9);
  assert.deepEqual(countInClicks(project, 7 * PPQ), { duration: 3, clicks: [{ time: 0, accent: true }, { time: 1.5, accent: false }] });
});

test('score voices fill each actual measure and tie a note over a meter change', () => {
  const project = mixedProject();
  const score = buildScore(project.tracks[0].notes, 4 * PPQ, project.bars, barBoundaries(project, project.bars));
  assert.deepEqual(score.measures.map(measure => measure.duration / PPQ), [4, 3, 3, 2.5, 2.5]);
  for (const measure of score.measures) {
    for (const voice of measure.voices)
      assert.equal(voice.reduce((sum, segment) => sum + segment.duration, 0), measure.duration);
  }
  assert.ok(score.measures[0].voices.flat().some(segment => segment.tieTo));
  assert.ok(score.measures[1].voices.flat().some(segment => segment.tieFrom));
});

test('MIDI and MusicXML round-trip the mixed meter map, note timing and velocities', () => {
  const project = mixedProject();
  for (const score of [parseMidi(exportMidi(project)), parseMusicXml(exportMusicXml(project))]) {
    assert.deepEqual(score.meterChanges, project.meterChanges);
    assert.equal(score.duration, songTicks(project));
    const result = openImportedScore(score, score.parts.map(part => ({ part, instrument: project.tracks[0].instrument }))).project;
    assert.equal(result.bars, project.bars);
    assert.deepEqual(result.meterChanges, project.meterChanges);
    assert.deepEqual(timing(result.tracks[0].notes), timing(project.tracks[0].notes));
    assert.deepEqual(result.tempoChanges.map(change => change.tick), [7 * PPQ]);
  }
});

test('inserting a mixed-meter source keeps destination meter, opening restores source map', () => {
  const source = mixedProject();
  const score = parseMusicXml(exportMusicXml(source));
  const destination = createProject();
  const result = importParts(destination, [{ part: score.parts[0], instrument: source.tracks[0].instrument }], PPQ);
  assert.equal(result.project.meterChanges, undefined);
  assert.deepEqual(result.project.timeSignature, [4, 4]);
  assert.equal(result.project.tracks[1].notes[0].start, 4 * PPQ);
});

test('off-boundary meter events are counted as unsupported, not silently retimed', () => {
  const events = [{ tick: PPQ, timeSignature: [3, 4] }, { tick: 4 * PPQ, timeSignature: [6, 8] }];
  const result = importedMeterMap([4, 4], events, 10 * PPQ);
  assert.equal(result.ignored, 1);
  assert.deepEqual(result.meterChanges, [{ bar: 1, timeSignature: [6, 8] }]);
});

test('repeat expansion restores the written meter at the repeated passage', () => {
  const note = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>';
  const xml = `<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><barline location="left"><repeat direction="forward"/></barline>${note}4</duration></note></measure>
    <measure number="2"><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>${note}3</duration></note><barline location="right"><repeat direction="backward"/></barline></measure>
    </part></score-partwise>`;
  const score = parseMusicXml(xml);
  assert.deepEqual(score.parts[0].notes.map(note => note.start / PPQ), [0, 4, 7, 11]);
  assert.deepEqual(score.meterChanges, [{bar:1,timeSignature:[3,4]}, {bar:2,timeSignature:[4,4]}, {bar:3,timeSignature:[3,4]}]);
});

test('overview uses occupied measures while arrangement windows end at their actual last notes', () => {
  const project = mixedProject();
  const boundaries = barBoundaries(project, project.bars);
  const passages = occupiedPassages(project.tracks[0].notes, 4 * PPQ, songTicks(project), boundaries);
  assert.deepEqual(passages, [{ start: 0, end: 10 * PPQ }, { start: 12.5 * PPQ, end: 15 * PPQ }]);
  const sections = sectionsForTrack(project.tracks[0], 4 * PPQ, songTicks(project), boundaries);
  assert.deepEqual(sections.map(section => ({ start: section.start, end: section.start + section.duration })), [
    { start: 0, end: 8 * PPQ }, { start: 12.5 * PPQ, end: 13 * PPQ }
  ]);
});

test('odd-meter snapping retains the actual bar edge even with quarter-note snap', () => {
  const boundaries = [0, 2.5 * PPQ, 5 * PPQ];
  assert.equal(measureSnap(2.5 * PPQ, PPQ, boundaries), 2.5 * PPQ);
  assert.equal(measureSnap(2.4 * PPQ, PPQ, boundaries, true), 2.5 * PPQ);
  assert.equal(measureSnap(3.1 * PPQ, PPQ, boundaries), 2.5 * PPQ);
  assert.equal(measureSnap(3.6 * PPQ, PPQ, boundaries), 3.5 * PPQ);
});

test('recording and review keep marker tempo timing and respect mixed-meter length limits', () => {
  const project = mixedProject();
  const marker = ticksForBars(project, 3);
  const capture = new PerformanceCapture(project, marker, 10);
  assert.equal(capture.limit, ticksForBars(project, MAX_PROJECT_BARS) - marker);
  capture.press('a', {key: 60, velocity: 100}, 10);
  capture.release('a', 10 + 60 / 90);
  const take = capture.finish(11);
  const review = reviewProject(project, project.tracks[0], take, marker);
  assert.deepEqual(review.timeSignature, [5, 8]);
  assert.equal(review.meterChanges, undefined);
  assert.equal(take.notes[0].duration, PPQ);
  assert.equal(buildPlan(review).events[1].time, 60 / 90);
});

test('4,096-bar alternating-meter score remains bounded and navigable', () => {
  const project = createProject();
  project.bars = MAX_PROJECT_BARS;
  project.meterChanges = Array.from({ length: project.bars - 1 }, (_, index) => ({ bar: index + 1, timeSignature: index % 2 ? [4, 4] : [3, 4] }));
  const boundaries = barBoundaries(project, project.bars);
  assert.equal(boundaries.length, 4097);
  assert.equal(songTicks(project), 2048 * 7 * PPQ);
  assert.equal(boundaryIndex(boundaries, songTicks(project) - 1), 4095);
  project.tracks[0].notes = [makeNote(60, songTicks(project) - PPQ, PPQ)];
  assert.equal(parseProject(JSON.stringify(project)).bars, 4096);
  assert.equal(buildClicks(project).filter(click => click.accent).length, 4096);
  assert.equal(playbackWindow(project, {loop: false, metronome: false}, new TempoMap(project).duration).end, new TempoMap(project).duration);
});

test('aborting a preparation promise returns immediately, even when it later rejects', async () => {
  const controller = new AbortController();
  let lateReject;
  const operation = new Promise((_, reject) => lateReject = reject);
  const result = abortable(operation, controller.signal);
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  lateReject(new Error('late worklet failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await abortable(Promise.resolve(42), new AbortController().signal), 42);
});

test('cancelling channel allocation detaches listeners, frees partial leases and tolerates late acknowledgement', async () => {
  const listeners = new Map();
  const backend = {
    currentTime: 0, midiChannels: [{}, {}],
    addNewChannel() {},
    eventHandler: { addEvent(event, id, callback) { listeners.set(id, callback); }, removeEvent(event, id) { listeners.delete(id); } }
  };
  const bank = { pool: new ChannelPool(backend) };
  const controller = new AbortController();
  const result = acquireBankChannels([bank, bank], () => 0, () => false, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(listeners.size, 1);
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(listeners.size, 0);
  backend.midiChannels.push({});
  assert.deepEqual(await bank.pool.acquire(2), [1, 2]);
});

test('pathological unison overlaps fail at the channel bound', () => {
  const project = createProject();
  project.tracks[0].notes = Array.from({ length: 10000 }, () => makeNote(60, 0, PPQ));
  assert.throws(() => buildPlan(project), /limit 256/);
});

test('recording navigation guard and WAV cancellation are wired to the active operation', () => {
  const performance = readFileSync(path.join(root, 'src/editors/PerformanceEditor.svelte'), 'utf8');
  const engine = readFileSync(path.join(root, 'src/audio/engine.ts'), 'utf8');
  assert.ok(performance.includes("window.addEventListener('beforeunload', protect)"));
  assert.ok(performance.includes("window.removeEventListener('beforeunload', protect)"));
  assert.ok(performance.includes('recordBusy || recordPending || take?.notes.length'));
  assert.ok(engine.includes('await abortable(this.recorderLoading, signal)'));
  assert.ok(engine.includes('activeRecorder.port.onmessage'));
  assert.ok(engine.includes('recorder.port.onmessage = null'));
});
