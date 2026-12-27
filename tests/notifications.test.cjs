const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const buildDir = process.env.STUDIO_TEST_BUILD || require('node:path').resolve('.test-build');
const { makeNotice, scheduleNoticeDismiss, NOTICE_DURATION } = require(join(buildDir, 'ui/notifications.js'));
const root = join(__dirname, '..');

function clock() {
  let next = 0;
  const active = new Map();
  return {
    setTimeout(callback, delay) {
      const id = ++next;
      active.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { active.delete(id); },
    pending() { return [...active.values()]; },
    fire() {
      const callbacks = [...active.values()];
      active.clear();
      callbacks.forEach(({ callback }) => callback());
    }
  };
}

test('helper notices are short, subdued and can repeat with a fresh ID', () => {
  const initial = makeNotice(1, ' 12 notes adjusted ');
  const next = makeNotice(2, ' 12 notes adjusted ');
  assert.deepEqual(initial, { id: 1, text: '12 notes adjusted', tone: 'hint', durationMs: 3200 });
  assert.equal(next.id, 2);
  assert.equal(next.text, initial.text);
  assert.equal(makeNotice(3, '  '), null);
  assert.ok(NOTICE_DURATION.hint < NOTICE_DURATION.warning);
  assert.ok(NOTICE_DURATION.warning < NOTICE_DURATION.error);
  assert.equal(NOTICE_DURATION.storage, 0, 'Storage failures require explicit dismissal');
});

test('old dismiss timers never dismiss a newer notice and cleanup cancels them', () => {
  const timer = clock();
  let visible = makeNotice(1, 'Note pasted');
  let dismissals = 0;
  function dismiss(id) {
    if (visible?.id === id) { visible = null; dismissals++; }
  }
  const stopPrevious = scheduleNoticeDismiss(visible, dismiss, timer);
  assert.equal(timer.pending()[0].delay, 3200);
  visible = makeNotice(2, 'Note pasted');
  const stopCurrent = scheduleNoticeDismiss(visible, dismiss, timer);
  stopPrevious();
  assert.equal(timer.pending().length, 1);
  timer.fire();
  assert.equal(dismissals, 1);
  assert.equal(visible, null);
  stopCurrent();
});

test('a storage warning stays until dismissed and an error gets extra reading time', () => {
  const timer = clock();
  const dismiss = () => { throw Error('Should never run for persistent storage warnings'); };
  const stop = scheduleNoticeDismiss(makeNotice(3, 'Autosave failed', 'storage'), dismiss, timer);
  assert.equal(timer.pending().length, 0);
  stop();
  const cancel = scheduleNoticeDismiss(makeNotice(4, 'Failed', 'error'), () => {}, timer);
  assert.equal(timer.pending()[0].delay, 6500);
  cancel();
  assert.equal(timer.pending().length, 0);
});

test('messages are floating nonblocking toasts with a close button and accessible status', () => {
  const app = readFileSync(join(root, 'src/App.svelte'), 'utf8');
  const toast = readFileSync(join(root, 'src/components/ToastNotice.svelte'), 'utf8');
  const css = readFileSync(join(root, 'src/styles/layout.css'), 'utf8');
  assert.match(app, /<ToastNotice notice=\{toastNotice\} onDismiss=\{dismissNotice\}/);
  assert.match(app, /\{#key toastNotice\.id\}/);
  assert.doesNotMatch(app, /notify\('Source notes|notify\(`Source notes/);
  assert.ok(!app.includes('<div class="editor-help">'), 'No permanent instructional strip under the editor');
  assert.ok(!app.includes('<div class="notice" role="alert">'), 'No full-width studio error strip');
  assert.match(toast, /position:\s*fixed/);
  assert.match(toast, /--toast-bg/);
  assert.match(toast, /max-width:\s*min\(/);
  assert.match(toast, /aria-label="Dismiss notification"/);
  assert.match(toast, /role=\{notice\.tone/);
  assert.match(toast, /scheduleNoticeDismiss\(notice, onDismiss, window\)/);
  assert.match(css, /\.update-notice/, 'Actionable update prompt remains');
  assert.match(css, /\.mobile-settings \.notice/, 'Modal errors remain legible');
});

test('all production editing messages route through the transient toast', () => {
  const app = readFileSync(join(root, 'src/App.svelte'), 'utf8');
  assert.match(app, /notify\(summary, 'warning'\)/);
  assert.match(app, /notify\(placementSummary\(placement\), 'warning'\)/);
  assert.match(app, /notify\(currentError, 'error'\)/);
  assert.match(app, /notify\(currentStorageError, 'storage'\)/);
  assert.match(app, /updatedNoticeDismissed = true;\s*notify\('Schreger has been updated\.', 'warning'\)/);
  assert.match(app, /notify\('Loop range must fit inside one placed section\./);
  assert.match(app, /notify\(`\$\{unplacedSourceNotice\}/);
  assert.match(app, /if \(notice\.tone === 'storage' && storageError === notice\.text\) storageError = ''/);
  assert.match(app, /untrack\(\(\) => toastNotice\?\.tone\) === 'storage'/);
  assert.match(app, /untrack\(\(\) => storageError\)/);
  assert.match(app, /if \(notice\.tone !== 'storage' && storageError\)/);
  assert.match(app, /if \(notice\.tone === 'error' && error === notice\.text\) error = ''/);
});
