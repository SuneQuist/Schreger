const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { SCORE_EXTENSIONS, SCORE_FILE_ACCEPT, validateScoreFile, selectScoreFile } = require(path.join(build, 'import/score-file.js'));
const { attachFileDrop, isFileDrag } = require(path.join(build, 'ui/file-drop.js'));
const { TRACK_DRAG_TYPE } = require(path.join(build, 'core/arrangement.js'));
const { MAX_IMPORT_BYTES, MAX_XML_BYTES } = require(path.join(build, 'core/import/types.js'));

function file(name, size = 10) {
  return { name, size };
}

test('file picker and drop validation share the same case-insensitive score formats', () => {
  assert.equal(SCORE_FILE_ACCEPT, SCORE_EXTENSIONS.map(extension => `.${extension}`).join(','));

  for (const extension of SCORE_EXTENSIONS) {
    const score = file(`score.${extension.toUpperCase()}`);

    assert.equal(validateScoreFile(score), extension);
    assert.equal(selectScoreFile([score]), score);
  }
});

test('file validation rejects empty, oversized and unsupported files without parsing', () => {
  assert.throws(() => selectScoreFile([]), /one score file/);
  assert.throws(() => selectScoreFile([file('a.mid'), file('b.mid')]), /one score file/);
  assert.throws(() => selectScoreFile([file('audio.wav')]), /Choose MusicXML/);
  assert.throws(() => selectScoreFile([file('midi')]), /Choose MusicXML/);
  assert.throws(() => selectScoreFile([file('score.mid', 0)]), /nonempty/);
  assert.throws(() => selectScoreFile([file('score.pdf', MAX_IMPORT_BYTES + 1)]), /64 MB/);
  assert.throws(() => selectScoreFile([file('score.musicxml', MAX_XML_BYTES + 1)]), /16 MB/);
  assert.equal(validateScoreFile(file('score.pdf', MAX_IMPORT_BYTES)), 'pdf');
});

test('file detection works before the OS exposes files and ignores arrangement track drags', () => {
  assert.equal(isFileDrag({ types: ['Files'], files: [] }), true);
  assert.equal(isFileDrag({ types: [], files: [file('score.mid')] }), true);
  assert.equal(isFileDrag({ types: [TRACK_DRAG_TYPE, 'text/plain'], files: [] }), false);
  assert.equal(isFileDrag(null), false);
});

function dropHarness() {
  const target = new EventTarget();
  const activeChanges = [];
  const received = [];
  let allowed = true;

  const detach = attachFileDrop(target, {
    canDrop: () => allowed,
    onActive: active => activeChanges.push(active),
    onFiles: files => received.push(files)
  });

  function dispatch(type, types = ['Files'], files = []) {
    const event = new Event(type, { cancelable: true });
    const transfer = { types, files, dropEffect: 'none' };

    Object.defineProperty(event, 'dataTransfer', { value: transfer });
    target.dispatchEvent(event);

    return { prevented: event.defaultPrevented, effect: transfer.dropEffect };
  }

  return {
    dispatch, activeChanges, received, detach,
    setAllowed: value => allowed = value
  };
}

test('nested file drag events retain the overlay until the pointer leaves the workspace', () => {
  const harness = dropHarness();

  assert.deepEqual(harness.dispatch('dragenter'), { prevented: true, effect: 'copy' });
  harness.dispatch('dragenter');
  harness.dispatch('dragleave');
  assert.deepEqual(harness.activeChanges, [true]);

  harness.dispatch('dragleave');
  assert.deepEqual(harness.activeChanges, [true, false]);
  harness.detach();
});

test('file drops suppress browser navigation and deliver a file list exactly once', () => {
  const harness = dropHarness();
  const score = file('score.mid');

  harness.dispatch('dragenter');
  assert.equal(harness.dispatch('dragover').prevented, true);
  assert.equal(harness.dispatch('drop', ['Files'], [score]).prevented, true);
  assert.deepEqual(harness.received, [[score]]);
  assert.deepEqual(harness.activeChanges, [true, false]);

  harness.detach();
  assert.equal(harness.dispatch('drop', ['Files'], [score]).prevented, false);
  assert.deepEqual(harness.received, [[score]]);
});

test('busy imports suppress navigation without showing an enabled drop overlay', () => {
  const harness = dropHarness();
  const score = file('score.pdf');

  harness.setAllowed(false);
  assert.deepEqual(harness.dispatch('dragenter'), { prevented: true, effect: 'none' });
  assert.deepEqual(harness.activeChanges, []);
  assert.equal(harness.dispatch('drop', ['Files'], [score]).prevented, true);
  assert.deepEqual(harness.received, [[score]]);
  harness.detach();
});

test('internal instrument dragging is never consumed by the external file drop listener', () => {
  const harness = dropHarness();
  const types = [TRACK_DRAG_TYPE, 'text/plain'];

  for (const event of ['dragenter', 'dragover', 'drop'])
    assert.equal(harness.dispatch(event, types).prevented, false);

  assert.deepEqual(harness.activeChanges, []);
  assert.deepEqual(harness.received, []);
  harness.detach();
});

test('a canceled file drag clears its overlay without importing anything', () => {
  const harness = dropHarness();

  harness.dispatch('dragenter');
  harness.dispatch('dragend');
  assert.deepEqual(harness.activeChanges, [true, false]);
  assert.deepEqual(harness.received, []);

  harness.dispatch('dragenter');
  harness.dispatch('blur');
  assert.deepEqual(harness.activeChanges, [true, false, true, false]);
  harness.detach();
});
