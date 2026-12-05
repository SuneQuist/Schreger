const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { PPQ, barTicks, songTicks, createProject, makeNote, parseProject } = require(path.join(build, 'core/project.js'));
const {
  sectionsForTrack, sectionEntries, sectionEnd, sectionBounds, editSection,
  addSection, renameSection, removeSection, splitSection, reconcileSections,
  placeInstrumentSection, removeSections
} = require(path.join(build, 'core/arrangement.js'));
const { buildScore } = require(path.join(build, 'core/notation/measure.js'));
const {
  paginateScore, pageForMeasure, measureSize, PAPER_WIDTH, PAPER_HEIGHT,
  PAPER_MARGIN, PAPER_HEADER, PAPER_FOOTER, SYSTEM_GAP, MEASURE_GAP, ENGRAVING_HEIGHT, STAVE_Y
} = require(path.join(build, 'core/notation/page.js'));
const { workspaceShortcut, arrangementShortcut } = require(path.join(build, 'core/timeline.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));
const { importParts } = require(path.join(build, 'core/import/placement.js'));

function fixture() {
  const project = createProject();
  project.bars = 8;

  const track = project.tracks[0];
  track.notes = [
    makeNote(60, PPQ, PPQ),
    makeNote(64, PPQ * 3, PPQ * 2),
    makeNote(67, PPQ * 13, PPQ)
  ];

  const sections = sectionsForTrack(track, barTicks(project), songTicks(project));

  return { project, track, sections, end: songTicks(project) };
}

function replaceTrack(project, track) {
  return { ...project, tracks: [track] };
}

function assertValid(project, track) {
  const snapshot = replaceTrack(project, track);
  assert.deepEqual(parseProject(JSON.stringify(snapshot)), snapshot);
}

test('legacy projects display occupied bars without creating duplicate notes or changing the saved project', () => {
  const { project, track, sections } = fixture();
  const before = JSON.stringify(project);

  assert.deepEqual(sections.map(section => [section.start, section.duration]), [[0, 8 * PPQ], [12 * PPQ, 4 * PPQ]]);
  assert.deepEqual(sectionEntries(track, sections).map(entry => entry.members.length), [2, 1]);
  assert.equal(track.sections, undefined);
  assert.equal(JSON.stringify(project), before);
});

test('moving a named section shifts the canonical notes and keeps their IDs and musical data', () => {
  const { project, track, sections, end } = fixture();
  const moved = editSection(track, sections, sections[0].id, 'move', 2 * PPQ, end);

  assert.equal(moved.sections[0].start, 2 * PPQ);
  assert.deepEqual(moved.notes.map(note => note.start), [3 * PPQ, 5 * PPQ, 13 * PPQ]);
  assert.deepEqual(moved.notes.map(note => note.id), track.notes.map(note => note.id));
  assert.equal(moved.notes[1].duration, track.notes[1].duration);
  assert.equal(buildPlan(replaceTrack(project, moved)).events.find(event => event.on && event.key === 60).time, 1.5);
  assertValid(project, moved);
});

test('moving across another section uses the nearest available gap, never overwriting music', () => {
  const { project, track, sections, end } = fixture();
  const moved = editSection(track, sections, sections[0].id, 'move', 16 * PPQ, end);

  assert.equal(moved.sections[0].id, sections[1].id);
  assert.equal(moved.sections[1].start, 16 * PPQ);
  assert.equal(moved.notes[2], track.notes[2]);
  assertValid(project, moved);
});

test('right-edge crop trims notes at the edge and removes fully cropped notes', () => {
  const { project, track, sections, end } = fixture();
  const cropped = editSection(track, sections, sections[0].id, 'end', -4 * PPQ, end);

  assert.equal(cropped.sections[0].duration, 4 * PPQ);
  assert.equal(cropped.notes[1].duration, PPQ);
  assert.equal(cropped.notes[2], track.notes[2]);
  assertValid(project, cropped);

  const smaller = editSection(track, sections, sections[0].id, 'end', -6 * PPQ, end);
  assert.deepEqual(smaller.notes.map(note => note.key), [60, 67]);
  assertValid(project, smaller);
});

test('left-edge crop preserves the surviving duration and does not move unrelated notes', () => {
  const { project, track, sections, end } = fixture();
  const cropped = editSection(track, sections, sections[0].id, 'start', PPQ * 4, end);

  assert.equal(cropped.sections[0].start, PPQ * 4);
  assert.equal(cropped.notes[0].key, 64);
  assert.equal(cropped.notes[0].start, PPQ * 4);
  assert.equal(cropped.notes[0].duration, PPQ);
  assert.equal(cropped.notes[1], track.notes[2]);
  assertValid(project, cropped);
});

test('extending a section adds silence and stops at the next section', () => {
  const { project, track, sections, end } = fixture();
  const extended = editSection(track, sections, sections[0].id, 'end', PPQ * 20, end);

  assert.equal(sectionEnd(extended.sections[0]), sections[1].start);
  assert.deepEqual(extended.notes, track.notes);
  assertValid(project, extended);
});

test('add, rename and remove sections keep other sections and tracks intact', () => {
  const { project, track, sections, end } = fixture();
  const added = addSection(track, sections, 8 * PPQ, 4 * PPQ, end);
  const section = added.sections[1];
  const named = renameSection(added, added.sections, section.id, 'Bridge');

  assert.equal(named.sections[1].name, 'Bridge');
  assert.deepEqual(named.notes, track.notes);
  assertValid(project, named);
  assert.throws(() => addSection(track, sections, PPQ, PPQ, end), /empty/);

  const removed = removeSection(named, named.sections, sections[0].id);
  assert.deepEqual(removed.notes, [track.notes[2]]);
  assertValid(project, removed);
});

test('split preserves all notes and rejects cutting through a sustained note', () => {
  const { project, track, sections } = fixture();
  assert.throws(() => splitSection(track, sections, sections[0].id, 4 * PPQ), /sustained/);

  const split = splitSection(track, sections, sections[0].id, 2 * PPQ);
  assert.equal(split.sections.length, 3);
  assert.equal(sectionEnd(split.sections[0]), split.sections[1].start);
  assert.deepEqual(split.notes, track.notes);
  assertValid(project, split);
  assert.equal(reconcileSections(split).sections.length, 3);
});

test('explicit ranges adapt to notes placed outside them and preserve valid adjacent named sections', () => {
  const { project, track, sections } = fixture();
  const explicit = { ...track, sections };
  const split = splitSection(explicit, sections, sections[0].id, 2 * PPQ);
  assert.equal(reconcileSections(split).sections.length, 3);

  const outside = makeNote(71, 20 * PPQ, PPQ);
  const updated = reconcileSections({ ...split, notes: [...split.notes, outside] });

  assert.equal(updated.sections.length, 4);
  assert.equal(updated.sections.at(-1).start, outside.start);
  assert.deepEqual(updated.notes.at(-1), outside);
  assertValid(project, updated);
});

test('a note crossing a named boundary merges the intersecting sections instead of cutting the note', () => {
  const { project, track, sections } = fixture();
  const split = splitSection(track, sections, sections[0].id, 2 * PPQ);
  const crossing = makeNote(72, PPQ, 2 * PPQ);
  const updated = reconcileSections({ ...split, notes: [...split.notes, crossing] });

  assert.equal(updated.sections.length, 2);
  assert.deepEqual(updated.notes.at(-1), crossing);
  assertValid(project, updated);
});

test('project validator rejects overlapping sections, duplicate IDs and uncontained notes', () => {
  const { project, track, sections } = fixture();
  const explicit = { ...track, sections };
  assertValid(project, explicit);

  const overlapping = [...sections, { ...sections[0], id: 'overlapping' }];
  assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, { ...track, sections: overlapping }))), /overlap/);
  const duplicates = sections.map(section => ({ ...section, id: 'same' }));
  assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, { ...track, sections: duplicates }))), /Duplicate/);
  assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, { ...track, sections: [] }))), /outside/);
});

test('score import into a track with explicit sections reconciles new notes before saving', () => {
  const { project, track, sections } = fixture();
  const explicit = replaceTrack(project, { ...track, sections });
  const part = { name: 'Melody', notes: [makeNote(75, 0, PPQ)], percussion: false, duration: PPQ };
  const placement = importParts(explicit, [{ part, instrument: track.instrument, trackId: track.id }], 20 * PPQ);

  assert.equal(placement.project.tracks[0].sections.length, 3);
  assert.equal(placement.project.tracks[0].notes.at(-1).start, 20 * PPQ);
  assert.deepEqual(parseProject(JSON.stringify(placement.project)), placement.project);
});

test('section bounds handle minimum duration and arrangement edges', () => {
  const { sections, end } = fixture();
  const tiny = sectionBounds(sections, sections[0].id, 'end', -100 * PPQ, end);
  assert.equal(tiny.duration, PPQ / 8);
  const last = sectionBounds(sections, sections[1].id, 'end', 100 * PPQ, end);
  assert.equal(sectionEnd(last), end);
});

test('A4 pagination preserves measure order, fits both paper dimensions and never mutates score data', () => {
  const notes = Array.from({ length: 160 }, (_, index) => makeNote(36 + index % 70, index * PPQ / 2, PPQ / 2));
  const score = buildScore(notes, PPQ * 4, 24);
  const before = JSON.stringify(score);
  const pages = paginateScore(score.measures, 'treble', 'C');
  const width = PAPER_WIDTH - PAPER_MARGIN * 2;
  const height = PAPER_HEIGHT - PAPER_MARGIN * 2 - PAPER_HEADER - PAPER_FOOTER;

  assert.ok(pages.length > 1);
  assert.ok(Math.abs(PAPER_HEIGHT / PAPER_WIDTH - 297 / 210) < .002);
  assert.deepEqual(pages.flatMap(page => page.systems.flatMap(system => system.measures.map(entry => entry.measure.index))), Array.from({ length: 24 }, (_, index) => index));

  pages.forEach((page, index) => {
    assert.equal(pageForMeasure(pages, page.firstMeasure), index);
    assert.equal(pageForMeasure(pages, page.lastMeasure), index);
    const pageHeight = page.systems.reduce((sum, system) => sum + system.height, 0) + (page.systems.length - 1) * SYSTEM_GAP;
    assert.ok(pageHeight <= height + .001);

    for (const system of page.systems) {
      const systemWidth = system.measures.reduce((sum, entry) => sum + entry.width, 0) + (system.measures.length - 1) * MEASURE_GAP;
      assert.ok(systemWidth <= width + .001);
    }
  });

  assert.equal(JSON.stringify(score), before);
});

test('dense measures use shared engraving dimensions and fit a page without clipping', () => {
  const notes = Array.from({ length: 32 }, (_, index) => makeNote(60 + index, index * PPQ / 8, PPQ / 8));
  const score = buildScore(notes, PPQ * 4, 1);
  const size = measureSize(score.measures[0], 'treble', 'C');
  const entry = paginateScore(score.measures, 'treble', 'C')[0].systems[0].measures[0];

  assert.ok(size.width > PAPER_WIDTH);
  assert.ok(entry.scale < 1);
  assert.ok(entry.width <= PAPER_WIDTH - PAPER_MARGIN * 2 + .001);
  assert.ok(Math.abs(entry.width - size.width * entry.scale) < .001);
});

test('compact score packs four empty bars per system and substantially more bars on a page', () => {
  const score = buildScore([], PPQ * 4, 32);
  const pages = paginateScore(score.measures, 'treble', 'C');
  const first = pages[0];

  assert.equal(first.systems[0].measures.length, 4);
  assert.ok(first.lastMeasure >= 23);
  assert.ok(first.systems.every(system => system.height < 130));
  assert.ok(first.systems.every(system => system.measures[0].scale <= .88));
});

test('compact engraving justifies sparse systems without enlarging staff glyphs', () => {
  const score = buildScore([makeNote(60, 0, PPQ)], PPQ * 4, 1);
  const system = paginateScore(score.measures, 'treble', 'C')[0].systems[0];
  const entry = system.measures[0];

  assert.ok(Math.abs(entry.width - (PAPER_WIDTH - PAPER_MARGIN * 2)) < .001);
  assert.equal(entry.scale, .88);
  assert.equal(entry.width, entry.engraving.width * entry.scale);
  assert.equal(system.height, entry.height);
  assert.ok(STAVE_Y >= 0 && ENGRAVING_HEIGHT >= 128 && ENGRAVING_HEIGHT < 180);
});

test('ledger-line room survives compact pagination, including high and low notes on one staff', () => {
  const score = buildScore([makeNote(108, 0, PPQ), makeNote(24, PPQ, PPQ)], PPQ * 4, 1);
  const entry = paginateScore(score.measures, 'treble', 'C')[0].systems[0].measures[0];

  assert.ok(entry.engraving.extraTop > 0);
  assert.ok(entry.engraving.extraBottom > 0);
  assert.equal(entry.height, (ENGRAVING_HEIGHT + entry.engraving.extraTop + entry.engraving.extraBottom) * entry.scale);
});

test('Ctrl-arrow shortcuts select workspaces without consuming normal text editing', () => {
  assert.equal(workspaceShortcut('ArrowLeft', true, false), 'arrangement');
  assert.equal(workspaceShortcut('ArrowRight', true, false), 'editor');
  assert.equal(workspaceShortcut('ArrowLeft', false, false), null);
  assert.equal(workspaceShortcut('ArrowRight', true, true), null);
});


test('measures in the same paper system align their staff despite different ledger-line heights', () => {
  const notes = [makeNote(96, 0, PPQ), makeNote(36, 4 * PPQ, PPQ)];
  const score = buildScore(notes, PPQ * 4, 2);
  const system = paginateScore(score.measures, 'treble', 'C')[0].systems[0];

  assert.equal(system.measures.length, 2);
  assert.equal(system.measures[0].engraving.extraTop, system.measures[1].engraving.extraTop);
  assert.equal(system.measures[0].engraving.extraBottom, system.measures[1].engraving.extraBottom);
  assert.equal(system.measures[0].height, system.measures[1].height);
  assert.equal(system.measures[0].engraving.firstInSystem, true);
  assert.equal(system.measures[1].engraving.lastInSystem, true);
});


test('dropping an empty sidebar instrument creates one named bar on its own track', () => {
  const project = createProject();
  const track = project.tracks[0];
  const measure = barTicks(project);
  const placed = placeInstrumentSection(track, [], undefined, measure, measure, songTicks(project));

  assert.equal(placed.sections.length, 1);
  assert.equal(placed.sections[0].name, track.name);
  assert.equal(placed.sections[0].start, measure);
  assert.equal(placed.sections[0].duration, measure);
  assert.deepEqual(placed.notes, []);
  assertValid(project, placed);
});

test('dropping a populated instrument copies the chosen section and preserves the original notes', () => {
  const { project, track, sections, end } = fixture();
  const placed = placeInstrumentSection(track, sections, sections[1].id, PPQ * 20, barTicks(project), end);
  const added = placed.sections.at(-1);
  const copied = placed.notes.at(-1);

  assert.equal(added.name, sections[1].name);
  assert.equal(added.start, PPQ * 20);
  assert.equal(added.duration, sections[1].duration);
  assert.equal(copied.start, PPQ * 21);
  assert.equal(copied.key, 67);
  assert.notEqual(copied.id, track.notes[2].id);
  assert.deepEqual(placed.notes.slice(0, 3), track.notes);
  assertValid(project, placed);
});

test('sidebar drop truncates the incoming section at the next section and preserves existing music', () => {
  const { project, track, sections, end } = fixture();
  const placed = placeInstrumentSection(track, sections, sections[0].id, PPQ * 8, barTicks(project), end);
  const added = placed.sections[1];

  assert.equal(added.duration, PPQ * 4);
  assert.deepEqual(placed.notes.slice(0, 3), track.notes);
  assert.deepEqual(placed.notes.slice(3).map(note => [note.key, note.start, note.duration]), [
    [60, PPQ * 9, PPQ], [64, PPQ * 11, PPQ]
  ]);
  assertValid(project, placed);
  assert.throws(() => placeInstrumentSection(track, sections, undefined, PPQ, barTicks(project), end), /empty/);
});

test('sidebar copies below the minimum duration do not create an empty populated section', () => {
  const project = createProject();
  const track = project.tracks[0];
  const measure = barTicks(project);
  track.notes = [makeNote(60, 0, PPQ / 8 - 1)];
  const sections = sectionsForTrack(track, measure, songTicks(project));

  assert.throws(() => placeInstrumentSection(track, sections, undefined, measure, measure, songTicks(project)), /room/);
});

test('deleting multiple selected sections removes only their contained notes', () => {
  const { project, track, sections, end } = fixture();
  const added = addSection(track, sections, PPQ * 8, PPQ * 4, end);
  const ids = new Set([added.sections[0].id, added.sections[1].id]);
  const removed = removeSections(added, added.sections, ids);

  assert.deepEqual(removed.sections, [sections[1]]);
  assert.deepEqual(removed.notes, [track.notes[2]]);
  assertValid(project, removed);
});


test('empty instrument placement uses its explicitly requested editor length and respects the next boundary', () => {
  const project = createProject();
  project.bars = 16;
  const track = project.tracks[0];
  const measure = barTicks(project);
  track.editorBars = 5;

  const placed = placeInstrumentSection(track, [], undefined, measure, measure, songTicks(project));

  assert.equal(placed.sections[0].duration, 5 * measure);
  assert.equal(placed.editorBars, 5);
  assertValid(project, placed);
});

test('arrangement keyboard shortcuts are unmodified and do not interfere with typing or copy', () => {
  assert.equal(arrangementShortcut('Delete', false, false), 'remove');
  assert.equal(arrangementShortcut('Backspace', false, false), 'remove');
  assert.equal(arrangementShortcut('c', false, false), 'split');
  assert.equal(arrangementShortcut('C', false, false), 'split');
  assert.equal(arrangementShortcut('Escape', false, false), 'clear');
  assert.equal(arrangementShortcut('c', true, false), null);
  assert.equal(arrangementShortcut('Backspace', false, true), null);
  assert.equal(arrangementShortcut('c', false, true), null);
  assert.equal(arrangementShortcut('Delete', false, true), null);
  assert.equal(arrangementShortcut('z', false, false), null);
});

test('section clipboard snapshots notes and pastes independent copies with a single new section', () => {
  const { captureSection, pasteSection } = require(path.join(build, 'core/arrangement.js'));
  const { project, track, sections, end } = fixture();
  const copy = captureSection(track, sections[0]);
  const original = JSON.stringify(copy);
  const changed = { ...track, notes: track.notes.map(note => ({ ...note, velocity: 37 })) };
  const pasted = pasteSection(changed, sections, copy, PPQ * 16, end);
  assert.equal(JSON.stringify(copy), original);
  assert.deepEqual(pasted.notes.slice(0, 3), changed.notes);
  assert.deepEqual(pasted.notes.slice(3).map(note => note.start), [PPQ * 17, PPQ * 19]);
  assert.deepEqual(pasted.notes.slice(3).map(note => note.velocity), copy.notes.map(note => note.velocity));
  assert.equal(new Set(pasted.notes.map(note => note.id)).size, pasted.notes.length);
  assert.equal(pasted.sections.length, 3);
  assertValid(project, pasted);
  assert.throws(() => pasteSection(track, sections, copy, PPQ, end), /empty area/);
  assert.throws(() => pasteSection({ ...track, id: 'other' }, sections, copy, PPQ * 16, end), /original instrument/);
});

test('section clipboard respects the existing minimum copy duration and leaves originals untouched', () => {
  const { captureSection, pasteSection } = require(path.join(build, 'core/arrangement.js'));
  const { project, track, sections, end } = fixture();
  track.notes.push(makeNote(71, 2 * PPQ, 30));
  const before = JSON.stringify(track.notes);
  const copy = captureSection(track, sections[0]);
  const pasted = pasteSection(track, sections, copy, PPQ * 16, end);
  assert.equal(JSON.stringify(track.notes), before);
  assert.equal(pasted.notes.filter(note => note.key === 71).length, 1);
  assertValid(project, pasted);
});
