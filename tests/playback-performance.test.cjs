const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { rowsFor } = require(path.join(build, 'core/instruments.js'));
const { gm, makeTrack, makeNote, createProject, PPQ, songTicks } = require(path.join(build, 'core/project.js'));
const { pitchAtViewportCenter, scrollToCenterPitch, isPitchViewport } = require(path.join(build, 'ui/pitch-viewport.js'));
const { soundBoundaryDue } = require(path.join(build, 'audio/scheduler.js'));
const { WindowCursor, catchUpMissedEvents } = require(path.join(build, 'audio/transport.js'));
const { ChannelPool } = require(path.join(build, 'audio/channels.js'));
const { sampledAutomation, ccFromValue, wheelFromPitch, valueAt, baseValue } = require(path.join(build, 'core/automation.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const root = path.resolve(__dirname, '..');
const read = file => readFileSync(path.join(root, file), 'utf8');

// A piano-roll selection used to re-center on every new track: its previous
// scrollTop was never passed on to the new GridEditor instance.
test('piano roll pitch is retained between instrument layouts and independent of zoom/row height', () => {
  const piano = rowsFor(gm(0, 'Piano'), []);
  const violin = rowsFor(gm(40, 'Violin'), []);
  const drum = rowsFor(gm(0, 'Drums', true), []);
  const strings = rowsFor({ ...gm(24, 'Guitar'), layout: 'tablature' }, []);
  assert.ok(isPitchViewport(piano, false));
  assert.ok(isPitchViewport(violin, false));
  assert.equal(isPitchViewport(drum, true), false);
  assert.equal(isPitchViewport(strings, false), false);
  for (const pitch of [40, 48, 60, 67, 72, 81, 93]) {
    for (const [height, rowHeight] of [[420, 24], [300, 34], [600, 24], [310, 24]]) {
      const top = scrollToCenterPitch(piano, pitch, height, rowHeight, 28);
      assert.equal(pitchAtViewportCenter(violin, top, height, rowHeight, 28), pitch);
    }
  }
  // Non-pitched layouts do not override the shared melodic pitch.
  const editor = read('src/editors/GridEditor.svelte');
  const app = read('src/App.svelte');
  assert.match(editor, /initialPitch === undefined[\s\S]+scrollToCenterPitch\(rows, initialPitch/);
  assert.match(editor, /onPitchViewChange\(pitchAtViewportCenter\(rows/);
  assert.match(editor, /verticalRestoreTop: initialPitch !== undefined/);
  const viewport = read('src/ui/timeline-viewport.ts');
  assert.match(viewport, /if \(restore && initial\.verticalRestoreTop\)/);
  assert.match(app, /lastPianoRollPitch = \$state/);
  assert.match(app, /initialPitch=\{lastPianoRollPitch\}/);
  assert.match(app, /onPitchViewChange=\{key => lastPianoRollPitch = key\}/);
});

test('sound settings only need a full channel scan at a section boundary or explicit edit', () => {
  assert.equal(soundBoundaryDue(undefined, 20), false);
  assert.equal(soundBoundaryDue(20.1, 20.099), false);
  assert.equal(soundBoundaryDue(20.1, 20.1), true);
  assert.equal(soundBoundaryDue(20.1, 20.23), true);
  const engine = read('src/audio/engine.ts');
  const pump = engine.slice(engine.indexOf('  private pump(session: Session)'), engine.indexOf('  private scheduleClick(', engine.indexOf('  private pump(session: Session)')));
  assert.match(pump, /if \(soundBoundaryDue\(session.soundBoundaryAt, now\)\)/);
  assert.doesNotMatch(pump, /\n    this\.refreshLiveSound\(session\);/);
  assert.match(engine, /session\.soundBoundaryAt = delay === undefined \? undefined : now \+ delay;/);
  assert.match(engine, /this\.refreshLiveSound\(session\);\n      this\.scheduleSoundBoundary\(session\);/);
  const monitor = read('src/audio/track-monitor.ts');
  const monitorPump = monitor.slice(monitor.indexOf('  pump(horizon: number)'), monitor.indexOf('  preview(track:', monitor.indexOf('  pump(horizon: number)')));
  assert.doesNotMatch(monitorPump, /this\.refreshSound\(\)/);
});

test('reactive source navigation is no longer recalculated on every playhead paint', () => {
  const app = read('src/App.svelte');
  const frame = app.slice(app.indexOf('  function frameUpdate('), app.indexOf('  function finish()', app.indexOf('  function frameUpdate(')));
  assert.match(frame, /!document\.hidden/);
  assert.match(frame, /positionTick = current/);
  assert.doesNotMatch(frame, /captureSourceCursor\(\)/);
  assert.match(app, /function pause\(\)[\s\S]*captureSourceCursor\(\)/);
});

test('generated automation avoids redundant MIDI messages, preserving pitch and authored steps', () => {
  const project = createProject();
  project.bars = 8;
  const track = makeTrack(gm(40, 'Violin'));
  track.notes = [makeNote(60, 0, PPQ * 16)];
  track.automation = [
    { parameter: 'pan', tick: PPQ * 10, value: 0.1, curve: 'smooth' },
    { parameter: 'volume', tick: PPQ * 10, value: 81, curve: 'linear' },
    { parameter: 'pitch', tick: PPQ * 10, value: 0.5, curve: 'smooth' },
    { parameter: 'expression', tick: PPQ * 12, value: 50, curve: 'step' }
  ];
  project.tracks = [track];
  const sampled = sampledAutomation(track, new TempoMap(project), songTicks(project));
  const pan = sampled.filter(point => point.parameter === 'pan');
  const volume = sampled.filter(point => point.parameter === 'volume');
  const pitch = sampled.filter(point => point.parameter === 'pitch');
  const expression = sampled.filter(point => point.parameter === 'expression');
  assert.ok(pan.length <= 3, `Expected at most 3 effective pan messages, got ${pan.length}`);
  assert.ok(volume.length < 10, `Expected few volume messages, got ${volume.length}`);
  assert.ok(pitch.length > 10, 'High-resolution pitch bends remain smooth');
  assert.deepEqual(expression.map(point => point.tick), [0, PPQ * 12]);
  for (const lane of [pan, volume, pitch]) {
    assert.equal(lane.at(-1).tick, PPQ * 10, 'The authored destination is never skipped');
  }
  // Every remaining intermediate message must change the raw MIDI value.
  for (const lane of [pan, volume, pitch]) {
    const parameter = lane[0].parameter;
    const convert = parameter === 'pitch' ? wheelFromPitch : value => ccFromValue(parameter, value);
    for (let index = 1; index < lane.length - 1; index++)
      assert.notEqual(convert(lane[index].value), convert(lane[index-1].value));
    assert.equal(valueAt(track.automation.filter(point => point.parameter === parameter),
      baseValue(track.sound, parameter), PPQ * 10), lane.at(-1).value);
  }
});


test('rapid restarts keep a bounded channel pool while queued messages expire', async () => {
  const listeners = new Map();
  const backend = {
    currentTime: 0,
    midiChannels: [{}, {}],
    eventHandler: {
      addEvent(event, id, callback) { listeners.set(id, callback); },
      removeEvent(event, id) { listeners.delete(id); }
    },
    addNewChannel() {
      queueMicrotask(() => {
        this.midiChannels.push({});
        for (const callback of [...listeners.values()]) callback();
      });
    }
  };
  const pool = new ChannelPool(backend);
  assert.deepEqual(await pool.acquire(1), [1]);
  pool.release([1], .015);
  assert.deepEqual(await pool.acquire(1), [2], 'one spare channel keeps a quick restart responsive');
  pool.release([2], .015);
  setTimeout(() => { backend.currentTime = .020; }, 5);
  assert.deepEqual(await pool.acquire(1), [1]);
  assert.equal(backend.midiChannels.length, 3, 'no third channel is created on a rapid restart');
  pool.release([1], .05);
  backend.currentTime = .02;
  assert.deepEqual(await pool.acquire(1), [2], 'reuse a channel whose fence already expired');
  pool.release([2], .05);
  const controller = new AbortController();
  const awaiting = pool.acquire(1, controller.signal);
  controller.abort();
  await assert.rejects(awaiting, { name: 'AbortError' });
  assert.equal(listeners.size, 0, 'abort removes any allocation listener');
});


test('audio scheduler coalesces missed events instead of flooding worklet on a late browser tick', () => {
  const events = [
    { time: 0, lane: 0, key: 60, velocity: 90, on: true },
    { time: .1, lane: 0, key: 0, velocity: 0, on: false, control: { parameter: 'volume', value: 30, tick: 0, curve: 'step' } },
    { time: .2, lane: 0, key: 60, velocity: 0, on: false },
    { time: .3, lane: 0, key: 0, velocity: 0, on: false, control: { parameter: 'volume', value: 90, tick: 1, curve: 'step' } },
    { time: .4, lane: 0, key: 64, velocity: 80, on: true },
    { time: 1, lane: 0, key: 64, velocity: 0, on: false }
  ];
  const window = { start: 0, end: 1.5, loopStart: 0, loop: false };
  const cursor = new WindowCursor(events, [], window);
  assert.deepEqual(catchUpMissedEvents(cursor, 1, 1.01), { events: [], skipped: 0 });
  const caught = catchUpMissedEvents(cursor, 1, 1.9);
  assert.equal(caught.skipped, 5);
  assert.deepEqual(caught.events.map(event => [event.key, event.control?.value, event.on]), [
    [60, undefined, false], [0, 90, false], [64, undefined, true]
  ]);
  assert.equal(cursor.peek().item.key, 64);
  assert.equal(cursor.peek().item.on, false);
  assert.equal(cursor.peek().time, 1);
  const allLate = catchUpMissedEvents(cursor, 1, 4);
  assert.equal(allLate.skipped, 1);
  assert.deepEqual(allLate.events.map(event => event.on), [false]);
  const engine = read('src/audio/engine.ts');
  const monitor = read('src/audio/track-monitor.ts');
  assert.match(engine, /catchUpMissedEvents\(session\.cursor, session\.start, now\)/);
  assert.match(monitor, /catchUpMissedEvents\(playback\.cursor, playback\.start, now\)/);
});


test('Soundboard analyzer reduces visual work without disabling live audio controls', () => {
  const source = read('src/components/SoundAnalyzer.svelte');
  assert.match(source, /time - lastDraw >= 1000 \/ 20/);
  assert.match(source, /!document\.hidden/);
  assert.match(source, /display === 'spectrum' \|\| updateReadout/);
  assert.match(source, /display === 'waveform' \|\| updateReadout/);
});
