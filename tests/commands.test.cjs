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
  assert.deepEqual(actions('PASTE'), ['Paste at the playback marker']);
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
  assert.equal(transportShortcut('Space', false, false, false), 'toggle');
  assert.equal(transportShortcut('Space', true, false, false), 'reset');
  assert.equal(transportShortcut('Space', false, true, false), null);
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
