const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { canApplySoundHistory } = require(path.join(build, 'ui/sound-history.js'));
const { sectionsForTrack } = require(path.join(build, 'core/arrangement.js'));
const { barBoundaries, barTicks, createProject, makeNote, makeTrack, gm, PPQ, songTicks } = require(path.join(build, 'core/project.js'));

function fixture() {
  const project = createProject();
  project.bars = 8;
  const track = project.tracks[0];
  track.notes = [makeNote(60, 0, PPQ * 3), makeNote(67, PPQ * 16, PPQ * 2)];
  track.sections = sectionsForTrack(track, barTicks(project), songTicks(project), barBoundaries(project, project.bars));
  return project;
}

function acceptsChange(change, value = fixture()) {
  const next = structuredClone(value);
  change(next);
  assert.equal(canApplySoundHistory(value, next), true);
  assert.equal(canApplySoundHistory(next, value), true, 'undo and redo must be symmetric');
}

function rejectsChange(change, value = fixture()) {
  const next = structuredClone(value);
  change(next);
  assert.equal(canApplySoundHistory(value, next), false);
  assert.equal(canApplySoundHistory(next, value), false, 'undo and redo must be symmetric');
}

test('live history accepts instrument sound, section sound and master changes', () => {
  acceptsChange(project => { project.tracks[0].sound.pan = -35; });
  acceptsChange(project => { project.tracks[0].sound.volume = 0; });
  acceptsChange(project => { project.tracks[0].sound.pitch = 4; });
  acceptsChange(project => { project.masterVolume = 20; });
  acceptsChange(project => {
    const track = project.tracks[0];
    track.sections[0].sound = { ...structuredClone(track.sound), reverb: 63 };
    track.sound.pan = 40;
    project.masterVolume = 37;
  });
});

test('first section override can be undone back to implicit windows while playing', () => {
  const project = fixture();
  delete project.tracks[0].sections;
  const before = JSON.stringify(project);
  acceptsChange(next => {
    const track = next.tracks[0];
    track.sections = sectionsForTrack(track, barTicks(next), songTicks(next), barBoundaries(next, next.bars));
    track.sections[1].sound = { ...structuredClone(track.sound), pan: 32 };
  }, project);
  assert.equal(JSON.stringify(project), before, 'classification must not materialize or mutate the source');
});

test('section override removal remains live only when its repetition agrees with inherited settings', () => {
  const project = fixture();
  const track = project.tracks[0];
  track.sections[0].sound = { ...structuredClone(track.sound), volume: 0 };
  acceptsChange(next => { delete next.tracks[0].sections[0].sound; }, project);
  track.sections[0].sound.repetition.voices = 3;
  rejectsChange(next => { delete next.tracks[0].sections[0].sound; }, project);
});

test('changes to voices, spacing and random repetition require a transport rebuild', () => {
  for (const [key, value] of [['voices', 2], ['offsetMs', 50], ['random', true]]) {
    rejectsChange(project => { project.tracks[0].sound.repetition[key] = value; });
    rejectsChange(project => {
      const track = project.tracks[0];
      track.sections[0].sound = structuredClone(track.sound);
      track.sections[0].sound.repetition[key] = value;
    });
  }
});

test('live history rejects note, controller-lane and instrument edits', () => {
  const changes = [
    project => { project.tracks[0].notes[0].key++; },
    project => { project.tracks[0].notes[0].start++; },
    project => { project.tracks[0].notes[0].duration++; },
    project => { project.tracks[0].notes[0].velocity++; },
    project => { project.tracks[0].instrument = gm(24, 'Guitar'); },
    project => { project.tracks[0].muted = true; },
    project => { project.tracks[0].solo = true; },
    project => { project.tracks[0].automation = [{ parameter: 'pan', tick: 0, value: 30, curve: 'step' }]; },
    project => { project.tracks[0].sections[0].automation = []; }
  ];
  for (const change of changes) rejectsChange(change);
});

test('live history rejects arrangement, project timing and track-order edits', () => {
  const changes = [
    project => { project.tracks[0].sections[0].start++; },
    project => { project.tracks[0].sections[0].duration--; },
    project => { project.tracks[0].sections[0].sourceStart++; },
    project => { project.tracks[0].sections.pop(); },
    project => { project.tracks[0].sections.reverse(); },
    project => { project.tracks[0].sections = []; },
    project => { project.bpm++; },
    project => { project.bars++; },
    project => { project.timeSignature = [3, 4]; },
    project => { project.tempoChanges = [{ tick: PPQ, bpm: 90 }]; },
    project => { project.seed++; },
    project => { project.tracks.push(makeTrack(gm(24, 'Guitar'))); }
  ];
  for (const change of changes) rejectsChange(change);
  const project = fixture();
  project.tracks.push(makeTrack(gm(24, 'Guitar')));
  rejectsChange(next => { next.tracks.reverse(); }, project);
});

test('classification is independent of object property insertion order', () => {
  const project = fixture();
  acceptsChange(next => {
    const track = next.tracks[0];
    track.instrument = Object.fromEntries(Object.entries(track.instrument).reverse());
    track.sound.repetition = Object.fromEntries(Object.entries(track.sound.repetition).reverse());
    track.sections[0] = Object.fromEntries(Object.entries(track.sections[0]).reverse());
    track.sound.pan = 45;
  }, project);
});

test('equivalent source-start spelling stays live, while automation ownership does not', () => {
  acceptsChange(project => { delete project.tracks[0].sections[1].sourceStart; });
  const project = fixture();
  const track = project.tracks[0];
  track.automation = [{ parameter: 'pitch', tick: PPQ, value: 2, curve: 'linear' }];
  rejectsChange(next => { next.tracks[0].sections[0].automation = structuredClone(next.tracks[0].automation); }, project);
});
