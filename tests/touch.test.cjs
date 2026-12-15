const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const typescript = require('typescript');
const root = path.resolve(__dirname, '..');
const read = file => readFileSync(path.join(root, file), 'utf8');

function appHandler(name) {
  const app = read('src/App.svelte');
  const script = app.slice(app.indexOf('<script lang="ts">') + '<script lang="ts">'.length, app.indexOf('</script>'));
  const source = typescript.createSourceFile('App.ts', script, typescript.ScriptTarget.Latest, true);
  const declaration = source.statements.find(statement =>
    typescript.isFunctionDeclaration(statement) && statement.name?.text === name);
  assert.ok(declaration, `App handler ${name} exists`);
  return typescript.transpileModule(declaration.getText(source), {
    compilerOptions: { target: typescript.ScriptTarget.ES2022, module: typescript.ModuleKind.CommonJS }
  }).outputText;
}

test('mobile section actions survive the opening click and still dismiss on outside clicks', async () => {
  class Target {
    constructor(insideMenu = false) { this.insideMenu = insideMenu; }
    closest() { return this.insideMenu ? this : null; }
  }
  const handlers = new Function('Element', `
    let workspaceView = 'editor';
    let arrangementActionsOpen = false;
    let settingsClosed = 0;
    const menu = {
      get open() { return arrangementActionsOpen; },
      set open(value) { arrangementActionsOpen = value; }
    };
    const document = { querySelectorAll: () => arrangementActionsOpen ? [menu] : [] };
    const tick = () => Promise.resolve();
    const closeMobileSettings = () => settingsClosed++;
    const switchWorkspace = value => workspaceView = value;
    ${appHandler('showArrangementActions')}
    ${appHandler('closeMenus')}
    return { showArrangementActions, closeMenus,
      state: () => ({ workspaceView, arrangementActionsOpen, settingsClosed }) };
  `)(Target);

  const opener = {
    target: new Target(), stopped: false,
    stopPropagation() { this.stopped = true; }
  };
  const opening = handlers.showArrangementActions(opener);
  assert.equal(opener.stopped, true, 'Opening click must be stopped before the awaited mount');
  await opening;
  if (!opener.stopped)
    handlers.closeMenus(opener);
  assert.deepEqual(handlers.state(), { workspaceView: 'arrangement', arrangementActionsOpen: true, settingsClosed: 1 });

  handlers.closeMenus({ target: new Target(true) });
  assert.equal(handlers.state().arrangementActionsOpen, true, 'Clicks inside the actions stay open');
  handlers.closeMenus({ target: new Target() });
  assert.equal(handlers.state().arrangementActionsOpen, false, 'An unrelated outside click still dismisses');

  const app = read('src/App.svelte');
  assert.equal(app.match(/showArrangementActions\(event\)/g)?.length, 2, 'Both mobile openers forward their event');
});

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
  assert.ok(app.includes('bind:length={scoreLength}'));
  assert.ok(app.includes('<SelectionVelocity notes={selected.notes} {selection} disabled={busy} onEditSelection={changeSelectedNotes}'));
  assert.ok(grid.includes('step = $bindable(PPQ / 4)'));
  assert.ok(score.includes('length = $bindable(PPQ)'));
});

test('compact playback supports toggled loops and ruler selection without adding metronome clicks', () => {
  const app = read('src/App.svelte');
  const arrangement = read('src/components/ArrangementEditor.svelte');
  const ruler = read('src/components/TimelineRuler.svelte');
  const view = read('src/components/ViewSettings.svelte');

  assert.ok(app.includes('loop,\n        metronome: !compact && metronome'));
  assert.match(app, /function setLoopRegion\([^]*?if \(transportLocked\)/);
  assert.ok(arrangement.includes('allowLoop={true}'));
  assert.ok(ruler.includes('if (!allowLoop || Math.abs'));
  assert.ok(app.includes('class="mobile-icon mobile-loop"'));
  assert.ok(view.includes('Metronome'));
  assert.ok(!app.includes('>Click</button>'));
});

test('rewind seeks to the beginning and the custom mobile button opens theory', () => {
  const app = read('src/App.svelte');
  const mobile = app.slice(app.indexOf('<div class="mobile-header">'), app.indexOf('{#if exporting}'));
  const rewind = app.slice(app.indexOf('  function rewind()'), app.indexOf('  async function showArrangementActions('));
  const seek = app.slice(app.indexOf('  function seek(tick:'), app.indexOf('  function seekSource(tick:'));

  assert.match(rewind, /if \(transportLocked\)\s+return;/);
  assert.match(rewind, /views\.rewind\(\);\s*rewindVersion\+\+;\s*sourceCursorTick = 0;\s*preferredSourceSectionId = null;\s*seek\(0\);/);
  assert.match(seek, /positionTick = clamp\(Math\.round\(tick\), 0, totalTicks\);/);
  assert.match(seek, /sourceSeekPending = false;\s*captureSourceCursor\(\);/);
  assert.ok(app.includes('onSeek={seek} onLoop={setLoopRegion}'));
  assert.equal(app.match(/onSeek=\{seekSource\}/g)?.length, 2);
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

test('mobile track controls keep G M S and management actions with a full-width listening picker', () => {
  const app = read('src/App.svelte');
  const mobile = app.slice(app.indexOf('<div class="mobile-instrument-controls">'), app.indexOf('{#if offlineUpdate?.ready'));
  const css = read('src/styles/mobile.css');
  assert.ok(!mobile.includes('track-symbol'));
  assert.match(mobile, /class="mobile-track-select"[^]*?class="mobile-track-toggles segmented-controls"/);
  assert.deepEqual([...mobile.matchAll(/>([GMS])<\/button>/g)].map(match => match[1]), ['G','M','S']);
  assert.ok(mobile.includes('{@render trackManagement()}'));
  assert.ok(mobile.includes('{@render listeningControls()}'));
  assert.equal(app.match(/\{@render listeningControls\(\)\}/g)?.length, 2);
  assert.match(css, /\.mobile-track-bar \.mobile-track-select \{\s*grid-column: 1 \/ -1;/);
  assert.match(css, /@container \(min-width: 414px\)[^]*?grid-template-columns: minmax\(120px, 1fr\) auto auto;/);
  assert.match(css, /\.mobile-listening \.listening-modes,[^]*?width: 100%;/);
});

test('tablet sidebar is adaptive and does not recreate the editor or mutate project state', () => {
  const app = read('src/App.svelte');
  const layout = read('src/ui/adaptive-layout.ts');
  assert.ok(layout.includes('(min-width: 768px) and (min-height: 560px)'));
  assert.ok(app.includes('window.matchMedia(TABLET_SIDEBAR_QUERY)'));
  assert.ok(app.includes('tablet = next && expandedQuery.matches'));
  assert.ok(app.includes('expandedQuery.removeEventListener'));
  assert.ok(app.includes('let showSidebar = $derived(!compact || (tablet && tabletSidebarOpen))'));
  assert.ok(app.includes('onclick={() => tabletSidebarOpen = !tabletSidebarOpen}'));
  assert.ok(app.includes('{#if showSidebar}\n    <aside class="tracks"'));
  assert.ok(!app.includes('{#key showSidebar}'));
  assert.ok(!app.includes('{#key tablet}'));
  assert.match(read('src/styles/mobile.css'), /\.tablet-sidebar\.mobile-studio \.workspace \{\s*grid-template-columns: min\(320px, 38%\) minmax\(0, 1fr\)/);
});

test('touch selection and Soundboard actions remain available without opening settings', () => {
  const app = read('src/App.svelte');
  assert.match(app, /class="touch-edit-row"[^]*?editorTool === 'select' \? 'edit' : 'select'/);
  assert.match(app, /class="mobile-icon mobile-soundboard"[^>]*onclick=\{openSoundboard\}/);
  assert.ok(read('src/components/SoundPanel.svelte').includes('grid-template-columns: repeat(2, minmax(0, 1fr))'));
  assert.ok(read('src/components/AutomationPanel.svelte').includes("event.pointerType === 'touch' ? 28 : event.pointerType === 'pen' ? 20 : 16"));
});
