const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const root = path.resolve(__dirname, '..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const {
  monitorOutput, frequencyAt, frequencyPosition, spectrumColumn,
  rmsDecibels, strongestPeak, SPECTRUM_FLOOR_DB
} = require(path.join(build, 'audio/monitor.js'));
const { knobValue, knobFraction, draggedKnob } = require(path.join(build, 'ui/knob.js'));
const { moveSelectedNotes, resolveSelectedNoteEdits } = require(path.join(build, 'core/composition.js'));
const { makeNote, gm, PPQ } = require(path.join(build, 'core/project.js'));
const { rowsFor } = require(path.join(build, 'core/instruments.js'));

test('monitor adds one passive branch and disconnects only that branch on close', () => {
  const destination = {};
  const connected = new Set([destination]);
  let disconnected = 0;
  let outputConnections = 0;
  const analyser = {
    connect() { outputConnections++; },
    disconnect() { disconnected++; }
  };
  const source = {
    connect(node) { connected.add(node); },
    disconnect(node) { assert.ok(connected.delete(node)); }
  };
  const monitor = monitorOutput({ createAnalyser: () => analyser }, source);

  assert.equal(monitor.analyser, analyser);
  assert.equal(analyser.fftSize, 8192);
  assert.equal(connected.size, 2);
  assert.equal(outputConnections, 0);
  monitor.close();
  monitor.close();
  assert.deepEqual([...connected], [destination]);
  assert.equal(disconnected, 1);
});

test('logarithmic spectrum coordinates round-trip and cover the audible range', () => {
  assert.equal(frequencyAt(0, 20, 20000), 20);
  assert.equal(frequencyAt(1, 20, 20000), 20000);
  assert.ok(Math.abs(frequencyPosition(frequencyAt(.42, 20, 20000), 20, 20000) - .42) < 1e-12);
  assert.ok(Math.abs(frequencyPosition(200, 20, 20000) - 1 / 3) < 1e-12);
});

test('spectrum columns preserve the strongest included FFT bin', () => {
  const bins = new Float32Array(4096).fill(-Infinity);
  bins[75] = -21;
  bins[76] = -36;

  assert.equal(spectrumColumn(bins, 48000, 8192, 400, 460), -21);
  assert.equal(spectrumColumn(bins, 48000, 8192, 1000, 2000), SPECTRUM_FLOOR_DB);
});

test('frequency readout interpolates a spectral peak and never reports silence as a pitch', () => {
  const bins = new Float32Array(4096).fill(-Infinity);
  assert.equal(strongestPeak(bins, 48000, 8192), null);
  const center = 440 * 8192 / 48000;

  for (let index = 72; index <= 78; index++)
    bins[index] = -20 - (index - center) ** 2 * 4;

  const peak = strongestPeak(bins, 48000, 8192);
  assert.ok(Math.abs(peak.hz - 440) < .001);
  assert.ok(peak.db <= -20);
});

test('RMS uses real sample energy and reports silence without a finite decibel value', () => {
  assert.equal(rmsDecibels(new Float32Array(64)), -Infinity);
  assert.equal(rmsDecibels([1, -1, 1, -1]), 0);
  assert.ok(Math.abs(rmsDecibels([.5, -.5]) - (-6.020599913279624)) < 1e-9);
});

test('knob dragging clamps ranges, respects increments and supports fine adjustments', () => {
  const volume = { min: 0, max: 100, step: 1 };
  const pitch = { min: -12, max: 12, step: .1 };
  assert.equal(draggedKnob(50, 80, volume), 100);
  assert.equal(draggedKnob(50, -200, volume), 0);
  assert.equal(draggedKnob(50, 80, volume, true), 57);
  assert.equal(knobValue(3.149999, pitch), 3.1);
  assert.equal(knobFraction(0, pitch), .5);
});

test('group motion translates all pitches and timing, including notes outside the viewport', () => {
  const patch = gm(0, 'Piano');
  const first = makeNote(60, PPQ, PPQ);
  const second = makeNote(64, PPQ, PPQ);
  const later = { ...makeNote(67, PPQ * 16, PPQ), notation: { spelling: 'G4' } };
  const notes = [first, second, later];
  const moved = moveSelectedNotes(notes, rowsFor(patch, notes), PPQ, -3, PPQ * 32);

  assert.deepEqual(moved.map(note => note.key), [63, 67, 70]);
  assert.deepEqual(moved.map(note => note.start), [PPQ * 2, PPQ * 2, PPQ * 17]);
  assert.equal(moved[2].notation.spelling, undefined);
  assert.deepEqual(moved.map(note => note.id), notes.map(note => note.id));
  assert.deepEqual(notes.map(note => note.key), [60, 64, 67]);
});

test('group movement stops at the common pitch and time boundaries without collapsing intervals', () => {
  const patch = gm(0, 'Piano');
  const notes = [makeNote(120, PPQ, PPQ), makeNote(125, PPQ * 2, PPQ)];
  const moved = moveSelectedNotes(notes, rowsFor(patch, notes), -PPQ * 8, -20, PPQ * 8);
  assert.deepEqual(moved.map(note => note.key), [122, 127]);
  assert.deepEqual(moved.map(note => note.start), [0, PPQ]);
});

test('group movement preserves a selected string position offset and drum row relationships', () => {
  const strings = { ...gm(24, 'Guitar'), layout: 'tablature' };
  const rows = rowsFor(strings, []);
  const notes = [
    { ...makeNote(rows[1].key + 2, 0, PPQ), fingering: { string: 1 } },
    { ...makeNote(rows[2].key + 5, PPQ, PPQ), fingering: { string: 2 } }
  ];
  const moved = moveSelectedNotes(notes, rows, 0, 1, PPQ * 8);
  assert.deepEqual(moved.map(note => note.fingering.string), [2, 3]);
  assert.deepEqual(moved.map(note => note.key), [rows[2].key + 2, rows[3].key + 5]);
  const drums = gm(0, 'Drums', true);
  const hits = [makeNote(36, 0, PPQ / 4), makeNote(38, PPQ, PPQ / 4)];
  const movedHits = moveSelectedNotes(hits, rowsFor(drums, hits), 0, 2, PPQ * 8);
  assert.deepEqual(movedHits.map(note => note.key), [38, 40]);
});

test('vertical group edits still use selected-note collision priority', () => {
  const patch = gm(0, 'Piano');
  const selected = [makeNote(60, 0, PPQ), makeNote(64, 0, PPQ)];
  const neighbour = makeNote(61, PPQ / 2, PPQ);
  const notes = [...selected, neighbour];
  const moved = moveSelectedNotes(selected, rowsFor(patch, notes), 0, -1, PPQ * 4);
  const resolved = resolveSelectedNoteEdits(notes, moved, patch);
  const surviving = resolved.find(note => note.id === neighbour.id);
  assert.equal(surviving.start, PPQ);
  assert.equal(surviving.duration, PPQ / 2);
});

test('Soundboard is an on-demand modal with backdrop close and a passive analyzer', () => {
  const app = read('src/App.svelte');
  const board = read('src/components/Soundboard.svelte');
  const analyzer = read('src/components/SoundAnalyzer.svelte');
  const engine = read('src/audio/engine.ts');

  assert.ok(!app.includes('<aside class="sound">'));
  assert.ok(app.includes('{#if soundboardOpen}'));
  assert.ok(app.includes('!mobileSettingsOpen && !soundboardOpen'));
  assert.ok(app.includes('onClose={closeSoundboard}'));
  assert.ok(board.includes('dialog.showModal()'));
  assert.ok(board.includes('backdropPress && event.target === dialog'));
  assert.ok(board.includes('connection.close()'));
  assert.ok(analyzer.includes('getFloatFrequencyData(bins)'));
  assert.ok(analyzer.includes('getFloatTimeDomainData(samples)'));
  assert.ok(analyzer.includes('cancelAnimationFrame(frame)'));
  assert.ok(engine.includes('monitorOutput(this.context, source)'));
  assert.ok(engine.includes('silent.gain.value = 0'));
  assert.ok(engine.includes('tap.analyser.connect(silent)'));
  const isolated = engine.slice(engine.indexOf('  openMonitor(track:'), engine.indexOf('  private updateMonitor'));
  assert.ok(!isolated.includes('this.limiter'));
  const master = engine.slice(engine.indexOf('  openMasterMonitor()'), engine.indexOf('  openMonitor(track:'));
  assert.ok(master.includes('monitorOutput(this.context, this.limiter)'));
  assert.ok(master.includes('stage.showTruePeak()') && master.includes('tap.close()'));
  // Source-only release bundles omit public/. The repository's mandatory
  // check-source script verifies this real fallback asset in full checkouts.
  const fallbackWood = path.join(root, 'public/textures/soundboard-wood.svg');
  if (existsSync(fallbackWood))
    assert.ok(readFileSync(fallbackWood).length > 1000);
});

test('delete fallback uses full selection IDs, not visible note rows', () => {
  const app = read('src/App.svelte');
  assert.match(app, /function deleteSelection\(\)[^]*?selected\.notes\.filter\(note => !ids\.has\(note\.id\)\)/);
  assert.match(app, /event\.key === 'Delete' \|\| event\.key === 'Backspace'\)\) \{\s*event\.preventDefault\(\);\s*deleteSelection\(\);/);
});

const { isolateTrack, monitorWindow, TrackMonitor } = require(path.join(build, 'audio/track-monitor.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));
const { createProject, makeTrack, defaultSound } = require(path.join(build, 'core/project.js'));

function monitorFixture() {
  const project = createProject();
  const piano = project.tracks[0];
  const trumpet = makeTrack(gm(56, 'Trumpet'));
  piano.notes = [makeNote(60, 0, PPQ * 4)];
  trumpet.notes = [makeNote(70, 0, PPQ * 4), makeNote(72, PPQ * 4, PPQ)];
  trumpet.sound.repetition = { voices: 2, offsetMs: 30, random: false };
  project.tracks.push(trumpet);

  const plan = buildPlan(project);
  const source = { plan, start: 10, window: { start: 0, end: plan.end, loopStart: 0, loop: false } };

  return { project, piano, trumpet, source };
}

function fakeMonitor(trackId, time = 9.95) {
  const state = { time, configured: [], changes: [], events: [], silenced: [], released: [], errors: [] };
  let nextChannel = 17;
  const driver = {
    now: () => state.time,
    acquire: async count => Array.from({ length: count }, () => nextChannel++),
    release: (channels, fence) => state.released.push({ channels, fence }),
    configure: (channel, track, voice, preview) => state.configured.push({ channel, track, voice, preview }),
    applySound: (channel, track, voice, preview) => state.changes.push({ channel, track, voice, preview }),
    send: (channel, event, time) => state.events.push({ channel, ...event, scheduled: time }),
    silence: (channel, fence) => state.silenced.push({ channel, fence })
  };
  const monitor = new TrackMonitor(trackId, driver, error => state.errors.push(error));

  return { monitor, driver, state };
}

test('isolation remaps only selected track lanes, including every repetition voice', () => {
  const { source, trumpet, piano } = monitorFixture();
  const selected = isolateTrack(source.plan, trumpet.id);

  assert.equal(selected.lanes.length, 2);
  assert.ok(selected.lanes.every(lane => lane.track.id === trumpet.id));
  assert.ok(selected.events.every(event => event.key !== piano.notes[0].key));
  assert.deepEqual([...new Set(selected.events.map(event => event.lane))], [0, 1]);
  assert.equal(selected.end, source.plan.end);
  assert.equal(isolateTrack(source.plan, 'missing').events.length, 0);
});

test('selected-track monitor uses the main audio clock and never schedules another track', async () => {
  const { source, trumpet } = monitorFixture();
  const { monitor, state } = fakeMonitor(trumpet.id);

  await monitor.follow(source);
  monitor.pump(10.2);

  assert.deepEqual(state.events.filter(event => event.on).map(event => [event.channel, event.key, event.scheduled]), [
    [17, 70, 10], [18, 70, 10.03]
  ]);
  assert.equal(state.configured.length, 2);
  assert.ok(state.configured.every(item => item.track.id === trumpet.id));
  assert.deepEqual(state.errors, []);
  monitor.close();
});

test('opening during a sustained note retriggers only the selected instrument and releases on time', async () => {
  const { source, trumpet } = monitorFixture();
  const { monitor, state } = fakeMonitor(trumpet.id, 11);

  await monitor.follow(source);
  assert.equal(state.events.filter(event => event.on).length, 2);
  assert.ok(state.events.every(event => event.key === 70));
  assert.ok(state.events.every(event => Math.abs(event.scheduled - 11.03) < 1e-8));
  state.time = 11.95;
  monitor.pump(12.1);

  const released = state.events.filter(event => !event.on);
  assert.equal(released.length, 2);
  assert.ok(Math.abs(released[0].scheduled - 12) < 1e-8);
  assert.ok(Math.abs(released[1].scheduled - 12.03) < 1e-8);
  monitor.close();
});

test('monitor follows loop phase instead of replaying the beginning of the recording', async () => {
  const { source, trumpet } = monitorFixture();
  const looped = { ...source, window: { start: 1, end: 3, loopStart: 1, loop: true } };
  const { start, window } = monitorWindow(looped, 14.4);

  assert.ok(Math.abs(start - 14.43) < 1e-8);
  assert.ok(Math.abs(window.start - 1.43) < 1e-8);
  const { monitor, state } = fakeMonitor(trumpet.id, 14.4);
  await monitor.follow(looped);
  state.time = 15.95;
  monitor.pump(16.1);

  assert.ok(state.events.every(event => [70, 72].includes(event.key)));
  assert.ok(state.events.some(event => event.on && Math.abs(event.scheduled - 16) < 1e-8));
  monitor.close();
});

test('live knobs update selected monitor voices without reallocation or changing their repetition count', async () => {
  const { source, trumpet } = monitorFixture();
  const { monitor, state } = fakeMonitor(trumpet.id);
  await monitor.follow(source);

  const sound = { ...trumpet.sound, pitch: 4, reverb: 90, echo: 50, repetition: { voices: 8, offsetMs: 100, random: true } };
  monitor.setSound(sound);

  assert.equal(state.configured.length, 2);
  assert.deepEqual(state.changes.map(item => item.track.sound.pitch), [4, 4]);
  assert.ok(state.changes.every(item => item.track.sound.reverb === 90 && item.track.sound.echo === 50));
  assert.ok(state.changes.every(item => item.track.sound.repetition.voices === 2));
  monitor.close();
});

test('audition rejects other tracks and receives live sound settings before release', () => {
  const { trumpet, piano } = monitorFixture();
  const { monitor, state } = fakeMonitor(trumpet.id);
  monitor.preview(piano, 60, 100);
  assert.equal(state.events.length, 0);

  monitor.preview(trumpet, 70, 100);
  monitor.setSound({ ...defaultSound(), pitch: -2, echo: 40 });
  monitor.releasePreview(70);

  assert.deepEqual(state.events.map(event => [event.channel, event.key, event.on]), [[0, 70, true], [0, 70, false]]);
  assert.equal(state.changes[0].track.sound.echo, 40);
  monitor.close();
  assert.equal(state.silenced[0].channel, 0);
});

test('stop and close quarantine scheduled monitor channels and prevent any future note sends', async () => {
  const { source, trumpet } = monitorFixture();
  const { monitor, state } = fakeMonitor(trumpet.id);
  await monitor.follow(source);

  const sent = state.events.length;
  await monitor.follow(undefined);
  monitor.pump(30);
  assert.equal(state.events.length, sent);
  assert.ok(state.released[0].fence > 10.03);
  assert.deepEqual(state.silenced.map(item => item.channel), [17, 18]);
  monitor.close();
  monitor.close();
  await monitor.follow(source);
  assert.equal(state.events.length, sent);
});

test('rapid stop during asynchronous allocation cannot attach a stale monitor session', async () => {
  const { source, trumpet } = monitorFixture();
  const { monitor, driver, state } = fakeMonitor(trumpet.id);
  let resolveAllocation;
  driver.acquire = () => new Promise(resolve => resolveAllocation = resolve);

  const following = monitor.follow(source);
  await Promise.resolve();
  const stopping = monitor.follow(undefined);
  resolveAllocation([31, 32]);
  await following;
  await stopping;

  assert.equal(state.events.length, 0);
  assert.deepEqual(state.released[0].channels, [31, 32]);
  monitor.close();
});

test('analyzer opens once for the track and remains stable through playback and sound updates', () => {
  const app = read('src/App.svelte');
  const board = read('src/components/Soundboard.svelte');
  const analyzer = read('src/components/SoundAnalyzer.svelte');
  const panel = read('src/components/SoundPanel.svelte');
  const grid = read('src/editors/GridEditor.svelte');
  const css = ['theme', 'instrument', 'mobile'].map(name => read(`src/styles/${name}.css`)).join('\n');

  assert.ok(app.includes('let engine = $state.raw<AudioEngine | undefined>(undefined)'));
  assert.ok(board.includes('untrack(() => track)'));
  assert.ok(analyzer.includes('Selected instrument ·'));
  assert.ok(!analyzer.includes('role="img"'));
  assert.ok(!panel.includes('Pause playback to change'));
  assert.ok(board.includes('.board-play { min-width: 116px; }'));
  assert.ok(!grid.includes('compact-note-settings'));
  assert.ok(grid.includes('class="note-default"'));
  assert.ok(!css.includes('.grid-tools:not(.compact-open)'));
  assert.ok(app.includes('class:transport-running={playing}'));
  assert.ok(css.includes('--primary: #26738f'));
  assert.ok(css.includes('--transport-running: #6554bb'));
});

test('Soundboard history controls are shared across tabs and own modal transport shortcuts', () => {
  const board = read('src/components/Soundboard.svelte');
  const app = read('src/App.svelte');
  const knob = read('src/components/SoundKnob.svelte');
  assert.match(board, /return attachTransportKeys\(window, \{/);
  assert.match(board, /onToggle: onPlay/);
  assert.match(board, /onReset: onStop/);
  assert.ok(board.indexOf('class="board-history"') < board.indexOf('class="board-panels"'));
  assert.match(app, /function soundboardHistory\([^]*?canApplySoundHistory\(project, next\)[^]*?if \(playing && !live\)\s+pause\(\);/);
  assert.match(app, /function soundboardHistory\([^]*?moveHistory\(direction, live\)[^]*?engine\?\.syncTrackSound\(track\)/);
  assert.match(app, /function previewSound\([^]*?engine\?\.setTrackSound\(selected\.id, sound, soundSection\?\.id\)/);
  assert.match(knob, /if \(previous\.value !== previous\.original\)\s*\{\s*onChange\(previous\.value\)/);
});

test('static pitch uses an absolute wheel and explicitly returns to its neutral position', () => {
  const { createProject } = require(path.join(build, 'core/project.js'));
  const { channelPitch } = require(path.join(build, 'audio/plan.js'));
  const { pitchFromWheel } = require(path.join(build, 'core/automation.js'));
  const track = createProject().tracks[0];
  for (const preview of [false, true]) {
    for (const pitch of [0, 7.2, 0, -12, 0, 12, 0]) {
      track.sound.pitch = pitch;
      const tuning = channelPitch(track, 0, preview);
      assert.equal(tuning.fineTune, 0);
      assert.ok(Math.abs(pitchFromWheel(tuning.wheel, 48) - pitch) < .0031);
      if (!pitch) assert.equal(tuning.wheel, 8192);
    }
  }
});

test('automation owns pitch wheel during playback but not during audition', () => {
  const { createProject } = require(path.join(build, 'core/project.js'));
  const { channelPitch, buildPlan } = require(path.join(build, 'audio/plan.js'));
  const project = createProject();
  const track = project.tracks[0];
  track.notes = [makeNote(69, 0, PPQ * 2)];
  track.sound.pitch = 4;
  track.automation = [{ parameter: 'pitch', tick: 0, value: 2, curve: 'step' }];
  track.sound.repetition.voices = 2;
  const first = channelPitch(track, 0);
  assert.equal(first.wheel, null);
  assert.ok(Math.abs(first.fineTune + 5.5) < 1e-10);
  assert.ok(channelPitch(track, 0, true).wheel > 8192);
  const plan = buildPlan(project);
  assert.ok(plan.events.some(event => event.control?.parameter === 'pitch' && event.control.value === 2));
  track.sound.pitch = 0;
  assert.equal(channelPitch(track, 0).wheel, null);
  assert.equal(channelPitch(track, 0, true).wheel, 8192);
  track.automation = [];
  track.sound.repetition.voices = 1;
  assert.deepEqual(channelPitch(track, 0), { fineTune: 0, wheel: 8192 });
});

test('percussion retains its existing absolute tuning path without transposing drum keys', () => {
  const { createProject } = require(path.join(build, 'core/project.js'));
  const { channelPitch } = require(path.join(build, 'audio/plan.js'));
  const track = createProject().tracks[0];
  track.instrument = gm(0, 'Drums', true);
  track.sound.pitch = -3.5;
  assert.deepEqual(channelPitch(track, 0), { fineTune: -350, wheel: 8192 });
  track.sound.pitch = 0;
  assert.deepEqual(channelPitch(track, 0), { fineTune: 0, wheel: 8192 });
});

test('live sound updates explicitly clear old fine tuning and leave automated pitch wheel alone', () => {
  const engine = read('src/audio/engine.ts');
  assert.ok(engine.includes('const tuning = channelPitch(track, voice, preview)'));
  assert.ok(engine.includes("part.setSystemParameter('fineTune', tuning.fineTune)"));
  assert.ok(engine.includes('if (tuning.wheel !== null)\n      synthesizer.pitchWheel(channel, tuning.wheel)'));
  const panel = read('src/components/Soundboard.svelte');
  assert.ok(panel.includes('A marks automated knobs'));
});


test('Soundboard keeps a bounded wooden frame and scrolls the controls independently', () => {
  const board = read('src/components/Soundboard.svelte');
  assert.match(board, /\.soundboard \{[^}]*height: min\(840px, calc\(100dvh - 32px\)\)[^}]*overflow: hidden/);
  assert.match(board, /\.soundboard-frame \{[^}]*height: 100%[^}]*overflow: hidden/);
  assert.match(board, /\.board-scroll \{[^}]*min-height: 0[^}]*overflow-y: auto/);
  assert.ok(board.indexOf('class="board-scroll"') < board.indexOf('<SoundAnalyzer'));
  assert.ok(board.indexOf('<SoundAnalyzer') < board.indexOf('class="board-transport"'));
  assert.match(board, /const textureUrl = `\$\{import.meta.env.BASE_URL\}textures\/soundboard-wood.webp`/);
  assert.ok(board.includes('boardScroll.scrollTop = 0'));
});
