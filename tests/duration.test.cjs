const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const {
  PPQ, MAX_PROJECT_BARS, barTicks, songTicks, createProject, makeTrack, makeNote, gm, parseProject
} = require(path.join(build, 'core/project.js'));
const {
  trackEditorBars, trackContentEnd, fitArrangement, formatDuration, parseDuration, barsForDuration
} = require(path.join(build, 'core/duration.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { importParts } = require(path.join(build, 'core/import/placement.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));

function fixture() {
  const project = createProject();
  project.bars = 16;

  const track = project.tracks[0];
  const measure = barTicks(project);
  track.editorBars = 8;

  return { project, track, measure };
}

test('every instrument editor spans the composition and retains a longer requested minimum', () => {
  const { project, track, measure } = fixture();
  const other = makeTrack(gm(40, 'Violin'));
  other.editorBars = 2;
  other.notes = [makeNote(60, measure * 10, PPQ)];
  project.tracks.push(other);

  assert.equal(trackEditorBars(project, track), 16);
  assert.equal(trackEditorBars(project, other), 16);
  assert.equal(songTicks(project), 16 * measure);
  assert.deepEqual(parseProject(JSON.stringify(project)), project);
});

test('moving an arrangement section does not shorten the full composition editor', () => {
  const { project, track, measure } = fixture();
  track.sections = [{ id: 'later', name: 'Outro', start: 11 * measure, duration: measure / 2 }];

  assert.equal(trackContentEnd(track), 11.5 * measure);
  assert.equal(trackEditorBars(project, track), 16);
  track.sections[0].start = measure;
  assert.equal(trackEditorBars(project, track), 16);
});

test('cropping a section leaves the full composition editor and its saved floor intact', () => {
  const { project, track, measure } = fixture();
  track.sections = [{ id: 'section', name: 'Intro', start: 0, duration: 13 * measure }];

  assert.equal(trackEditorBars(project, track), 16);
  track.sections[0].duration = measure * 5;
  assert.equal(trackEditorBars(project, track), 16);
  assert.equal(track.editorBars, 8);
});

test('projects without editorBars span the song and retain a four-bar minimum', () => {
  const project = createProject();
  project.bars = 20;
  const track = project.tracks[0];

  assert.equal(trackEditorBars(project, track), 20);
  assert.equal(parseProject(JSON.stringify(project)).tracks[0].editorBars, undefined);
  project.bars = 2;
  assert.equal(trackEditorBars(project, track), 4);
  project.bars = 20;
  track.notes.push(makeNote(60, 8 * barTicks(project), PPQ));
  assert.equal(trackEditorBars(project, track), 20);
});

test('track editor bars are validated on load', () => {
  const { project, track } = fixture();

  for (const invalid of [0, -1, 1.5, MAX_PROJECT_BARS + 1, '8']) {
    track.editorBars = invalid;
    assert.throws(() => parseProject(JSON.stringify(project)));
  }
});

test('empty editor space does not extend the song; adding notes there extends it in whole bars', () => {
  const project = createProject();
  const track = project.tracks[0];
  const measure = barTicks(project);
  track.editorBars = 16;

  assert.equal(fitArrangement(project), project);
  assert.equal(trackEditorBars(project, track), 16);
  assert.equal(new TempoMap(project).duration, 8);
  assert.equal(buildPlan(project).end, 8);

  track.notes.push(makeNote(60, measure * 10, PPQ));
  const fitted = fitArrangement(project);

  assert.equal(fitted.bars, 11);
  assert.equal(trackEditorBars(fitted, track), 16);
  assert.deepEqual(parseProject(JSON.stringify(fitted)), fitted);
});

test('fitting arrangement includes empty sections and rejects unsupported lengths', () => {
  const project = createProject();
  const track = project.tracks[0];
  const measure = barTicks(project);
  track.sections = [{ id: 'long', name: 'Long', start: measure * 5, duration: measure }];

  assert.equal(fitArrangement(project).bars, 6);
  track.sections[0].duration = MAX_PROJECT_BARS * measure;
  assert.throws(() => fitArrangement(project), /limit/);
});

test('duration fields accept seconds and minutes:seconds and preserve fractional seconds', () => {
  assert.equal(parseDuration('2:30'), 150);
  assert.equal(parseDuration(' 90.5 '), 90.5);
  assert.equal(parseDuration('1:02.375'), 62.375);
  assert.equal(formatDuration(62.375), '1:02.38');
  assert.equal(formatDuration(150), '2:30');
  assert.equal(formatDuration(59.9998), '1:00');

  for (const invalid of ['', '0', '-1', '1:60', '0:00', '2:30:45', 'NaN', 'Infinity'])
    assert.throws(() => parseDuration(invalid));
});

test('duration-to-bars uses the tempo map and rounds up rather than cutting time short', () => {
  const { project, measure } = fixture();
  project.bpm = 120;
  project.tempoChanges = [{ tick: 2 * measure, bpm: 60 }];

  assert.equal(barsForDuration(project, 4), 2);
  assert.equal(barsForDuration(project, 8), 3);
  assert.equal(barsForDuration(project, 8.001), 4);
  assert.equal(new TempoMap(project).secondsAt(3 * measure), 8);
  assert.throws(() => barsForDuration(project, 100000), /limit/);
});

test('duration conversion honours non-4/4 meter and extrapolates the last tempo beyond the existing song', () => {
  const project = createProject();
  project.timeSignature = [3, 4];
  project.bars = 2;
  project.tempoChanges = [{ tick: barTicks(project), bpm: 60 }];

  assert.equal(barsForDuration(project, 1.5), 1);
  assert.equal(barsForDuration(project, 7.5), 3);
});

test('a score can be imported at a marker in independent empty editor space', () => {
  const project = createProject();
  const track = project.tracks[0];
  track.editorBars = 16;
  const marker = barTicks(project) * 9;
  const part = { name: 'Melody', notes: [makeNote(60, 0, PPQ)], percussion: false, duration: PPQ };
  const placement = importParts(project, [{ part, instrument: track.instrument, trackId: track.id }], marker);

  assert.equal(placement.project.bars, 10);
  assert.equal(placement.project.tracks[0].notes[0].start, marker);
  assert.equal(trackEditorBars(placement.project, placement.project.tracks[0]), 16);
  assert.throws(() => importParts(project, [{ part, instrument: track.instrument }], MAX_PROJECT_BARS * barTicks(project)));
});


test('hidden source notes stay editable while explicit arranged length follows placed windows', () => {
  const project = createProject();
  const track = project.tracks[0];
  const measure = barTicks(project);
  track.notes = [makeNote(60, 12 * measure, PPQ)];
  track.sections = [{ id: 'short', name: 'Short', start: 0, sourceStart: 12 * measure, duration: PPQ }];
  assert.equal(trackContentEnd(track), PPQ);
  assert.equal(fitArrangement(project), project);
  assert.equal(trackEditorBars(project, track), 13);
  track.sections = [];
  assert.equal(trackContentEnd(track), 0);
  assert.equal(trackEditorBars(project, track), 13);
  assert.deepEqual(parseProject(JSON.stringify(project)), project);
});

test('source-local section automation extends the editor and obeys the project meter limit', () => {
  const project = createProject();
  project.timeSignature = [3, 4];
  const track = project.tracks[0];
  const measure = barTicks(project);
  track.sections = [{ id: 'part', name: 'Part', start: 0, sourceStart: 0, duration: PPQ,
    automation: [{ parameter: 'pan', tick: 7 * measure, value: 30, curve: 'step' }] }];
  assert.equal(trackEditorBars(project, track), 8);
  assert.equal(fitArrangement(project), project);
  track.sections[0].automation[0].tick = MAX_PROJECT_BARS * measure;
  assert.throws(() => fitArrangement(project), /Source music exceeds/);
});
