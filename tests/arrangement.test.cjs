const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { PPQ, MAX_PROJECT_TICKS, barTicks, songTicks, createProject, makeNote, parseProject } = require(path.join(build, 'core/project.js'));
const {
  sectionsForTrack, sectionEntries, sectionEnd, sectionBounds, editSection,
  addSection, renameSection, removeSection, splitSection, reconcileSections,
  placeInstrumentSection, removeSections, captureSection, pasteSection,
  continuationSourceStart, canContinueInstrument
} = require(path.join(build, 'core/arrangement.js'));
const { arrangedNotes, renderTrackSections } = require(path.join(build, 'core/arrangement-render.js'));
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

test('implicit sections keep leading rests and end at their actual last note without modifying the source', () => {
  const { project, track, sections } = fixture();
  const before = JSON.stringify(project);
  assert.deepEqual(sections.map(section => [section.start, section.sourceStart, section.duration]), [[0, 0, 5 * PPQ], [12 * PPQ, 12 * PPQ, 2 * PPQ]]);
  assert.deepEqual(sectionEntries(track, sections).map(entry => entry.members.length), [2, 1]);
  assert.equal(track.sections, undefined);
  assert.equal(JSON.stringify(project), before);
});

test('moving a section moves its playback window while preserving every source note', () => {
  const { project, track, sections, end } = fixture();
  const moved = editSection(track, sections, sections[0].id, 'move', 2 * PPQ, end);
  assert.equal(moved.sections[0].start, 2 * PPQ);
  assert.equal(moved.sections[0].sourceStart, 0);
  assert.equal(moved.notes, track.notes);
  assert.deepEqual(arrangedNotes(moved).map(note => note.start), [3 * PPQ, 5 * PPQ, 13 * PPQ]);
  assert.equal(buildPlan(replaceTrack(project, moved)).events.find(event => event.on && event.key === 60).time, 1.5);
  assertValid(project, moved);
});

test('moving across another section uses the nearest available gap, never overwriting music', () => {
  const { project, track, sections, end } = fixture();
  const moved = editSection(track, sections, sections[0].id, 'move', 16 * PPQ, end);
  assert.equal(moved.sections[0].id, sections[1].id);
  assert.equal(moved.sections[1].start, 16 * PPQ);
  assert.equal(moved.notes, track.notes);
  assertValid(project, moved);
});

test('right trim hides source notes and extending the window reveals their complete durations again', () => {
  const { project, track, sections, end } = fixture();
  const cropped = editSection(track, sections, sections[0].id, 'end', -PPQ, end);
  assert.equal(cropped.sections[0].duration, 4 * PPQ);
  assert.equal(cropped.notes, track.notes);
  assert.equal(arrangedNotes(cropped)[1].duration, PPQ);
  const smaller = editSection(cropped, cropped.sections, sections[0].id, 'end', -2 * PPQ, end);
  assert.deepEqual(arrangedNotes(smaller).map(note => note.key), [60, 67]);
  const revealed = editSection(smaller, smaller.sections, sections[0].id, 'end', 3 * PPQ, end);
  assert.deepEqual(arrangedNotes(revealed), track.notes);
  assertValid(project, cropped);
  assertValid(project, revealed);
});

test('left trim advances source offset and preserves the audible intersection of a sustained note', () => {
  const { project, track, sections, end } = fixture();
  const cropped = editSection(track, sections, sections[0].id, 'start', PPQ * 4, end);
  assert.equal(cropped.sections[0].start, PPQ * 4);
  assert.equal(cropped.sections[0].sourceStart, PPQ * 4);
  assert.equal(cropped.notes, track.notes);
  assert.deepEqual(arrangedNotes(cropped).map(note => [note.key, note.start, note.duration]), [[64, 4 * PPQ, PPQ], [67, 13 * PPQ, PPQ]]);
  const restored = editSection(cropped, cropped.sections, sections[0].id, 'start', -4 * PPQ, end);
  assert.deepEqual(arrangedNotes(restored), track.notes);
  assertValid(project, cropped);
});

test('left extension never requests negative source time after a section has moved', () => {
  const { track, sections, end } = fixture();
  const moved = editSection(track, sections, sections[0].id, 'move', 3 * PPQ, end);
  const bounds = sectionBounds(moved.sections, sections[0].id, 'start', -10 * PPQ, end);
  assert.equal(bounds.start, 3 * PPQ);
  assert.equal(bounds.sourceStart, 0);
});

test('extending a section stops at the next section and at the source timeline limit', () => {
  const { project, track, sections, end } = fixture();
  const extended = editSection(track, sections, sections[0].id, 'end', PPQ * 20, end);
  assert.equal(sectionEnd(extended.sections[0]), sections[1].start);
  assert.equal(extended.notes, track.notes);
  assertValid(project, extended);
  const edge = [{ id: 'edge', name: 'Edge', start: 0, sourceStart: MAX_PROJECT_TICKS - PPQ, duration: PPQ }];
  assert.equal(sectionBounds(edge, 'edge', 'end', PPQ, 4 * PPQ).duration, PPQ);
});

test('add, rename and delete alter arrangement placement without deleting any source notes', () => {
  const { project, track, sections, end } = fixture();
  const added = addSection(track, sections, 8 * PPQ, 4 * PPQ, end);
  const named = renameSection(added, added.sections, added.sections[1].id, 'Bridge');
  assert.equal(named.sections[1].name, 'Bridge');
  assert.equal(named.notes, track.notes);
  assert.throws(() => addSection(track, sections, PPQ, PPQ, end), /empty/);
  const removed = removeSection(named, named.sections, sections[0].id);
  assert.equal(removed.notes, track.notes);
  assert.deepEqual(arrangedNotes(removed).map(note => note.key), [67]);
  assertValid(project, removed);
});

test('splitting through a sustained note leaves a single playback attack and preserves source automation', () => {
  const { project, track, sections } = fixture();
  track.automation = [
    { parameter: 'pan', tick: 0, value: -50, curve: 'step' },
    { parameter: 'pan', tick: 5 * PPQ, value: 50, curve: 'smooth' }
  ];
  const before = buildPlan(replaceTrack(project, { ...track, sections }));
  const split = splitSection(track, sections, sections[0].id, 4 * PPQ);
  assert.equal(split.sections.length, 3);
  assert.equal(split.sections[1].sourceStart, 4 * PPQ);
  assert.equal(split.notes, track.notes);
  assert.equal(renderTrackSections(split).length, 1);
  assert.deepEqual(buildPlan(replaceTrack(project, split)).events, before.events);
  assert.equal(buildPlan(replaceTrack(project, split)).events.filter(event => event.on && event.key === 64).length, 1);
  assert.equal(reconcileSections(split), split);
  assertValid(project, split);
});

test('split sections inherit independent copies of local sound and automation settings', () => {
  const { track, sections } = fixture();
  sections[0].sound = structuredClone(track.sound);
  sections[0].sound.pan = -35;
  sections[0].automation = [{ parameter: 'pitch', tick: 0, value: 1, curve: 'step' }];
  const split = splitSection(track, sections, sections[0].id, 2 * PPQ);
  assert.deepEqual(split.sections[0].sound, split.sections[1].sound);
  assert.notEqual(split.sections[0].sound, split.sections[1].sound);
  assert.notEqual(split.sections[0].automation, split.sections[1].automation);
  const changed = { ...split, sections: split.sections.map((section, index) => index === 1 ? { ...section, sound: { ...section.sound, pan: 40 } } : section) };
  assert.equal(changed.sections[0].sound.pan, -35);
  assert.equal(track.sound.pan, 0);
  assert.equal(renderTrackSections(changed).length, 3);
});

test('editing source notes does not merge splits, expand crops or restore deleted placements', () => {
  const { project, track, sections } = fixture();
  const split = splitSection(track, sections, sections[0].id, 2 * PPQ);
  const outside = makeNote(71, 20 * PPQ, PPQ);
  const crossing = makeNote(72, PPQ, 2 * PPQ);
  const edited = { ...split, notes: [...split.notes, outside, crossing] };
  const updated = reconcileSections(edited);
  assert.equal(updated, edited);
  assert.equal(updated.sections.length, 3);
  assert.equal(arrangedNotes(updated).some(note => note.id === outside.id), false);
  assert.equal(arrangedNotes(updated).filter(note => note.id === crossing.id).length, 1);
  const unplaced = { ...track, sections: [] };
  assert.deepEqual(arrangedNotes(unplaced), []);
  assert.equal(unplaced.notes, track.notes);
  assertValid(project, updated);
  assertValid(project, unplaced);
});

test('project validator rejects overlapping placements and duplicate IDs but permits hidden source notes', () => {
  const { project, track, sections } = fixture();
  assertValid(project, { ...track, sections });
  const overlapping = [...sections, { ...sections[0], id: 'overlapping' }];
  assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, { ...track, sections: overlapping }))), /overlap/);
  const duplicates = sections.map(section => ({ ...section, id: 'same' }));
  assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, { ...track, sections: duplicates }))), /Duplicate/);
  assertValid(project, { ...track, sections: [] });
  for (const sourceStart of [-1, MAX_PROJECT_TICKS, .5]) {
    assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, { ...track, sections: [{ ...sections[0], sourceStart }] }))));
  }
});

test('score import into an explicit arrangement edits source without silently enlarging placements', () => {
  const { project, track, sections } = fixture();
  const explicit = replaceTrack(project, { ...track, sections });
  const part = { name: 'Melody', notes: [makeNote(75, 0, PPQ)], percussion: false, duration: PPQ };
  const placement = importParts(explicit, [{ part, instrument: track.instrument, trackId: track.id }], 20 * PPQ);
  assert.equal(placement.project.tracks[0].sections.length, 2);
  assert.equal(placement.project.tracks[0].notes.at(-1).start, 20 * PPQ);
  assert.deepEqual(parseProject(JSON.stringify(placement.project)), placement.project);
});

test('section bounds handle minimum duration and arrangement edges', () => {
  const { sections, end } = fixture();
  assert.equal(sectionBounds(sections, sections[0].id, 'end', -100 * PPQ, end).duration, PPQ / 8);
  assert.equal(sectionEnd(sectionBounds(sections, sections[1].id, 'end', 100 * PPQ, end)), end);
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



test('dropping an empty instrument creates one named source window and respects its requested editor length', () => {
  const project = createProject();
  project.bars = 16;
  const track = project.tracks[0];
  const measure = barTicks(project);
  const placed = placeInstrumentSection(track, [], undefined, measure, measure, songTicks(project));
  assert.equal(placed.sections[0].name, track.name);
  assert.equal(placed.sections[0].start, measure);
  assert.equal(placed.sections[0].sourceStart, 0);
  assert.equal(placed.sections[0].duration, measure);
  assert.equal(placed.notes, track.notes);
  track.editorBars = 5;
  const longer = placeInstrumentSection(track, [], undefined, measure, measure, songTicks(project));
  assert.equal(longer.sections[0].duration, 5 * measure);
  assert.equal(longer.editorBars, 5);
  assertValid(project, longer);
});

test('Start from beginning reuses the full source up to its last note without duplicating source data', () => {
  const { project, track, sections, end } = fixture();
  const placed = placeInstrumentSection(track, sections, sections[1].id, PPQ * 16, barTicks(project), end, 'restart');
  const added = placed.sections.at(-1);
  assert.equal(added.start, PPQ * 16);
  assert.equal(added.sourceStart, 0);
  assert.equal(added.duration, 14 * PPQ);
  assert.equal(placed.notes, track.notes);
  const members = sectionEntries(placed, [added])[0].members;
  assert.deepEqual(members.map(note => [note.key, note.start, note.duration]), [[60, 17 * PPQ, PPQ], [64, 19 * PPQ, 2 * PPQ], [67, 29 * PPQ, PPQ]]);
  assertValid(project, placed);
});

test('sidebar placement trims only the playback window at the next section', () => {
  const { project, track, sections, end } = fixture();
  const placed = placeInstrumentSection(track, sections, undefined, PPQ * 8, barTicks(project), end);
  const added = placed.sections[1];
  assert.equal(added.duration, PPQ * 4);
  assert.equal(placed.notes, track.notes);
  assert.deepEqual(sectionEntries(placed, [added])[0].members.map(note => [note.key, note.start, note.duration]), [[60, PPQ * 9, PPQ], [64, PPQ * 11, PPQ]]);
  assertValid(project, placed);
  assert.throws(() => placeInstrumentSection(track, sections, undefined, PPQ, barTicks(project), end), /empty/);
});

test('reusing a short imported note preserves its exact duration below the note-copy threshold', () => {
  const project = createProject();
  const track = project.tracks[0];
  const measure = barTicks(project);
  track.notes = [makeNote(60, 0, 30)];
  const sections = sectionsForTrack(track, measure, songTicks(project));
  const placed = placeInstrumentSection(track, sections, undefined, measure, measure, songTicks(project));
  assert.equal(placed.sections[1].duration, 30);
  assert.equal(arrangedNotes(placed)[1].duration, 30);
  assert.equal(placed.notes, track.notes);
  assertValid(project, placed);
});

test('Continue resumes after the preceding source window and can start within a sustaining note', () => {
  const { project, track, sections, end } = fixture();
  const trimmed = [{ ...sections[0], duration: 4 * PPQ }];
  assert.equal(continuationSourceStart(trimmed, 8 * PPQ), 4 * PPQ);
  assert.equal(canContinueInstrument(track, trimmed, 8 * PPQ), true);
  const placed = placeInstrumentSection(track, trimmed, undefined, 8 * PPQ, barTicks(project), end, 'continue');
  const added = placed.sections[1];
  assert.equal(added.sourceStart, 4 * PPQ);
  assert.equal(added.duration, 10 * PPQ);
  assert.deepEqual(sectionEntries(placed, [added])[0].members.map(note => [note.key, note.start, note.duration]), [[64, 8 * PPQ, PPQ], [67, 17 * PPQ, PPQ]]);
  assert.equal(placed.notes, track.notes);
  assertValid(project, placed);
  assert.equal(canContinueInstrument(track, placed.sections, 20 * PPQ), false);
  assert.throws(() => placeInstrumentSection(track, placed.sections, undefined, 20 * PPQ, barTicks(project), end, 'continue'), /remaining/);
  assert.throws(() => placeInstrumentSection(track, [], undefined, 0, barTicks(project), end, 'continue'), /earlier/);
});

test('deleting selected sections keeps source notes available for later placement', () => {
  const { project, track, sections, end } = fixture();
  const added = addSection(track, sections, PPQ * 8, PPQ * 4, end);
  const ids = new Set([added.sections[0].id, added.sections[1].id]);
  const removed = removeSections(added, added.sections, ids);
  assert.deepEqual(removed.sections, [sections[1]]);
  assert.equal(removed.notes, track.notes);
  assert.deepEqual(arrangedNotes(removed).map(note => note.id), [track.notes[2].id]);
  assertValid(project, removed);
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

test('section clipboard snapshots local settings and reuses the source window in its original instrument', () => {
  const { project, track, sections, end } = fixture();
  sections[0].sound = { ...structuredClone(track.sound), pan: -20 };
  const copy = captureSection(track, sections[0]);
  const original = JSON.stringify(copy);
  const changed = { ...track, notes: track.notes.map(note => ({ ...note, velocity: 37 })) };
  const pasted = pasteSection(changed, sections, copy, PPQ * 16, end);
  assert.equal(JSON.stringify(copy), original);
  assert.equal(pasted.notes, changed.notes);
  assert.equal(pasted.sections.length, 3);
  assert.equal(pasted.sections[2].sourceStart, copy.sourceStart);
  assert.deepEqual(pasted.sections[2].sound, copy.sound);
  assert.notEqual(pasted.sections[2].sound, copy.sound);
  assert.deepEqual(sectionEntries(pasted, [pasted.sections[2]])[0].members.map(note => note.start), [PPQ * 17, PPQ * 19]);
  assert.ok(sectionEntries(pasted, [pasted.sections[2]])[0].members.every(note => note.velocity === 37));
  assertValid(project, pasted);
  assert.throws(() => pasteSection(track, sections, copy, PPQ, end), /empty area/);
  assert.throws(() => pasteSection({ ...track, id: 'other' }, sections, copy, PPQ * 16, end), /original instrument/);
});

test('rendered section automation chases the source value and remains inside the arranged window', () => {
  const { track } = fixture();
  track.automation = [
    { parameter: 'pan', tick: 0, value: -100, curve: 'step' },
    { parameter: 'pan', tick: 8 * PPQ, value: 100, curve: 'linear' }
  ];
  track.sections = [{ id: 'excerpt', name: 'Excerpt', start: 16 * PPQ, sourceStart: 2 * PPQ, duration: 2 * PPQ }];
  const [run] = renderTrackSections(track);
  assert.equal(run.sourceTrackId, track.id);
  assert.deepEqual(run.sectionIds, ['excerpt']);
  assert.equal(run.start, 16 * PPQ);
  assert.equal(run.end, 18 * PPQ);
  assert.equal(run.track.automation[0].tick, 16 * PPQ);
  assert.equal(run.track.automation[0].value, -50);
  assert.ok(run.track.automation.every(point => point.tick >= run.start && point.tick < run.end));
  assert.equal(run.track.notes[0].start, 17 * PPQ);
  assert.equal(run.track.notes[0].duration, PPQ);
});

test('an empty local automation override suppresses source automation for only that section', () => {
  const { track, sections } = fixture();
  track.automation = [{ parameter: 'pitch', tick: 0, value: 2, curve: 'step' }];
  track.sections = [{ ...sections[0], automation: [] }, sections[1]];
  const runs = renderTrackSections(track);
  assert.equal(runs[0].track.automation, undefined);
  assert.equal(runs[1].track.automation[0].parameter, 'pitch');
  assert.deepEqual(track.automation, [{ parameter: 'pitch', tick: 0, value: 2, curve: 'step' }]);
});

test('native v1 projects migrate legacy section positions without changing their audible notes', () => {
  const { project, track } = fixture();
  const legacy = {
    ...project,
    version: 1,
    tracks: [{ ...track, sections: [
      { id: 'legacy-first', name: 'Intro', start: 0, duration: 8 * PPQ },
      { id: 'legacy-last', name: 'Outro', start: 12 * PPQ, duration: 4 * PPQ }
    ] }]
  };
  const original = JSON.stringify(legacy);
  const migrated = parseProject(original);
  assert.equal(migrated.version, 2);
  assert.deepEqual(migrated.tracks[0].sections.map(section => section.sourceStart), [0, 12 * PPQ]);
  assert.deepEqual(arrangedNotes(migrated.tracks[0]), track.notes);
  assert.deepEqual(migrated.tracks[0].sound, track.sound);
  assert.equal(JSON.stringify(legacy), original);
  assert.deepEqual(parseProject(JSON.stringify(migrated)), migrated);
});

test('v2 native files retain hidden source, local section sound and source-time automation through repeated loads', () => {
  const project = createProject();
  const track = project.tracks[0];
  const sourceStart = 20 * PPQ;
  track.notes = [makeNote(60, sourceStart + PPQ, 2 * PPQ)];
  track.automation = [{ parameter: 'pan', tick: sourceStart + PPQ, value: -50, curve: 'step' }];
  track.sections = [{
    id: 'excerpt', name: 'Source excerpt', start: 0, sourceStart, duration: 4 * PPQ,
    sound: { ...structuredClone(track.sound), pitch: 3, volume: 43 },
    automation: [
      { parameter: 'pitch', tick: sourceStart, value: 0, curve: 'step' },
      { parameter: 'pitch', tick: sourceStart + 2 * PPQ, value: 3, curve: 'smooth', phase: [0.2, 0.8] }
    ]
  }];
  const roundTrip = parseProject(JSON.stringify(project));
  assert.deepEqual(roundTrip, project);
  assert.deepEqual(parseProject(JSON.stringify(roundTrip)), project);
  assert.deepEqual(arrangedNotes(roundTrip.tracks[0]).map(note => [note.key, note.start, note.duration]), [[60, PPQ, 2 * PPQ]]);
  assert.equal(renderTrackSections(roundTrip.tracks[0])[0].soundOverride, true);
  assert.throws(() => parseProject(JSON.stringify({ ...project, version: 1 })));
  assert.throws(() => parseProject(JSON.stringify({ ...project, version: 3 })), /version/i);
});

test('explicit and inherited equal sound settings remain distinct for later instrument fader changes', () => {
  const { track } = fixture();
  track.notes = [makeNote(60, 0, 4 * PPQ)];
  track.sections = [
    { id: 'inherited', name: 'Inherited', start: 0, sourceStart: 0, duration: 2 * PPQ },
    { id: 'local', name: 'Local', start: 2 * PPQ, sourceStart: 2 * PPQ, duration: 2 * PPQ, sound: structuredClone(track.sound) }
  ];
  const runs = renderTrackSections(track);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.map(run => run.soundOverride), [false, true]);
  const changed = { ...track, sound: { ...track.sound, volume: 0 } };
  assert.deepEqual(renderTrackSections(changed).map(run => run.track.sound.volume), [0, track.sound.volume]);
});

test('native section source windows and local controls are validated independently from arranged positions', () => {
  const { project, track, sections } = fixture();
  const base = { ...track, sections: [{ ...sections[0], sound: structuredClone(track.sound), automation: [] }] };
  for (const changes of [{ sourceStart: -1 }, { sourceStart: MAX_PROJECT_TICKS }, { duration: .5 }, { start: songTicks(project) }]) {
    const invalid = { ...base, sections: [{ ...base.sections[0], ...changes }] };
    assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, invalid))));
  }
  const badSound = { ...base, sections: [{ ...base.sections[0], sound: { ...base.sound, volume: 101 } }] };
  assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, badSound))));
  const badAutomation = { ...base, sections: [{ ...base.sections[0], automation: [{ parameter: 'pitch', tick: MAX_PROJECT_TICKS, value: 0, curve: 'step' }] }] };
  assert.throws(() => parseProject(JSON.stringify(replaceTrack(project, badAutomation))));
});

test('repeated section expansion is bounded before a playback plan can allocate unbounded events', () => {
  const { track } = fixture();
  track.notes = Array.from({ length: 100 }, (_, index) => makeNote(20 + index, 0, 1));
  track.sections = Array.from({ length: 2001 }, (_, index) => ({
    id: `repeat-${index}`, name: 'Repeat', start: index * 2, sourceStart: 0, duration: 1
  }));
  assert.throws(() => renderTrackSections(track), /Arranged note limit/);
});

test('many disjoint sections with identical sound reuse a playback lane and keep source gaps silent', () => {
  const project = createProject();
  project.bars = 300;
  const track = project.tracks[0];
  track.notes = [makeNote(60, 0, PPQ), makeNote(67, 2 * PPQ, PPQ)];
  track.sections = Array.from({ length: 300 }, (_, index) => ({
    id: `passage-${index}`, name: 'Passage', start: index * 4 * PPQ, sourceStart: 0, duration: PPQ
  }));
  const runs = renderTrackSections(track);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].sectionIds.length, 300);
  assert.equal(runs[0].track.notes.length, 300);
  assert.equal(runs[0].track.notes.some(note => note.key === 67), false);
  const plan = buildPlan(project);
  assert.equal(plan.lanes.length, 1);
  assert.equal(plan.events.filter(event => event.on).length, 300);
  assert.equal(new Set(arrangedNotes(track).map(note => note.id)).size, 300);
});

test('coalesced repeated source windows chase controller values without a ramp across the gap', () => {
  const project = createProject();
  const track = project.tracks[0];
  track.notes = [makeNote(60, 0, 4 * PPQ)];
  track.automation = [
    { parameter: 'pan', tick: 0, value: -100, curve: 'step' },
    { parameter: 'pan', tick: 4 * PPQ, value: 100, curve: 'linear' }
  ];
  track.sections = [
    { id: 'early', name: 'Early', start: 0, sourceStart: PPQ, duration: PPQ },
    { id: 'late', name: 'Late', start: 8 * PPQ, sourceStart: 0, duration: PPQ }
  ];
  const [run] = renderTrackSections(track);
  assert.equal(run.sectionIds.length, 2);
  const secondStart = run.track.automation.find(point => point.tick === 8 * PPQ);
  assert.deepEqual(secondStart, { parameter: 'pan', tick: 8 * PPQ, value: -100, curve: 'step' });
  const controls = buildPlan(project).events.filter(event => event.control);
  assert.equal(controls.some(event => event.time > .5 && event.time < 4), false);
  assert.equal(controls.find(event => event.time === 4).control.value, -100);
});

test('export window mode retains mixer reset points when a sound returns after a different section', () => {
  const { track } = fixture();
  track.notes = [makeNote(60, 0, PPQ)];
  track.sections = [
    { id: 'a', name: 'A', start: 0, sourceStart: 0, duration: PPQ },
    { id: 'b', name: 'B', start: 2 * PPQ, sourceStart: 0, duration: PPQ, sound: { ...structuredClone(track.sound), pan: 40 } },
    { id: 'c', name: 'C', start: 4 * PPQ, sourceStart: 0, duration: PPQ }
  ];
  assert.equal(renderTrackSections(track).length, 2);
  assert.deepEqual(renderTrackSections(track, false).map(run => [run.start, run.track.sound.pan]), [[0, 0], [2 * PPQ, 40], [4 * PPQ, 0]]);
});

test('section thumbnails sample long phrases while retaining an exact note count and both phrase ends', () => {
  const { track } = fixture();
  track.notes = Array.from({ length: 1000 }, (_, index) => makeNote(36 + index % 60, index * 2, 1));
  const section = { id: 'preview', name: 'Preview', start: 4 * PPQ, sourceStart: 0, duration: 2000 };
  const [entry] = sectionEntries(track, [section]);
  assert.equal(entry.noteCount, 1000);
  assert.equal(entry.members.length, 64);
  assert.equal(entry.members[0].start, 4 * PPQ);
  assert.equal(entry.members.at(-1).start, 4 * PPQ + 1998);
  assert.equal(new Set(entry.members.map(note => note.id)).size, entry.members.length);
  assert.equal(track.notes.length, 1000);
});

test('thumbnail counts include sustaining notes and exclude notes that only touch the window edge', () => {
  const { track } = fixture();
  track.notes = [
    makeNote(60, 0, 1000), makeNote(61, 100, 100),
    makeNote(62, 200, 1), makeNote(63, 250, 1),
    makeNote(64, 300, 100), makeNote(65, 500, 100)
  ];
  const section = { id: 'excerpt', name: 'Excerpt', start: 8 * PPQ, sourceStart: 200, duration: 100 };
  const [entry] = sectionEntries(track, [section], 3);
  assert.equal(entry.noteCount, 3);
  assert.deepEqual(entry.members.map(note => [note.key, note.start, note.duration]), [
    [60, 8 * PPQ, 100], [62, 8 * PPQ, 1], [63, 8 * PPQ + 50, 1]
  ]);
  const [hidden] = sectionEntries(track, [section], 0);
  assert.equal(hidden.noteCount, 3);
  assert.deepEqual(hidden.members, []);
});

test('maximum source and section counts stay within the thumbnail budget without expanding repeated notes', () => {
  const { MAX_ARRANGEMENT_PREVIEW_NOTES } = require(path.join(build, 'core/arrangement.js'));
  const { track } = fixture();
  track.notes = Array.from({ length: 20000 }, (_, index) => makeNote(24 + index % 80, 0, 2));
  const source = track.notes;
  const sections = Array.from({ length: 20000 }, (_, index) => ({
    id: `preview-${index}`, name: 'Preview', start: index, sourceStart: 0, duration: 1
  }));
  const entries = sectionEntries(track, sections);
  assert.equal(entries.length, 20000);
  assert.ok(entries.every(entry => entry.noteCount === 20000));
  assert.ok(entries.reduce((count, entry) => count + entry.members.length, 0) <= MAX_ARRANGEMENT_PREVIEW_NOTES);
  assert.ok(entries.every(entry => entry.members.length === 1 && entry.members[0].start === entry.section.start && entry.members[0].duration === 1));
  assert.equal(track.notes, source);
  assert.equal(track.notes[0].duration, 2);
});
