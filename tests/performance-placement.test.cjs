const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { createProject, makeNote, ticksForBars, MAX_PROJECT_BARS, PPQ } = require(path.join(build, 'core/project.js'));
const { PerformanceCapture } = require(path.join(build, 'core/performance.js'));

const source = readFileSync(path.resolve('src/editors/PerformanceEditor.svelte'), 'utf8');
const script = source.match(/<script lang="ts">([\s\S]*?)<\/script>/)[1];
const compiled = ts.transpileModule(script, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const syntax = ts.createSourceFile('PerformanceEditor.js', compiled, ts.ScriptTarget.ES2022, true);
const derived = new Map(syntax.statements.filter(ts.isVariableStatement)
  .flatMap(statement => [...statement.declarationList.declarations])
  .filter(declaration => declaration.initializer && ts.isIdentifier(declaration.name))
  .map(declaration => [declaration.name.text, declaration.initializer.getText(syntax)]));
const refreshTake = ['preparedTake', 'recordedSeconds']
  .map(name => `${name} = ${derived.get(name)};`).join('\n');

// Exercise the dialog's actual recording/review callbacks with an audio clock,
// without requiring a browser or a SoundFont. Svelte's computed values are
// initialized normally and explicitly refreshed when the harness accepts a take.
function dialogHarness(project, marker, arrangementMarker) {
  let clock = 100;
  const plays = [];
  const kept = [];
  const voice = { now: () => clock, press() {}, release() {}, control() {}, close() {} };
  const engine = {
    async openPerformance() { return voice; },
    async play(snapshot, onEnd, options, onStart) {
      plays.push({ snapshot, options });
      onStart?.(clock);
      return true;
    },
    stop() {}
  };
  const props = {
    project, track: project.tracks[0], marker, arrangementMarker, engine,
    canEnable: true, notice: '', listeningMode: 'all', ghostIds: new Set(),
    onEnable: async () => {}, onClose() {},
    onKeep: (take, start) => { kept.push({ take, start }); return true; }
  };
  const localRequire = specifier => {
    if (specifier === 'svelte')
      return { onMount() {}, onDestroy() {}, tick: async () => {} };
    if (specifier.startsWith('../'))
      return require(path.join(build, `${specifier.slice(3)}.js`));
    return require(specifier);
  };
  const state = value => value;
  state.raw = state;
  const create = new Function('require', 'exports', '$props', '$state', '$derived', '$effect', 'liveVoice', `
    ${compiled}
    voice = liveVoice;
    ready = true;
    dialog = { close() {} };
    return {
      record, stopRecording, press, receiveControl, review, keep,
      get capture() { return capture; },
      get take() { return take; },
      get limit() { return limit; },
      get localBpm() { return localBpm; },
      get countInSeconds() { return countInSeconds; },
      get recordedSeconds() { return recordedSeconds; },
      setBacking() { backing = true; reviewBacking = true; },
      setTake(value) {
        take = value;
        ${refreshTake}
      }
    };
  `);
  const dialog = create(localRequire, {}, () => props, state, state, () => {}, voice);
  return { dialog, plays, kept, setClock(value) { clock = value; } };
}

function movedProject() {
  const project = createProject();
  project.bars = 8;
  project.tempoChanges = [
    { tick: PPQ * 4, bpm: 60 },
    { tick: PPQ * 5, bpm: 180 },
    { tick: PPQ * 12, bpm: 90 }
  ];
  project.tracks[0].notes = [makeNote(48, PPQ * 12, PPQ * 4)];
  project.tracks[0].sections = [{ id: 'moved', start: PPQ * 4, sourceStart: PPQ * 12, duration: PPQ * 4 }];
  return project;
}

test('recording a moved passage follows its arrangement tempo and keeps the take at the source marker', async () => {
  const project = movedProject();
  const original = JSON.stringify(project);
  const { dialog, plays, kept, setClock } = dialogHarness(project, PPQ * 12, PPQ * 4);
  dialog.setBacking();
  assert.equal(dialog.localBpm, 60);
  assert.equal(dialog.countInSeconds, 4);

  await dialog.record();
  assert.equal(plays[0].options.startTick, PPQ * 4);
  assert.equal(plays[0].snapshot.tracks.length, 1);
  assert.equal(dialog.capture.marker, PPQ * 4);
  dialog.press('key', 'pitch:60', { key: 60, velocity: 100 });
  setClock(101.5);
  dialog.stopRecording();

  const take = dialog.take;
  assert.equal(take.notes[0].start, 0);
  assert.equal(take.notes[0].duration, PPQ * 2.5);
  dialog.setTake(take);
  assert.equal(dialog.recordedSeconds, 1.5);
  dialog.keep();
  assert.equal(kept[0].start, PPQ * 12);
  assert.equal(kept[0].take, take);
  assert.equal(JSON.stringify(project), original);

  const review = dialogHarness(project, PPQ * 12, PPQ * 4);
  review.dialog.setBacking();
  review.dialog.setTake(take);
  await review.dialog.review();
  assert.equal(review.plays[0].snapshot.bpm, 60);
  assert.deepEqual(review.plays[0].snapshot.tempoChanges, [{ tick: PPQ, bpm: 180 }]);
  assert.equal(review.plays[0].snapshot.tracks.length, 2);
  assert.equal(review.plays[0].snapshot.tracks[0].notes[0].start, 0);
  assert.equal(review.plays[0].snapshot.tracks[0].notes[0].duration, take.duration);
});

test('unplaced source practice uses source tempo and ignores both backing settings', async () => {
  const project = movedProject();
  const { dialog, plays } = dialogHarness(project, PPQ * 12, null);
  dialog.setBacking();
  assert.equal(dialog.localBpm, 90);
  assert.ok(Math.abs(dialog.countInSeconds - 8 / 3) < 1e-12);
  await dialog.record();
  assert.equal(plays[0].options.startTick, PPQ * 12);
  assert.equal(dialog.capture.marker, PPQ * 12);
  assert.equal(plays[0].snapshot.tracks.length, 0);
  dialog.stopRecording();
  dialog.setTake({ notes: [makeNote(60, 0, PPQ)], duration: PPQ });
  await dialog.review();
  assert.equal(plays[1].snapshot.tracks.length, 1);
  assert.equal(plays[1].snapshot.bpm, 90);
  assert.match(source, /This source position is not placed in the arrangement\./);
  assert.match(source, /bind:checked=\{backing\} disabled=\{!hasArrangementPosition/);
  assert.match(source, /bind:checked=\{reviewBacking\} disabled=\{!hasArrangementPosition/);
});

test('recording is bounded by whichever has less capacity: source insertion or arrangement time', async () => {
  const project = createProject();
  const end = ticksForBars(project, MAX_PROJECT_BARS);
  for (const [sourceMarker, arrangementMarker] of [[end - 5, 0], [0, end - 5]]) {
    const { dialog, setClock } = dialogHarness(project, sourceMarker, arrangementMarker);
    assert.equal(dialog.limit, 5);
    await dialog.record();
    assert.equal(dialog.capture.limit, 5);
    dialog.press('held', 'pitch:60', { key: 60, velocity: 100 });
    dialog.receiveControl('pitch', 1);
    setClock(150);
    dialog.press('late', 'pitch:64', { key: 64, velocity: 100 });
    dialog.receiveControl('pitch', 2);
    dialog.stopRecording();
    assert.equal(dialog.take.duration, 5);
    assert.deepEqual(dialog.take.notes.map(note => [note.key, note.start, note.duration]), [[60, 0, 5]]);
    assert.deepEqual(dialog.take.automation.map(point => [point.tick, point.value]), [[0, 1]]);
  }
});

test('capture duration constraints preserve the default limit and safely handle boundary values', () => {
  const project = createProject();
  const available = ticksForBars(project, MAX_PROJECT_BARS) - PPQ;
  assert.equal(new PerformanceCapture(project, PPQ, 0).limit, available);
  assert.equal(new PerformanceCapture(project, PPQ, 0, Infinity).limit, available);
  assert.equal(new PerformanceCapture(project, PPQ, 0, NaN).limit, available);
  assert.equal(new PerformanceCapture(project, PPQ, 0, -Infinity).limit, 0);
  assert.equal(new PerformanceCapture(project, PPQ, 0, -1).limit, 0);
  assert.equal(new PerformanceCapture(project, PPQ, 0, 4.9).limit, 4);
  const capture = new PerformanceCapture(project, PPQ, 0, 0);
  capture.press('key', { key: 60, velocity: 100 }, 0);
  capture.control('volume', 100, 0);
  assert.deepEqual(capture.finish(5), { notes: [], duration: 0 });
});
