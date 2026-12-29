const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { PLAYHEAD_PAINT_INTERVAL_MS, playheadTick, shouldRefreshPlayhead } = require(path.join(build, 'ui/playback-refresh.js'));
const { createProject, PPQ, songTicks } = require(path.join(build, 'core/project.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));

test('playback lands exactly on the last tick during release without eating a late pause', () => {
  const project = { ...createProject(), bars: 1, bpm: 135 };
  const end = songTicks(project);
  for (const tempoChanges of [[], [{ tick: PPQ, bpm: 119 }]]) {
    const tempo = new TempoMap({ ...project, tempoChanges });
    assert.equal(playheadTick(tempo, tempo.duration, end), end);
    assert.equal(playheadTick(tempo, tempo.duration + 1, end), end);
    const late = end - 0.1;
    assert.ok(Math.abs(playheadTick(tempo, tempo.secondsAt(late), end) - late) < 1e-8);
  }
});

test('playhead refresh uses 30 fps maximum while independent audio clock continues', () => {
  assert.equal(PLAYHEAD_PAINT_INTERVAL_MS, 1000 / 30);
  let previous = -Infinity;
  const updates = [];
  for (let frame = 0; frame < 120; frame++) {
    const now = frame * 1000 / 120;
    if (shouldRefreshPlayhead(previous, now)) {
      previous = now;
      updates.push(now);
    }
  }
  assert.ok(updates.length >= 25 && updates.length <= 31);
  assert.equal(shouldRefreshPlayhead(previous, previous), false);
  assert.equal(shouldRefreshPlayhead(-Infinity, 0), true);
  assert.equal(shouldRefreshPlayhead(123, 123 + PLAYHEAD_PAINT_INTERVAL_MS), true);
});

test('octave state is passed through the Realistic editor and retained in App', () => {
  const app = readFileSync(path.resolve('src/App.svelte'), 'utf8');
  const performance = readFileSync(path.resolve('src/editors/PerformanceEditor.svelte'), 'utf8');
  const surface = readFileSync(path.resolve('src/editors/InstrumentSurface.svelte'), 'utf8');
  assert.match(app, /let performanceOctave = \$state\(4\)/);
  assert.match(app, /<PerformanceEditor[^>]*octave=\{performanceOctave\} onOctaveChange=/);
  assert.match(performance, /<InstrumentSurface[^>]*\{octave\} \{onOctaveChange\}/);
  assert.match(surface, /octave = 4/);
  assert.match(surface, /onOctaveChange\(Math\.max/);
  assert.doesNotMatch(surface, /let octave = \$state\(4\)/);
});

test('blank grid clicks clear the selection and right clicking selected groups offers actions', () => {
  const source = readFileSync(path.resolve('src/editors/GridEditor.svelte'), 'utf8');
  assert.match(source, /!existing && selection\.length && !additive && tool === 'edit'[\s\S]*?lastCreatedNoteId[\s\S]*?onSelection\(\[\]\);[\s\S]*?return;/);
  assert.match(source, /lastCreatedNoteId = edited\[0\]\?\.id/);
  assert.match(source, /selection\.includes\(existing\.id\) \|\| selection\.length < 2/);
  assert.match(source, /keepSelectionOnEmpty/);
  const app = readFileSync(path.resolve('src/App.svelte'), 'utf8');
  assert.match(app, /Close gaps \(backward\)/);
  const score = readFileSync(path.resolve('src/editors/score/ScoreMeasure.svelte'), 'utf8');
  const scoreEditor = readFileSync(path.resolve('src/editors/score/ScoreEditor.svelte'), 'utf8');
  assert.match(score, /!hit && selection.length && !allowBlankAdd && tool === 'edit'[\s\S]*?onClearSelection\(\)/);
  assert.match(scoreEditor, /onClearSelection=\{\(\) => onSelection\(\[\]\)\}/);
  assert.match(scoreEditor, /allowBlankAdd=\{selection.length === 1 && selection\[0\] === lastAddedNoteId\}/);
  const actions = readFileSync(path.resolve('src/components/NoteActions.svelte'), 'utf8');
  assert.match(actions, /Close gaps<\/button>/);
});

test('audio scheduler reserves sufficient headroom for short main-thread delays', () => {
  const source = readFileSync(path.resolve('src/audio/engine.ts'), 'utf8');
  const lookahead = Number(source.match(/LOOKAHEAD_SECONDS\s*=\s*(\.[0-9]+)/)?.[1]);
  const interval = Number(source.match(/SCHEDULER_INTERVAL_MS\s*=\s*([0-9]+)/)?.[1]);
  assert.ok(lookahead >= .2 && lookahead <= .3);
  assert.ok(lookahead * 1000 >= interval * 5);
  assert.match(source, /context\.currentTime/);
});
