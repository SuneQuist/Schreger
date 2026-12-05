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

test('mobile layout uses one instrument dropdown and category settings instead of side panels', () => {
  const app = read('src/App.svelte');
  const css = read('src/styles/mobile.css');
  const settings = read('src/components/MobileSettings.svelte');

  assert.ok(app.includes('class:mobile-studio={compact}'));
  assert.ok(app.includes('aria-label="Active instrument track"'));
  assert.ok(app.includes('onclick={addTrack}'));
  assert.ok(app.includes('onclick={() => deleteTrack()}'));
  assert.ok(app.includes('<MobileSettings category={mobileCategory}'));
  assert.ok(!app.includes('class="compact-panel-controls"'));
  assert.ok(!app.includes('compactPanel'));
  assert.ok(css.includes('height: 100dvh'));
  assert.ok(read('src/styles/instrument.css').includes('touch-action: none'));
  assert.ok(settings.includes('dialog.showModal()'));
  assert.ok(app.includes("editorTool === 'select' ? 'edit' : 'select'"));
  assert.ok(read('index.html').includes('viewport-fit=cover'));
});

test('mobile settings reuse desktop fields and the actual editor defaults', () => {
  const app = read('src/App.svelte');
  const grid = read('src/editors/GridEditor.svelte');
  const score = read('src/editors/score/ScoreEditor.svelte');

  for (const snippet of ['trackFields()', 'projectFiles()', 'applicationSettings()'])
    assert.equal(app.split(`{@render ${snippet}}`).length - 1, 2);

  assert.ok(app.includes("{@render transportFields('arrangement')}"));
  assert.ok(app.includes("{@render durationFields('editor')}"));
  assert.ok(app.includes('bind:step={gridStep} bind:length={gridLength}'));
  assert.ok(app.includes('bind:length={scoreLength} bind:velocity={scoreVelocity}'));
  assert.ok(grid.includes('step = $bindable(PPQ / 4)'));
  assert.ok(score.includes('length = $bindable(PPQ)'));
});

test('compact playback cannot enable loops or click tracks through the ruler', () => {
  const app = read('src/App.svelte');
  const arrangement = read('src/components/ArrangementEditor.svelte');
  const ruler = read('src/components/TimelineRuler.svelte');
  const view = read('src/components/ViewSettings.svelte');

  assert.ok(app.includes('loop: !compact && loop'));
  assert.ok(app.includes('metronome: !compact && metronome'));
  assert.match(app, /function setLoopRegion\([^]*?if \(compact \|\| transportLocked\)/);
  assert.ok(arrangement.includes('allowLoop={!compact}'));
  assert.ok(ruler.includes('if (!allowLoop || Math.abs'));
  assert.ok(view.includes('Metronome'));
  assert.ok(!app.includes('>Click</button>'));
});

test('rewind seeks to the beginning and the custom mobile button opens theory', () => {
  const app = read('src/App.svelte');
  const mobile = app.slice(app.indexOf('<div class="mobile-header">'), app.indexOf('{#if exporting}'));

  assert.match(app, /function rewind\(\)[^]*?rewindVersion\+\+;\s*seek\(0\);/);
  assert.ok(mobile.includes('onclick={rewind}'));
  assert.ok(mobile.includes('onclick={() => void toggleMobilePlayback()}'));
  assert.ok(mobile.includes('aria-label="Music theory"'));
  assert.ok(mobile.includes('onclick={() => theoryOpen = true}'));
  assert.ok(mobile.includes('onclick={stop}'));
});

test('mobile settings block editing shortcuts and external imports while open', () => {
  const app = read('src/App.svelte');
  const settings = read('src/components/MobileSettings.svelte');

  assert.ok(app.includes('!noteActionsOpen && !mobileSettingsOpen'));
  assert.ok(app.includes('noteActionsOpen || mobileSettingsOpen'));
  assert.ok(settings.includes('onclose={onClose}'));
  assert.ok(settings.includes('aria-label="Back to settings"'));
});

test('harmony modal shares existing placement and blocks global editing shortcuts', () => {
  const app = read('src/App.svelte');
  const modal = read('src/components/HarmonyPanel.svelte');

  assert.ok(app.includes('placeHarmonyParts(project.tracks, parts,'));
  assert.ok(app.includes('commit({ ...project, tracks: result.tracks })'));
  assert.ok(read('src/core/harmony.ts').includes('placeCopies(track.notes, copies, track.instrument)'));
  assert.ok(app.includes('commandReferenceOpen || harmonyOpen'));
  assert.ok(modal.includes('dialog.showModal()'));
  assert.ok(modal.includes('onInsert(preview.parts)'));
});

test('mobile header exposes existing undo and redo handlers and the navigation toggle', () => {
  const app = read('src/App.svelte');
  const mobile = app.slice(app.indexOf('<div class="mobile-header">'), app.indexOf('{#if exporting}'));
  assert.match(mobile, /aria-label="Undo"[^>]+onclick=\{undo\}/);
  assert.match(mobile, /aria-label="Redo"[^>]+onclick=\{redo\}/);
  assert.ok(mobile.includes("editorTool = editorTool === 'pan' ? 'edit' : 'pan'"));
  assert.ok(mobile.includes("aria-pressed={editorTool === 'pan'}"));
});

test('Pan mode reaches all three viewport actions, not just the editing guards', () => {
  for (const file of ['src/editors/GridEditor.svelte', 'src/components/ArrangementEditor.svelte', 'src/editors/score/ScoreEditor.svelte']) {
    const component = read(file);
    assert.match(component, /use:timelineViewport=\{\{[^]*?panEnabled: tool === 'pan'/);
  }
  assert.ok(read('src/styles/mobile.css').includes('.mobile-settings .instrument-picker {\n  flex: none;'));
});
