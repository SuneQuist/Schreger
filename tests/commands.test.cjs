const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { COMMAND_GROUPS, searchCommands } = require(path.join(build, 'ui/commands.js'));
const { transportShortcut, workspaceShortcut, arrangementShortcut } = require(path.join(build, 'core/timeline.js'));
const root = path.resolve(__dirname, '..');

function actions(query) {
  return searchCommands(query).flatMap(group => group.commands.map(command => command.action));
}

test('command reference lists all groups in stable order without duplicate row identities', () => {
  assert.deepEqual(searchCommands(''), COMMAND_GROUPS);
  assert.deepEqual(searchCommands('  '), COMMAND_GROUPS);
  assert.equal(new Set(COMMAND_GROUPS.map(group => group.title)).size, COMMAND_GROUPS.length);

  for (const group of COMMAND_GROUPS) {
    assert.ok(group.context.length);
    assert.ok(group.commands.length);
    assert.equal(new Set(group.commands.map(command => command.action)).size, group.commands.length);

    for (const command of group.commands) {
      assert.ok(command.keys.length);
      assert.ok(command.keys.every(key => key.trim()));
      assert.ok(command.action.trim());
    }
  }
});

test('search matches descriptions and workspace labels case-insensitively', () => {
  assert.ok(actions('PASTE').includes('Paste at the playback marker'));
  assert.ok(actions('piano roll').includes('Change the start while preserving the end'));
  assert.ok(actions('scoresheet page').includes('Jump directly to a page'));
  assert.ok(actions('arrangement split').includes('Split selected sections at the playback marker'));
  assert.deepEqual(searchCommands('no-such-command'), []);
});

test('modifier aliases and single-letter shortcuts distinguish copy, cut and split', () => {
  assert.deepEqual(actions('Ctrl+C'), ['Copy selected notes']);
  assert.deepEqual(actions('⌘+C'), ['Copy selected notes']);
  assert.deepEqual(actions('Control + X'), ['Cut selected notes']);
  assert.deepEqual(actions('cmd shift z'), ['Redo the last undone edit']);
  assert.ok(actions('c').includes('Split selected sections at the playback marker'));
  assert.ok(actions('escape').includes('Clear section selection'));
});

test('arrow symbols and standalone plus key are searchable', () => {
  assert.ok(actions('Ctrl+←').includes('Switch to Arrangement'));
  assert.ok(actions('Ctrl Right').includes('Switch to Instrument'));
  assert.ok(actions('+').includes('Zoom in'));
});

test('filtering does not modify the source catalog', () => {
  const original = JSON.stringify(COMMAND_GROUPS);

  searchCommands('copy');
  searchCommands('arrangement');
  searchCommands('');

  assert.equal(JSON.stringify(COMMAND_GROUPS), original);
});

test('documented transport and arrangement shortcuts agree with their routing functions', () => {
  assert.ok(actions('space').includes('Play or pause'));
  assert.equal(transportShortcut('Space', false, false), 'toggle');
  assert.equal(transportShortcut('Space', true, false), 'reset');
  assert.equal(transportShortcut('Space', false, true), null);
  assert.equal(workspaceShortcut('ArrowLeft', true, false), 'arrangement');
  assert.equal(workspaceShortcut('ArrowRight', true, false), 'editor');
  assert.equal(arrangementShortcut('c', false, false), 'split');
  assert.equal(arrangementShortcut('Backspace', false, false), 'remove');
  assert.equal(arrangementShortcut('Escape', false, false), 'clear');
  assert.equal(arrangementShortcut('c', true, false), null);
});

test('reference is wired beside history and global handlers respect the modal', () => {
  const app = readFileSync(path.join(root, 'src/App.svelte'), 'utf8');
  const arrangement = readFileSync(path.join(root, 'src/components/ArrangementEditor.svelte'), 'utf8');
  const reference = readFileSync(path.join(root, 'src/components/CommandReference.svelte'), 'utf8');
  const historyIndex = app.indexOf('class="history-controls');
  const buttonIndex = app.indexOf('class="command-reference-button"');
  const toolbarIndex = app.indexOf('class="toolbar-actions"');

  assert.ok(historyIndex >= 0 && historyIndex < buttonIndex && buttonIndex < toolbarIndex);
  assert.ok(app.includes('event.defaultPrevented || scoreImportOpen || commandReferenceOpen'));
  assert.ok(app.includes('canDrop: () => !busy && !catalogLoading && !commandReferenceOpen'));
  assert.ok(app.includes('<CommandReference onClose={() => commandReferenceOpen = false} />'));
  assert.ok(arrangement.includes("document.querySelector('dialog[open]')"));
  assert.ok(reference.includes('dialog.showModal()'));
  assert.ok(reference.includes('onclose={onClose}'));
  assert.ok(reference.includes('aria-labelledby="command-reference-title"'));
});

test('context menus fit the viewport and touch events retain long-press behavior', () => {
  const { contextMenuPosition, isTouchContext } = require(path.join(build, 'ui/context-menu.js'));
  assert.deepEqual(contextMenuPosition({ clientX: 990, clientY: 590 }, 230, 240, 1000, 600), { left: 762, top: 352 });
  assert.deepEqual(contextMenuPosition({ clientX: 1, clientY: 1 }, 230, 240, 1000, 600), { left: 8, top: 8 });
  assert.deepEqual(contextMenuPosition({ clientX: 200, clientY: 300 }, 230, 240, 1000, 600), { left: 200, top: 300 });
  assert.equal(isTouchContext({ pointerType: 'touch' }), true);
  assert.equal(isTouchContext({ pointerType: 'mouse' }), false);
  assert.equal(isTouchContext({ sourceCapabilities: { firesTouchEvents: true } }), true);
  assert.equal(isTouchContext({}), false);
});

test('desktop right-click deletes unselected notes and opens Close gaps for selected chords', () => {
  const read = file => readFileSync(path.join(root, file), 'utf8');
  const grid = read('src/editors/GridEditor.svelte');
  const score = read('src/editors/score/ScoreMeasure.svelte');
  const app = read('src/App.svelte');
  for (const source of [grid, score]) {
    assert.ok(source.includes('oncontextmenu={desktopContext}'));
    assert.match(source, /function desktopContext[^]*?isTouchContext\(event\) \|\| disabled/);
  }
  assert.match(grid, /if \(existing\) \{[^]*?selection\.includes\(existing.id\) \|\| selection\.length < 2\) \{\s*deleteNote\(existing.id\);\s*return;/);
  assert.match(grid, /function deleteNote\(id: string\)[^]*?track.notes.filter\(note => note.id !== id\)/);
  assert.match(score, /if \(hit\) \{\s*onDelete\(hit.id\);\s*return;/);
  const menu = app.slice(app.indexOf('function noteContextActions('), app.indexOf('function splitNotes('));
  assert.deepEqual([...menu.matchAll(/label: '([^']+)'/g)].map(match => match[1]), ['Play as slap', 'Close gaps (backward)', 'Set indicator here', 'Select all', 'Clear selection']);
  assert.ok(menu.includes("selection.length > 1 && familyOf(selected)==='bass'"));
  assert.ok(app.includes('onClose={closeNoteActions}'));
});

test('arrangement context menu includes only navigation, selection and split at the clicked tick', () => {
  const source = readFileSync(path.join(root, 'src/components/ArrangementEditor.svelte'), 'utf8');
  const menu = source.slice(source.indexOf('function contextActions('), source.indexOf('function dragOver('));
  assert.deepEqual([...menu.matchAll(/label: '([^']+)'/g)].map(match => match[1]), ['Set indicator here', 'Select all', 'Clear selection', 'Split here']);
  assert.ok(menu.includes('run: () => splitAt(at)'));
  assert.ok(menu.includes('at > section.start && at < sectionEnd(section)'));
  assert.ok(source.includes('function selectAllSections()'));
});

test('instrument context actions target the clicked track and guard the final track', () => {
  const source = readFileSync(path.join(root, 'src/App.svelte'), 'utf8');
  const menu = source.slice(source.indexOf('function trackContextActions('), source.indexOf('function setInstrument('));
  assert.deepEqual([...menu.matchAll(/label: '([^']+)'/g)].map(match => match[1]).sort(), ['Delete', 'Duplicate', 'Move down', 'Move up']);
  assert.ok(menu.includes('copyTrack(id)'));
  assert.ok(menu.includes('deleteTrack(id)'));
  assert.ok(menu.includes('project.tracks.length <= 1'));
  assert.ok(source.includes('oncontextmenu={event => openTrackContext(event, track.id)}'));
  assert.ok(source.includes('const copy = duplicateTrack(project.tracks[index]);'));
  assert.ok(source.includes('project.tracks.filter(track => track.id !== id)'));
});

test('context menus allow secondary clicks through while ordinary outside clicks only dismiss', () => {
  const source = readFileSync(path.join(root, 'src/components/ContextMenu.svelte'), 'utf8');
  assert.ok(source.includes('dialog.show()'));
  assert.ok(!source.includes('dialog.showModal()'));
  const outsidePress = source.slice(source.indexOf('function outsidePointerDown('), source.indexOf('function finishDismiss('));
  assert.match(outsidePress, /if \(event.button === 2\) \{\s*close\(\);\s*return;/);
  assert.ok(outsidePress.indexOf('event.preventDefault()') > outsidePress.indexOf('if (event.button === 2)'));
  assert.ok(outsidePress.includes('dialog.setPointerCapture(event.pointerId)'));
  assert.match(source, /event.key === 'Escape'[^]*?close\(\)/);
  for (const [event, handler] of [
    ['pointerdown', 'outsidePointerDown'], ['pointerup', 'finishDismiss'],
    ['pointercancel', 'finishDismiss'], ['contextmenu', 'nextContext']
  ]) {
    assert.ok(source.includes(`window.addEventListener('${event}', ${handler}, true)`));
    assert.ok(source.includes(`window.removeEventListener('${event}', ${handler}, true)`));
  }
});

test('new context locations remount menus even when replacement happens in the same event', () => {
  const app = readFileSync(path.join(root, 'src/App.svelte'), 'utf8');
  const arrangement = readFileSync(path.join(root, 'src/components/ArrangementEditor.svelte'), 'utf8');
  assert.match(app, /\{#key trackContext\}\s*<ContextMenu/);
  assert.match(app, /\{#key noteContext\}\s*<ContextMenu/);
  assert.match(arrangement, /\{#key context\}\s*<ContextMenu/);
});
