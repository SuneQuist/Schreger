const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const root = path.resolve(__dirname, '..');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { createProject, makeTrack, makeNote, gm, PPQ, barTicks, songTicks, MAX_PROJECT_BARS, audibleTracks } = require(path.join(build, 'core/project.js'));
const { adjacentPosition, occupiedPassages, notePositions, overviewStart, displaySpacing, zoomForRange, MIN_EDITOR_ZOOM, stepZoom, visibleGridTicks } = require(path.join(build, 'core/timeline.js'));
const { normalizePreferences } = require(path.join(build, 'core/preferences.js'));
const { listeningProject, buildPlan } = require(path.join(build, 'audio/plan.js'));
const { countInClicks, playbackWindow } = require(path.join(build, 'audio/transport.js'));
const { PerformanceCapture, backingProject, accompaniedReview, overdubTake } = require(path.join(build, 'core/performance.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { MidiInputRouter, attachMidiInputs } = require(path.join(build, 'ui/midi-input.js'));
const read = file => readFileSync(path.join(root, file), 'utf8');

function project() {
  const p = createProject();
  p.bars = 8;
  p.bpm = 120;
  p.tracks = [gm(0, 'Piano'), gm(40, 'Violin'), gm(33, 'Bass')].map(makeTrack);
  p.tracks.forEach((track, i) => track.notes = [makeNote(60 + i, 0, PPQ * 3)]);
  return p;
}

test('overview passages join adjacent occupied bars and include long held notes', () => {
  const measure = PPQ * 4;
  const notes = [
    makeNote(60, measure * 10, 1), makeNote(60, 0, 1),
    makeNote(62, measure - 10, measure + 20), makeNote(63, measure * 3, 5),
    makeNote(65, measure * 12 - 5, 200)
  ];
  assert.deepEqual(occupiedPassages(notes, measure, measure * 12), [
    { start: 0, end: measure * 4 },
    { start: measure * 10, end: measure * 12 }
  ]);
  assert.deepEqual(occupiedPassages([], measure, measure * 12), []);
});

test('note navigation skips duplicated chord starts but preserves very short offsets', () => {
  const notes = [makeNote(60, 0, 1), makeNote(64, 0, 30), makeNote(65, 1, 1), makeNote(67, 40000, 1)];
  const positions = notePositions(notes);
  assert.deepEqual(positions, [0, 1, 40000]);
  assert.equal(adjacentPosition(positions, 0, 1), 1);
  assert.equal(adjacentPosition(positions, 1, -1), 0);
  assert.equal(adjacentPosition(positions, 1, 1), 40000);
  assert.equal(adjacentPosition(positions, 40000, 1), undefined);
  assert.equal(adjacentPosition(positions, 0, -1), undefined);
});

test('overview navigation clamps the viewport while allowing the final bar to be reached', () => {
  assert.equal(overviewStart(10000, 800, 10000), 9200);
  assert.equal(overviewStart(-123, 800, 10000), 0);
  assert.equal(overviewStart(100, 12000, 10000), 0);
});

test('fit range supports an entire maximum-length project, retaining fractional zoom', () => {
  const total = MAX_PROJECT_BARS * PPQ * 24;
  const base = 60 / PPQ;
  const viewport = 180;
  const zoom = zoomForRange(base, viewport, { start: 0, end: total }, MIN_EDITOR_ZOOM);
  assert.ok(zoom < 1 && zoom >= MIN_EDITOR_ZOOM);
  assert.ok(total * base * zoom / 100 <= viewport);
  assert.equal(normalizePreferences({ zoom }).zoom, zoom);
  assert.ok(stepZoom(MIN_EDITOR_ZOOM, 1, MIN_EDITOR_ZOOM) > MIN_EDITOR_ZOOM);
});

test('fit scale coarsens only visual grid spacing so the long timeline does not allocate millions of lines', () => {
  const total = MAX_PROJECT_BARS * PPQ * 24;
  const scale = 200 / total;
  const step = PPQ / 8;
  const spacing = displaySpacing(step, scale, 4);
  const lines = visibleGridTicks(total, spacing, scale, 78, 0, 280);
  assert.ok(spacing > step);
  assert.equal(spacing % step, 0);
  assert.ok(lines.length < 60);
});

test('count-in is one bar at the exact tempo of the recording marker', () => {
  const p = project();
  p.tempoChanges = [{ tick: PPQ * 4, bpm: 90 }];
  const count = countInClicks(p, PPQ * 4);
  assert.equal(count.duration, 4 * 60 / 90);
  assert.equal(count.clicks.length, 4);
  assert.deepEqual(count.clicks.map(click => click.accent), [true, false, false, false]);
  assert.equal(count.clicks[3].time, 2);
});

test('count-in follows compound and odd meters instead of assuming four beats', () => {
  const p = project();
  p.timeSignature = [6, 8];
  assert.deepEqual(countInClicks(p, 0), { duration: 1.5, clicks: [{ time: 0, accent: true }, { time: .75, accent: false }] });
  p.timeSignature = [5, 4];
  assert.equal(countInClicks(p, 0).clicks.length, 5);
  assert.equal(countInClicks(p, 0).duration, 2.5);
});

test('recording backing uses the chosen listening mode without changing the saved arrangement', () => {
  const p = project();
  const [piano, violin, bass] = p.tracks;
  bass.muted = true;
  const original = JSON.stringify(p);
  const listening = listeningProject(p, 'ghosts', violin.id, new Set([bass.id]));
  const backing = backingProject(p, listening, violin, PPQ);
  assert.deepEqual(audibleTracks(backing).map(track => track.id), [violin.id, bass.id]);
  assert.ok(!audibleTracks(backing).some(track => track.id === piano.id));
  assert.equal(backing.bars, MAX_PROJECT_BARS);
  assert.equal(JSON.stringify(p), original);
  assert.equal(backingProject(p, undefined, violin, PPQ).tracks.length, 0);
  const all = backingProject(p, listeningProject(p, 'all', violin.id, new Set()), violin, PPQ);
  assert.deepEqual(all.tracks.map(track => track.id), [piano.id, violin.id]);
});

test('backing at the original song end does not wrap to zero and remains available for an extended take', () => {
  const p = project();
  const marker = songTicks(p);
  const backing = backingProject(p, p, p.tracks[0], marker);
  const plan = buildPlan(backing);
  const region = playbackWindow(backing, { loop: false, metronome: false, startTick: marker }, plan.end);
  assert.equal(region.start, new TempoMap(p).secondsAt(marker));
  assert.ok(region.end > region.start);
});

test('live capture and backing share the scheduled recording clock through tempo changes', () => {
  const p = project();
  p.tempoChanges = [{ tick: PPQ * 2, bpm: 60 }];
  const marker = PPQ;
  const start = 10 + countInClicks(p, marker).duration;
  const capture = new PerformanceCapture(p, marker, start);
  capture.press('too-early', { key: 63, velocity: 127 }, start - .01);
  capture.release('too-early', start + .1);
  capture.press('first', { key: 60, velocity: 85 }, start + .25);
  capture.release('first', start + 1);
  const take = capture.finish(start + 1);
  assert.equal(take.notes.length, 1);
  const note = take.notes[0];
  assert.equal(note.start, PPQ / 2);
  assert.equal(note.duration, PPQ);
  assert.equal(note.velocity, 85);
});

test('review backing trims sustained notes at the take boundaries and keeps the selected take audible', () => {
  const p = project();
  const [piano, violin, bass] = p.tracks;
  piano.notes = [makeNote(60, 0, PPQ * 3), makeNote(62, PPQ * 4, PPQ)];
  const take = { notes: [makeNote(70, 0, PPQ)], duration: PPQ };
  const mode = listeningProject(p, 'ghosts', violin.id, new Set([piano.id]));
  const review = accompaniedReview(p, mode, violin, take, PPQ);
  assert.deepEqual(review.tracks.map(track => track.id), [piano.id, violin.id, `${violin.id}:review`]);
  assert.equal(review.tracks[0].notes.length, 1);
  assert.equal(review.tracks[0].notes[0].start, 0);
  assert.equal(review.tracks[0].notes[0].duration, PPQ);
  assert.equal(review.tracks[2].notes, take.notes);
  assert.ok(!review.tracks.some(track => track.id === bass.id));
  assert.equal(piano.notes[0].duration, PPQ * 3);
});

test('overdub hears the preceding take from the original marker and merges without touching prior notes', () => {
  const p = project();
  const track = p.tracks[0];
  const previous = { notes: [makeNote(70, 0, PPQ)], duration: PPQ };
  const next = { notes: [makeNote(70, PPQ / 2, PPQ), makeNote(74, 0, 15)], duration: PPQ * 2 };
  const backing = backingProject(p, undefined, track, PPQ * 4, previous);
  assert.equal(backing.tracks[0].notes[0].start, PPQ * 4);
  assert.equal(previous.notes[0].start, 0);
  const merged = overdubTake(previous, next, track);
  assert.ok(merged.notes.includes(previous.notes[0]));
  assert.equal(merged.notes.find(note => note.key === 70 && note.id !== previous.notes[0].id).start, PPQ);
  assert.equal(merged.notes.find(note => note.key === 74).duration, 15);
  assert.equal(merged.duration, PPQ * 2);
  assert.equal(previous.notes.length, 1);
});

test('MIDI router honors note-on velocity, velocity-zero note-off and independent device/channel identities', () => {
  const events = [];
  const router = new MidiInputRouter((id, key, velocity) => events.push(['on', id, key, velocity]), id => events.push(['off', id]));
  router.message('a', [0x90, 60, 112]);
  router.message('b', [0x90, 60, 76]);
  router.message('a', [0x91, 60, 42]);
  router.message('a', [0x90, 60, 0]);
  assert.equal(new Set(events.slice(0, 3).map(event => event[1])).size, 3);
  assert.deepEqual(events[0].slice(2), [60, 112]);
  assert.deepEqual(events[3], ['off', events[0][1]]);
  router.clear('a');
  assert.deepEqual(events[4], ['off', events[2][1]]);
  router.clear();
  assert.deepEqual(events[5], ['off', events[1][1]]);
});

test('MIDI sustain defers release, repeated notes retrigger, and all-notes-off releases a channel', () => {
  const events = [];
  const router = new MidiInputRouter((id, key) => events.push(`on:${key}`), () => events.push('off'));
  router.message('piano', [0xb0, 64, 127]);
  router.message('piano', [0x90, 60, 88]);
  router.message('piano', [0x80, 60, 0]);
  assert.deepEqual(events, ['on:60']);
  router.message('piano', [0x90, 60, 100]);
  assert.deepEqual(events, ['on:60', 'off', 'on:60']);
  router.message('piano', [0x80, 60, 0]);
  router.message('piano', [0xb0, 64, 0]);
  assert.deepEqual(events, ['on:60', 'off', 'on:60', 'off']);
  router.message('piano', [0x90, 64, 100]);
  router.message('piano', [0xb0, 123, 0]);
  assert.deepEqual(events.slice(-2), ['on:64', 'off']);
});

class MockPort extends EventTarget {
  constructor(id) { super(); this.id = id; this.state = 'connected'; this.connection = 'closed'; this.opens = 0; this.closes = 0; }
  async open() { this.opens++; this.connection = 'open'; return this; }
  async close() { this.closes++; this.connection = 'closed'; return this; }
  send(data) { const event = new Event('midimessage'); event.data = Uint8Array.from(data); this.dispatchEvent(event); }
}

test('MIDI attachment opens connected inputs, handles hotplug and releases held notes on detach', () => {
  const events = [];
  const counts = [];
  const router = new MidiInputRouter((id, key) => events.push(`on:${key}`), () => events.push('off'));
  const a = new MockPort('a');
  const b = new MockPort('b');
  const access = new EventTarget();
  access.inputs = new Map([['a', a]]);
  const stop = attachMidiInputs(access, router, count => counts.push(count));
  a.send([0x90, 60, 100]);
  access.inputs.set('b', b);
  access.dispatchEvent(new Event('statechange'));
  b.send([0x90, 61, 100]);
  a.state = 'disconnected';
  access.dispatchEvent(new Event('statechange'));
  a.send([0x90, 62, 100]);
  assert.deepEqual(events, ['on:60', 'on:61', 'off']);
  stop(); stop();
  b.send([0x90, 63, 100]);
  assert.deepEqual(events, ['on:60', 'on:61', 'off', 'off']);
  assert.deepEqual(counts, [1, 2, 1, 0]);
  assert.equal(a.opens, 1); assert.equal(b.opens, 1);
  assert.equal(a.closes, 1); assert.equal(b.closes, 1);
});

test('new workspace controls use presentation-only browsing and an explicit shared audio clock', () => {
  const grid = read('src/editors/GridEditor.svelte');
  const arrangement = read('src/components/ArrangementEditor.svelte');
  const overview = read('src/components/TimelineOverview.svelte');
  const editor = read('src/editors/PerformanceEditor.svelte');
  const engine = read('src/audio/engine.ts');
  const app = read('src/App.svelte');
  assert.ok(grid.includes('<TimelineOverview'));
  assert.ok(!arrangement.includes('<TimelineOverview'));
  assert.ok(arrangement.includes('onclick={fit}') && arrangement.includes('Follow playback marker'));
  assert.ok(overview.includes('context.fillRect('));
  assert.ok(!overview.includes('onSeek'));
  assert.ok(editor.includes('timelineMarker = $derived(arrangementMarker ?? marker)'));
  assert.ok(editor.includes('countInClicks(project, timelineMarker)'));
  assert.ok(editor.includes('new PerformanceCapture(project, timelineMarker, startClock, limit)'));
  assert.ok(editor.includes('startTick: timelineMarker'));
  assert.ok(editor.includes('onKeep(preparedTake, marker)'));
  assert.ok(app.includes('performanceMarker = Math.round(sourceCursorTick)'));
  assert.ok(app.includes('performanceArrangementMarker = sourceToArrangement(selected, performanceMarker, totalTicks'));
  assert.ok(app.includes('marker={performanceMarker} arrangementMarker={performanceArrangementMarker}'));
  assert.ok(editor.includes('keepPerformance: true, countIn'));
  assert.ok(engine.includes('this.stop(Boolean(options.keepPerformance))'));
  assert.ok(engine.includes('const start = firstBeat + (countIn?.duration ?? 0)'));
  assert.ok(editor.includes('requestMIDIAccess({ sysex: false })'));
  assert.ok(editor.includes('detachMidi?.()'));
});
