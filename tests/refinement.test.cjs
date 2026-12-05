const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const build = process.env.STUDIO_TEST_BUILD;
const { WorkspaceViews, restoredScroll } = require(path.join(build, 'ui/workspace-views.js'));
const { notesInView } = require(path.join(build, 'core/timeline.js'));
const { saveLocal, loadLocal } = require(path.join(build, 'storage/projects.js'));
const { createProject } = require(path.join(build, 'core/project.js'));
const read = file => readFileSync(path.resolve(__dirname, '..', file), 'utf8');

test('workspace memory keeps each track and notation mode independent and never writes into the project', () => {
  const views = new WorkspaceViews();
  const grid = views.get('grid:piano', 125);
  grid.position = { left: 12000, top: 460, scale: .125 };
  grid.following = false;
  const score = views.get('score:piano', 75);
  score.page = 22;
  const violin = views.get('grid:violin', 100);
  violin.position = { left: 300, top: 600, scale: .1 };
  assert.equal(views.get('grid:piano', 400), grid);
  assert.equal(grid.zoom, 125);
  assert.equal(score.page, 22);
  assert.notDeepEqual(grid.position, violin.position);
  assert.equal(new WorkspaceViews().get('grid:piano').position, undefined);
});

test('opening a section or rewinding clears remembered positions but preserves the independent zooms', () => {
  const views = new WorkspaceViews();
  const grid = views.get('grid:violin', 150);
  const score = views.get('score:violin', 75);
  grid.position = { left: 500, top: 230, scale: .15 };
  grid.following = false;
  score.page = 5;
  views.forgetPosition('grid:violin');
  assert.equal(grid.position, undefined);
  assert.equal(grid.following, undefined);
  assert.equal(grid.zoom, 150);
  assert.equal(score.page, 5);
  views.rewind();
  assert.equal(score.page, undefined);
  assert.equal(score.zoom, 75);
});

test('restoring a linear grid rescales the horizontal musical position only; paper rescales both axes', () => {
  const position = { left: 3000, top: 400, scale: .125 };
  assert.deepEqual(restoredScroll(position, .25, false), { left: 6000, top: 400 });
  assert.deepEqual(restoredScroll(position, .25, true), { left: 6000, top: 800 });
  assert.deepEqual(restoredScroll(position, 0, true), { left: 3000, top: 400 });
});

test('windowed painting retains sustaining notes and exact source objects without touching offscreen notes', () => {
  const notes = [{ id: 'early', start: 0, duration: 10 },
    { id: 'sustain', start: 10, duration: 1000 },
    { id: 'inside', start: 300, duration: 10 },
    { id: 'edge', start: 500, duration: 10 },
    { id: 'late', start: 4000, duration: 100 }];
  const visible = notesInView(notes, 100, 500);
  assert.deepEqual(visible.map(note => note.id), ['sustain', 'inside']);
  assert.equal(visible[0], notes[1]);
  assert.equal(notes.length, 5);
  assert.deepEqual(notesInView(notes, 9000, 10000), []);
});

test('a 20,000-note long score yields a small visible time slice while retaining every original note', () => {
  const notes = Array.from({ length: 20000 }, (_, index) => ({ id: index, start: index * 480, duration: 240 }));
  const view = notesInView(notes, 1000 * 480, 1020 * 480);
  assert.equal(view.length, 20);
  assert.equal(view[0].id, 1000);
  assert.equal(notes.length, 20000);
});

test('local project storage failure propagates instead of falsely reporting a successful save', () => {
  const previous = global.localStorage;
  const values = new Map();
  let fail = false;
  global.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => {
      if (fail) throw new DOMException('quota exceeded', 'QuotaExceededError');
      values.set(key, value);
    }
  };
  try {
    const project = createProject();
    saveLocal(project);
    assert.equal(loadLocal().name, project.name);
    fail = true;
    assert.throws(() => saveLocal({ ...project, name: 'unsaved' }), /quota exceeded/);
    assert.equal(loadLocal().name, project.name);
  } finally {
    if (previous === undefined) delete global.localStorage;
    else global.localStorage = previous;
  }
});

test('refinements keep the instrument minimap, preserve all edit targets and use session-only view memory', () => {
  const arrangement = read('src/components/ArrangementEditor.svelte');
  const grid = read('src/editors/GridEditor.svelte');
  const app = read('src/App.svelte');
  assert.ok(!arrangement.includes('<TimelineOverview'));
  assert.ok(arrangement.includes('onclick={fit}'));
  assert.ok(grid.includes('<TimelineOverview'));
  assert.ok(grid.includes('{#each visibleNotes as note (note.id)}'));
  assert.ok(grid.includes('track.notes.filter(note => !selectedIds.has(note.id))'));
  assert.ok(app.includes('{#key gridView}') && app.includes('memory={gridView}'));
  assert.ok(app.includes('views = new WorkspaceViews()'));
  assert.ok(app.includes('autosaveStatus = \'failed\''));
});

test('panic retains the marker, aborts an export and visits every allocated synthesizer channel', () => {
  const engine = read('src/audio/engine.ts');
  const app = read('src/App.svelte');
  assert.match(engine, /panic\(\) \{[^]*?this\.stop\(\);[^]*?channel < bank\.synth\.midiChannels\.length[^]*?controllerChange\(channel, 120, 0\)/);
  const panic = app.slice(app.indexOf('  function panic()'), app.indexOf('  function seek('));
  assert.ok(panic.includes('exportAbort?.abort()'));
  assert.ok(panic.includes('engine?.panic()'));
  assert.ok(!panic.includes('positionTick = 0'));
});
