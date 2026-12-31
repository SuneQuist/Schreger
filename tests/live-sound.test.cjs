const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { createProject, makeNote, PPQ } = require(path.join(build, 'core/project.js'));
const { sectionsForTrack } = require(path.join(build, 'core/arrangement.js'));
const { buildPlan } = require(path.join(build, 'audio/plan.js'));
const { LiveSoundState } = require(path.join(build, 'audio/live-sound.js'));
const { TrackMonitor } = require(path.join(build, 'audio/track-monitor.js'));
const { WindowCursor, windowEvents } = require(path.join(build, 'audio/transport.js'));

function fixture() {
  const project = createProject();
  project.bpm = 120;
  project.bars = 2;
  const track = project.tracks[0];
  track.notes = [makeNote(60, 0, PPQ * 6)];
  track.sections = [
    { id: 'first', name: 'First', start: 0, sourceStart: 0, duration: PPQ * 2 },
    { id: 'middle', name: 'Middle', start: PPQ * 2, sourceStart: PPQ * 2, duration: PPQ * 2 },
    { id: 'last', name: 'Last', start: PPQ * 4, sourceStart: PPQ * 4, duration: PPQ * 2 }
  ];
  const plan = buildPlan(project);
  const sound = new LiveSoundState(project, plan);
  return { project, track, plan, sound, lane: plan.lanes[0] };
}

const source = readFileSync(path.resolve('src/audio/engine.ts'), 'utf8')
  .replaceAll('import.meta.env.BASE_URL', "'/'");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022 } }).outputText;
const loadEngine = new Function('require', 'module', 'exports', compiled);
function engineHarness(f = fixture(), synthOverride) {
  const module = { exports: {} };
  loadEngine(request => request === 'spessasynth_lib'
    ? { WorkletSynthesizer: class {} } : require(path.resolve(build, 'audio', `${request}.js`)), module, module.exports);
  const context = { currentTime: 0 };
  const engine = new module.exports.AudioEngine(context, {});
  const commands = [];
  const synth = synthOverride ?? {
    midiChannels: f.plan.lanes.map((_, channel) => ({
      setSystemParameter: (key, value) => commands.push({ channel, type: 'system', key, value })
    })),
    controllerChange: (channel, cc, value, options) => commands.push({ channel, type: 'cc', key: cc, value, time: options?.time }),
    pitchWheel: (channel, value) => commands.push({ channel, type: 'pitch', value }),
    channelPressure: () => {},
    noteOn: (channel, key, velocity, options) => commands.push({ channel, type: 'on', key, velocity, time: options?.time }),
    noteOff: (channel, key, options) => commands.push({ channel, type: 'off', key, time: options?.time })
  };
  const bank = { synth };
  const region = { start: 0, end: 3, loopStart: 0, loop: false };
  const session = {
    audio: [],
    channels: f.plan.lanes.map((_, channel) => ({ bank, channel })), plan: f.plan,
    liveSound: f.sound, appliedSound: f.plan.lanes.map(lane => lane.track.sound),
    start: 0, window: region, cursor: new WindowCursor(windowEvents(f.plan.events, 0, 3), [], region),
    clicks: new WindowCursor([], [], region), lastSent: 0, tailSeconds: .8, keepPerformance: false, onEnd() {}, timer: 0
  };
  engine.session = session;
  return { ...f, engine, context, session, commands, bank };
}

test('a live edit isolates the middle of a coalesced held note and restores its siblings', () => {
  const { sound, track, lane, plan } = fixture();
  assert.equal(plan.lanes.length, 1);
  assert.equal(plan.events.filter(event => event.on).length, 1);
  sound.preview(track.id, { ...track.sound, pan: 76, volume: 20 }, 'middle');
  assert.equal(sound.trackAt(lane, .8).sound.pan, 0);
  assert.equal(sound.trackAt(lane, 1).sound.pan, 76);
  assert.equal(sound.trackAt(lane, 1.8).sound.volume, 20);
  assert.equal(sound.trackAt(lane, 2).sound.pan, 0);
  assert.equal(sound.trackAt(lane, .3).sound.volume, 80, 'looping returns to the first section');
});

test('commits, cancellations and sound history replace live state without editing source notes', () => {
  const { sound, track, lane } = fixture();
  const before = JSON.stringify(track);
  const changed = { ...track, sections: track.sections.map(section => section.id === 'middle'
    ? { ...section, sound: { ...track.sound, pitch: 7 } } : section) };
  sound.preview(track.id, { ...track.sound, pitch: 10 }, 'middle');
  assert.equal(sound.trackAt(lane, 1.4).sound.pitch, 10);
  sound.sync(changed);
  assert.equal(sound.trackAt(lane, 1.4).sound.pitch, 7);
  sound.sync(track);
  assert.equal(sound.trackAt(lane, 1.4).sound.pitch, 0);
  sound.sync(changed);
  assert.equal(sound.trackAt(lane, 1.4).sound.pitch, 7);
  assert.equal(JSON.stringify(track), before);
});

test('global live edits leave explicit overrides alone, including overrides created after playback began', () => {
  const { sound, track, lane } = fixture();
  const changed = { ...track, sections: track.sections.map(section => section.id === 'middle'
    ? { ...section, sound: { ...track.sound, volume: 35 } } : section) };
  sound.sync(changed);
  sound.preview(track.id, { ...track.sound, volume: 0 });
  assert.equal(sound.trackAt(lane, .5).sound.volume, 0);
  assert.equal(sound.trackAt(lane, 1.5).sound.volume, 35);
  assert.equal(sound.trackAt(lane, 2.5).sound.volume, 0);
});

test('implicit source sections can receive their first live override and undo back to implicit placement', () => {
  const project = createProject();
  const track = project.tracks[0];
  track.notes = [makeNote(60, 0, PPQ), makeNote(64, PPQ * 8, PPQ)];
  const sections = sectionsForTrack(track, PPQ * 4, PPQ * 16);
  assert.equal(sections.length, 2);
  const plan = buildPlan(project);
  const sound = new LiveSoundState(project, plan);
  const edited = { ...track, sections: sections.map((section, index) => index
    ? { ...section, sound: { ...track.sound, pan: -90 } } : section) };
  sound.preview(track.id, edited.sections[1].sound, sections[1].id);
  assert.equal(sound.trackAt(plan.lanes[0], .2).sound.pan, 0);
  assert.equal(sound.trackAt(plan.lanes[0], 4.2).sound.pan, -90);
  sound.sync(edited);
  assert.equal(sound.trackAt(plan.lanes[0], 4.2).sound.pan, -90);
  sound.sync(track);
  assert.equal(sound.trackAt(plan.lanes[0], 4.2).sound.pan, 0);
});

test('sound transitions follow variable tempo, partial seeks and loop clock phase', () => {
  const f = fixture();
  f.project.tempoChanges = [{ tick: PPQ * 2, bpm: 60 }];
  const plan = buildPlan(f.project);
  const sound = new LiveSoundState(f.project, plan);
  sound.preview(f.track.id, { ...f.track.sound, pan: 50 }, 'middle');
  assert.equal(sound.trackAt(plan.lanes[0], 2.5).sound.pan, 50);
  assert.equal(sound.trackAt(plan.lanes[0], 3).sound.pan, 0);
  const region = { start: .5, end: 4, loopStart: 1, loop: true };
  assert.equal(sound.nextBoundaryDelay(region, -.25), .25);
  assert.equal(sound.nextBoundaryDelay(region, 0), .5);
  assert.equal(sound.nextBoundaryDelay(region, .5), 2);
  assert.equal(sound.nextBoundaryDelay(region, 2.5), 1);
  assert.equal(sound.nextBoundaryDelay(region, 3.5), 2);
});

test('engine gesture updates held channels immediately, without resetting or retriggering their notes', () => {
  const { engine, context, commands, track, session } = engineHarness();
  engine.pump(session);
  const cursor = session.cursor;
  context.currentTime = 1.2;
  engine.setTrackSound(track.id, { ...track.sound, volume: 0, pan: 90, pitch: 5 }, 'middle');
  assert.equal(commands.filter(command => command.type === 'system' && command.key === 'gain').at(-1).value, 0);
  assert.ok(commands.some(command => command.type === 'cc' && command.key === 10 && command.value > 100));
  assert.equal(commands.filter(command => command.type === 'on').length, 1);
  assert.ok(!commands.some(command => command.type === 'cc' && [120, 121].includes(command.key)));
  assert.equal(session.cursor, cursor);
  assert.equal(session.start, 0);
  context.currentTime = 2;
  engine.refreshLiveSound(session);
  assert.equal(commands.filter(command => command.type === 'system' && command.key === 'gain').at(-1).value, .8);
  assert.equal(commands.filter(command => command.type === 'pitch').at(-1).value, 8192);
});

test('editing a future section sends no sound changes until its own audio-clock boundary', () => {
  const { engine, context, commands, track, session } = engineHarness();
  context.currentTime = .5;
  engine.setTrackSound(track.id, { ...track.sound, pan: -65 }, 'last');
  assert.equal(commands.length, 0);
  context.currentTime = 2;
  engine.refreshLiveSound(session);
  assert.ok(commands.some(command => command.type === 'cc' && command.key === 10 && command.value < 40));
  engine.syncTrackSound(track);
  assert.equal(commands.filter(command => command.type === 'cc' && command.key === 10).at(-1).value, 64);
});

test('live section volume remains independent of automation and preview repetition cannot change channel count', () => {
  const f = fixture();
  f.track.automation = [{ parameter: 'volume', tick: 0, value: 100, curve: 'step' },
    { parameter: 'pitch', tick: 0, value: 2, curve: 'step' }];
  f.plan = buildPlan(f.project);
  f.sound = new LiveSoundState(f.project, f.plan);
  const { engine, context, commands, track, session } = engineHarness(f);
  context.currentTime = 1.2;
  engine.setTrackSound(track.id, { ...track.sound, volume: 0, pitch: -6,
    repetition: { voices: 8, offsetMs: 200, random: true } }, 'middle');
  assert.equal(session.channels.length, 1);
  assert.equal(commands.find(command => command.type === 'system' && command.key === 'gain').value, 0);
  assert.ok(!commands.some(command => command.type === 'cc' && command.key === 7));
  assert.ok(!commands.some(command => command.type === 'pitch'));
  assert.equal(f.sound.trackAt(f.plan.lanes[0], 1.2).sound.repetition.voices, 1);
});

test('main and isolated analyzer follow the same live section settings without reallocating channels', async () => {
  const { plan, sound, track } = fixture();
  let now = .1;
  const changes = [];
  let allocated = 0;
  let configured = 0;
  const monitor = new TrackMonitor(track.id, {
    now: () => now, acquire: async () => { allocated++; return [17]; }, release() {},
    configure: () => configured++, applySound: (channel, selected) => changes.push([channel, selected.sound.pan]),
    send() {}, silence() {}
  }, error => { throw error; });
  await monitor.follow({ plan, liveSound: sound, start: 0,
    window: { start: 0, end: 3, loopStart: 0, loop: true } });
  sound.preview(track.id, { ...track.sound, pan: 65 }, 'middle');
  monitor.setSound({ ...track.sound, pan: 65 }, 'middle');
  assert.equal(changes.length, 0);
  now = 1.3;
  monitor.refreshSound();
  assert.deepEqual(changes.at(-1), [17, 65]);
  now = 2.3;
  monitor.refreshSound();
  assert.deepEqual(changes.at(-1), [17, 0]);
  now = 4.3;
  monitor.refreshSound();
  assert.deepEqual(changes.at(-1), [17, 65]);
  assert.equal(allocated, 1);
  assert.equal(configured, 1);
  monitor.close();
});

const bankPath = process.env.SCHREGER_TEST_RENDER_SF2 || path.resolve('public/soundfonts/generaluser.sf2');
test('real SpessaSynth audio changes a held note in place and resumes it after live zero-volume reset', {
  skip: !existsSync(bankPath) ? 'Requires the staged GeneralUser SF2 bank' : false
}, async () => {
  const { BasicSoundBank, SoundBankLoader, SpessaSynthProcessor } = await import('spessasynth_core');
  await BasicSoundBank.ready;
  const bytes = readFileSync(bankPath);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const synth = new SpessaSynthProcessor(24000, { eventsEnabled: false, effectsEnabled: false });
  synth.soundBankManager.addSoundBank(SoundBankLoader.fromArrayBuffer(buffer), 'test');
  await synth.ready;
  const { engine, context, track, session, bank } = engineHarness(fixture(), synth);
  try {
    synth.programChange(0, 19); // Sustaining church organ makes envelope continuity audible.
    synth.controllerChange(0, 11, 127);
    engine.applySound(bank, 0, track, 0);
    synth.noteOn(0, 60, 100);
    function render() {
      const left = new Float32Array(4096);
      const right = new Float32Array(4096);
      for (let frame = 0; frame < left.length; frame += 128)
        synth.process(left, right, frame, 128);
      let sum = 0;
      for (let frame = 1024; frame < left.length; frame++)
        sum += left[frame] ** 2 + right[frame] ** 2;
      return Math.sqrt(sum / (left.length - 1024));
    }
    const audible = render();
    assert.ok(audible > .0001);
    context.currentTime = 1.2;
    engine.setTrackSound(track.id, { ...track.sound, volume: 0 }, 'middle');
    assert.equal(render(), 0);
    engine.syncTrackSound(track);
    const resumed = render();
    assert.ok(resumed > .0001, 'The same held voice must resume without another note-on.');
    engine.setTrackSound(track.id, { ...track.sound, volume: 0 }, 'middle');
    assert.equal(render(), 0);
    context.currentTime = 2.1;
    engine.refreshLiveSound(session);
    assert.ok(render() > .0001, 'Leaving the edited section restores its sibling sound on the held voice.');
  } finally {
    synth.destroy();
  }
});

function measuredFixture(twoFits = false) {
  const { gm } = require(path.join(build, 'core/project.js'));
  const { timingContext } = require(path.join(build, 'core/string-timing.js'));
  const { newStringModel } = require(path.join(build, 'core/modelling.js'));
  const { DEFAULT_ARTICULATION } = require(path.join(build, 'core/articulation.js'));
  const project = createProject(), track = project.tracks[0], digest = 'b'.repeat(64);
  project.bpm = 120;
  track.instrument = gm(36, 'Slap Bass 1');
  track.articulation = { ...DEFAULT_ARTICULATION, blend: 65,
    physical: { ...newStringModel('bass'), enabled: true, presetFirst: true } };
  track.notes = [makeNote(43, 480, 1728, 100), makeNote(45, 3360, 1728, 96)];
  track.stringTiming = { version: 1, digest, rate: 48000, note: track.notes[0].id,
    frames48: 50, low: 90, high: 106, context: timingContext(project, track) };
  if (twoFits) track.stringTimings = [{ note: track.notes[1].id, frames48: 200, low: 90, high: 106 }];
  const plan = buildPlan(project, true, digest);
  const f = engineHarness({ project, track, plan, sound: new LiveSoundState(project, plan) });
  const strokes = [];
  f.bank.routes = { shape: (_, __, { stroke }) => strokes.push({ ...stroke }), boundary() {} };
  const window = f.session.window = { start: 0, end: twoFits ? 3 : 1.5, loopStart: 0, loop: true };
  const events = windowEvents(plan.events, 0, window.end);
  f.session.cursor = new WindowCursor(events, events, window);
  return { ...f, strokes, pump(t) { f.context.currentTime = t; f.engine.pump(f.session); } };
}

test('recovered launches retain the lift and disable timing only for the shortened iteration', () => {
  for (const late of [-.01, 0, 1 / 48000, .06, .2]) {
    const { pump, plan, strokes, commands } = measuredFixture();
    pump(.25 + late);
    pump(1.1);
    pump(1.6);
    assert.deepEqual(strokes.map(s => s.supportDelay48), [late > 0 ? undefined : 50, 50]);
    assert.deepEqual(commands.map(c => [c.type, c.time]), [
      ['on', Math.max(.25, .25 + late)], ['off', 1.15], ['on', 1.75]
    ]);
    assert.equal(plan.events.find(e => e.on).stroke.supportDelay48, 50);
  }
});

test('a clock advance during the pump also bypasses the shortened gate', () => {
  const { pump, strokes, context, session } = measuredFixture();
  session.audio.push({ pump() { context.currentTime = .31; } });
  pump(.2);
  assert.deepEqual(strokes.map(s => s.supportDelay48), [undefined]);
});

test('each live edit bypasses timing and undo restores it on the next full gate', () => {
  const { engine, project, track, pump, strokes } = measuredFixture();
  const saved = JSON.stringify(project), id = track.id;
  const change = (f, value, original) => [() => f(value), () => f(original)];
  let cycle = 0;
  const launch = expected => {
    pump(cycle * 1.5 + .2);
    assert.equal(strokes.length, cycle + 1);
    assert.equal(strokes.at(-1).supportDelay48, expected);
    pump(cycle++ * 1.5 + 1.1);
  };
  for (const [edit, undo] of [
    change(v => { track.sound.volume = v; engine.syncTrackSound(track); }, 75, track.sound.volume),
    change(v => { track.articulation.blend = v; engine.setArticulation(id, track.articulation); }, 60, track.articulation.blend),
    change(v => engine.setTrackSound(id, v), { ...track.sound, volume: 0 }, structuredClone(track.sound)),
    change(v => engine.syncTrackSound(v), { ...track, sound: { ...track.sound, pan: 10 } }, track),
    change(v => engine.setArticulation(id, v), { ...track.articulation, blend: 64 }, track.articulation),
    change(v => engine.setArticulation(id, v), { ...track.articulation, physical: {
      ...track.articulation.physical, presetFirst: false } }, structuredClone(track.articulation)),
    ...track.notes.map(n => change(v => engine.setVelocities(id, new Map([[n.id, v]])), n.velocity + 1, n.velocity)),
    change(v => engine.setMaster(v), project.masterVolume - 1, project.masterVolume),
    change(v => engine.setEffects(v), {}, undefined),
    change(v => engine.setInstrumentEffects(id, v), {}, undefined)
  ]) {
    edit();
    launch(undefined);
    undo();
    launch(50);
  }
  assert.equal(JSON.stringify(project), saved);
});

test('isolated instrument monitor follows both late paths and live edits, preserving loop fits', async () => {
  const { track, session, engine } = measuredFixture();
  const offsets = [];
  let now = 0;
  const monitor = new TrackMonitor(track.id, {
    now: () => now, acquire: async () => [8], release() {}, configure() {}, applySound() {},
    send(_, e) { if (e.on) offsets.push(e.stroke.supportDelay48); }, silence() {}
  }, e => { throw e; });
  await monitor.follow(session);
  for (let i = 0; i < 5; i++) {
    now = i * 1.5 + [.2, .31, .45, .2, .2][i];
    if (i === 3) engine.setArticulation(track.id, { ...track.articulation, blend: 64 });
    if (i === 4) engine.setArticulation(track.id, track.articulation);
    monitor.pump(now + .15);
    now = i * 1.5 + 1.1;
    monitor.pump(now + .15);
  }
  assert.deepEqual(offsets, [50, undefined, undefined, undefined, 50]);
  monitor.close();
});

test('two saved offsets are checked at their own dispatch and a stale phrase affects both', () => {
  const { engine, track, plan, pump, strokes } = measuredFixture(true);
  pump(.31); pump(1.1); // Recover only the first attack.
  pump(1.6); pump(2.6);
  engine.setVelocities(track.id, new Map([[track.notes[0].id, 98]]));
  pump(3.1); pump(4.1);
  pump(4.6); pump(5.6);
  engine.setVelocities(track.id, new Map([[track.notes[0].id, 100]]));
  pump(6.1); pump(7.1);
  pump(7.6); pump(8.6);
  assert.deepEqual(strokes.map(s => s.supportDelay48), [undefined, 200, undefined, undefined, 50, 200]);
  assert.deepEqual(plan.events.filter(e => e.on).map(e => e.stroke.supportDelay48), [50, 200]);
});
