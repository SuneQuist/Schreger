const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => readFileSync(path.join(root, file), 'utf8');

test('touch mode is wired into both editors and arrangement instead of forking note data', () => {
  const app = read('src/App.svelte');
  const grid = read('src/editors/GridEditor.svelte');
  const score = read('src/editors/score/ScoreEditor.svelte');
  const measure = read('src/editors/score/ScoreMeasure.svelte');
  const arrangement = read('src/components/ArrangementEditor.svelte');

  assert.equal(app.match(/tool=\{editorTool\}/g)?.length, 3);
  assert.ok(grid.includes("tool === 'select'"));
  assert.ok(grid.includes("tool === 'erase'"));
  assert.ok(grid.includes("tool === 'pan'"));
  assert.ok(score.includes('{seekDisabled} {tool}'));
  assert.ok(measure.includes("tool === 'seek'"));
  assert.ok(measure.includes("tool === 'erase'"));
  assert.ok(arrangement.includes('>Place at marker</button>'));
});

test('compact layout can hide and reopen both side panels and exposes project and note settings', () => {
  const app = read('src/App.svelte');
  const css = read('src/app.css');

  assert.ok(app.includes('class="compact-panel-controls"'));
  assert.ok(app.includes('aria-label="Track settings"'));
  assert.ok(app.includes('>Project</button>'));
  assert.ok(css.includes('.workspace > .tracks.compact-open'));
  assert.ok(css.includes('.workspace > .sound.compact-open'));
  assert.ok(css.includes('height: 100dvh'));
  assert.ok(css.includes('touch-action: none'));
  assert.ok(!app.includes('class="touch-edit-tools"'));
  assert.ok(app.includes('onclick={showNoteActions}'));
  assert.ok(app.includes("editorTool === 'select' ? 'edit' : 'select'"));
  assert.ok(read('index.html').includes('viewport-fit=cover'));
});

test('harmony modal shares existing placement and blocks global editing shortcuts', () => {
  const app = read('src/App.svelte');
  const modal = read('src/components/HarmonyPanel.svelte');

  assert.ok(app.includes('placeCopies(selected.notes, copies, selected.instrument)'));
  assert.ok(app.includes('commitPlacement(placement)'));
  assert.ok(app.includes('commandReferenceOpen || harmonyOpen'));
  assert.ok(modal.includes('dialog.showModal()'));
  assert.ok(modal.includes('onInsert(preview.notes)'));
});
