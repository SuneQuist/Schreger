const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const ts = require('typescript');
const { DOMParser } = require('@xmldom/xmldom');
global.DOMParser = DOMParser;

const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { createProject, makeNote, parseProject, PPQ } = require(path.join(build, 'core/project.js'));
const { baseValue, ccFromValue, DEFAULT_VOLUME_CONTROL, exportMidiVolume, importedControls,
  MAX_AUTOMATION_POINTS, migrateLegacyVolume, sampledAutomation, valueAt } = require(path.join(build, 'core/automation.js'));
const { trackGain } = require(path.join(build, 'audio/gain.js'));
const { TempoMap } = require(path.join(build, 'core/tempo.js'));
const { exportMidi } = require(path.join(build, 'export/midi.js'));
const { parseMidi } = require(path.join(build, 'core/import/midi.js'));
const { exportMusicXml } = require(path.join(build, 'export/musicxml.js'));
const { parseMusicXml } = require(path.join(build, 'core/import/musicxml.js'));
const { openImportedScore } = require(path.join(build, 'core/import/placement.js'));

function fixture() {
  const project = createProject();
  project.bars = 8;
  const track = project.tracks[0];
  track.notes = [makeNote(60, 0, PPQ * 3, 83)];
  return { project, track };
}

const point = (tick, value, curve = 'step') => ({ parameter: 'volume', tick, value, curve });
const near = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

test('legacy volume migration preserves smooth, linear and stepped curves without modifying source data', () => {
  for (const volume of [0, 23.5, 80, 100]) {
    for (const curve of ['smooth', 'linear', 'step']) {
      const { project, track } = fixture();
      project.version = 1;
      track.sound.volume = volume;
      track.automation = [point(PPQ, 20, curve), point(PPQ * 2, 95, 'smooth')];
      const original = JSON.stringify(project);
      const loaded = parseProject(original);
      const migrated = loaded.tracks[0];
      assert.equal(loaded.version, 2);
      assert.equal(migrated.sound.volume, 100);
      assert.equal(migrated.sound.volumeControlBase, volume);
      assert.deepEqual(migrated.automation, track.automation);
      for (let tick = 0; tick <= PPQ * 3; tick += 31)
        near(valueAt(migrated.automation, baseValue(migrated.sound, 'volume'), tick), valueAt(track.automation, volume, tick));
      assert.equal(JSON.stringify(project), original);
      assert.deepEqual(parseProject(JSON.stringify(loaded)), loaded);
    }
  }
});

test('legacy projects without volume automation retain the original fader and static playback gain', () => {
  const { project, track } = fixture();
  project.version = 1;
  track.sound.volume = 28;
  track.automation = [{ parameter: 'pan', tick: PPQ, value: 30, curve: 'step' }];
  const loaded = parseProject(JSON.stringify(project)).tracks[0];
  assert.equal(loaded.sound.volume, 28);
  assert.equal(loaded.sound.volumeControlBase, undefined);
  assert.equal(migrateLegacyVolume(track), track);
});

test('legacy migration at the automation point limit adds no points', () => {
  const { project, track } = fixture();
  project.version = 1;
  track.sound.volume = 37;
  track.automation = Array.from({ length: MAX_AUTOMATION_POINTS }, (_, index) => point(index + 1, index % 101));
  const loaded = parseProject(JSON.stringify(project)).tracks[0];
  assert.equal(loaded.automation.length, MAX_AUTOMATION_POINTS);
  assert.equal(loaded.automation[0].tick, 1);
  assert.equal(baseValue(loaded.sound, 'volume'), 37);
});

test('current zero fader survives save and load with a full-volume lane', () => {
  const { project, track } = fixture();
  track.sound.volume = 0;
  track.automation = [point(0, 100)];
  const loaded = parseProject(JSON.stringify(project)).tracks[0];
  assert.equal(loaded.sound.volume, 0);
  assert.deepEqual(loaded.automation, track.automation);
  assert.equal(exportMidiVolume(loaded.sound, 100), 0);
});

test('new lanes use the independent MIDI baseline while legacy initial curves retain their original value', () => {
  const { project, track } = fixture();
  track.sound.volume = 0;
  track.automation = [point(PPQ, 100, 'smooth')];
  const samples = sampledAutomation(track, new TempoMap(project), PPQ * 2);
  assert.equal(samples[0].value, DEFAULT_VOLUME_CONTROL);
  track.sound.volumeControlBase = 20;
  assert.equal(sampledAutomation(track, new TempoMap(project), PPQ * 2)[0].value, 20);
});

test('all imported volume events keep a neutral fader, including a single initial controller and late automation', () => {
  for (const lane of [[point(0, 40)], [point(PPQ, 60)], [point(0, 20), point(PPQ, 90)]]) {
    const imported = importedControls(lane, { volume: DEFAULT_VOLUME_CONTROL });
    assert.equal(imported.sound.volume, 100);
    assert.equal(imported.sound.volumeControlBase, DEFAULT_VOLUME_CONTROL);
    assert.deepEqual(imported.automation, lane);
  }
  const initialXml = importedControls([], { volume: 35, pan: -10 });
  assert.equal(initialXml.sound.volume, 100);
  assert.equal(initialXml.sound.pan, -10);
  assert.deepEqual(initialXml.automation, [point(0, 35)]);
});

test('fader gain stays zero through every repetition count and halves the amplitude at fifty percent', () => {
  for (const voices of [1, 2, 4, 16]) {
    assert.equal(trackGain(0, voices), 0);
    near(trackGain(50, voices), trackGain(100, voices) / 2);
  }
  assert.equal(trackGain(-100), 0);
  assert.equal(trackGain(300), 2);
});

// Exercise the real AudioEngine routing with a synthesizer spy. No audio or
// worklet is simulated; these checks cover the messages sent by the engine.
function engineHarness(overrides = {}) {
  const source = readFileSync(path.resolve('src/audio/engine.ts'), 'utf8')
    .replaceAll('import.meta.env.BASE_URL', "'/'");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(request => overrides[request] ?? (request === 'spessasynth_lib'
    ? { WorkletSynthesizer: class {} }
    : require(path.resolve(build, 'audio', `${request}.js`))), module, module.exports);
  const node = () => ({ gain: { value: 1 }, connect() {}, disconnect() {} });
  const engine = new module.exports.AudioEngine({ currentTime: 0, state: 'running', async resume(){this.currentTime+=.003;},
    createGain: node, createAnalyser: node, destination: node() }, node());
  const commands = [];
  const synth = {
    midiChannels: [{ setSystemParameter: (key, value) => commands.push(['system', key, value]), setDrums: () => {} }],
    controllerChange: (channel, cc, value) => commands.push(['cc', cc, value]),
    pitchWheelRange: () => {}, pitchWheel: () => {}, programChange: () => {}, channelPressure: () => {},
    noteOn: () => {}, noteOff: () => {}
  };
  const { track } = fixture();
  const bank = { id:'generaluser', synth, presets: [track.instrument] };
  engine.banks.set('generaluser', bank);
  return { engine, bank, commands, track };
}

test('engine fader changes affect held automated channels without resetting the CC7 lane', () => {
  const { engine, bank, commands, track } = engineHarness();
  track.automation = [point(0, 100)];
  track.sound.volume = 0;
  engine.applySound(bank, 0, track, 0);
  assert.ok(commands.some(command => command[0] === 'system' && command[1] === 'gain' && command[2] === 0));
  assert.ok(!commands.some(command => command[0] === 'cc' && command[1] === 7));
  engine.sendEvent(bank, 0, { control: point(0, 100) }, 0);
  assert.deepEqual(commands.filter(command => command[0] === 'cc' && command[1] === 7), [['cc', 7, 127]]);
  track.sound.volume = 50;
  engine.applySound(bank, 0, track, 0);
  assert.equal(commands.filter(command => command[0] === 'system' && command[1] === 'gain').at(-1)[2], .5);
  assert.equal(commands.filter(command => command[0] === 'cc' && command[1] === 7).length, 1);
});

test('live MIDI volume changes cannot unmute the zero fader', async () => {
  const { engine, commands, track } = engineHarness();
  track.sound.volume = 0;
  const voice = await engine.openPerformance(track);
  voice.control('volume', 100);
  voice.control('volume', 80);
  assert.deepEqual(commands.filter(command => command[0] === 'system' && command[1] === 'gain'), [['system', 'gain', 0]]);
  voice.close();
});

test('live track fader changes preserve section overrides and scoped changes target only that section', () => {
  const { engine, bank, commands, track } = engineHarness();
  const { LiveSoundState } = require(path.join(build, 'audio/live-sound.js'));
  const other = { ...track, id: `${track.id}:section:local`, sound: { ...track.sound, volume: 70 } };
  track.sections = [
    { id: 'base', name: 'Base', start: 0, duration: PPQ * 2 },
    { id: 'local', name: 'Local', start: PPQ * 2, duration: PPQ * 2, sound: other.sound }
  ];
  const channels = [];
  bank.synth.midiChannels.push({ setSystemParameter: (key, value) => channels.push([key, value]) });
  const plan = { lanes: [
    { track, sourceTrackId: track.id, sectionIds: ['base'], soundOverride: false, voice: 0 },
    { track: other, sourceTrackId: track.id, sectionIds: ['local'], soundOverride: true, voice: 0 }
  ], events: [], end: 4 };
  engine.session = { channels: [{ bank, channel: 0 }, { bank, channel: 1 }], plan,
    start: 0, window: { start: 0, end: 4, loopStart: 0, loop: false }, appliedSound: [track.sound, other.sound],
    liveSound: new LiveSoundState({ ...createProject(), tracks: [track] }, plan) };
  engine.setTrackSound(track.id, { ...track.sound, volume: 0 });
  assert.equal(commands.find(command => command[1] === 'gain')[2], 0);
  assert.equal(channels.length, 0);
  track.sound = { ...track.sound, volume: 0 };
  engine.syncTrackSound(track);
  const globalChanges = commands.filter(command => command[0] === 'system' && command[1] === 'gain').length;
  engine.setTrackSound(track.id, { ...track.sound, volume: 20 }, 'local');
  assert.equal(commands.filter(command => command[0] === 'system' && command[1] === 'gain').length, globalChanges);
  assert.equal(channels.find(command => command[0] === 'gain')[1], .2);
});

test('an analyzer retains its section scope while the SoundFont loads, including a scope change before readiness', async () => {
  for (const changeScope of [false, true]) {
    const calls = [];
    class MonitorSpy {
      setSound(sound, sectionId) { calls.push({ volume: sound.volume, sectionId }); }
      async follow() {}
      close() {}
    }
    class WorkletSpy {
      soundBankManager = { addSoundBank: async () => {} };
      isReady = Promise.resolve();
      connect() {}
      setSystemParameter() {}
      destroy() {}
    }
    const { engine, bank, track } = engineHarness({ './track-monitor': { TrackMonitor: MonitorSpy },
      spessasynth_lib: { WorkletSynthesizer: WorkletSpy } });
    let provideBytes;
    bank.data = { arrayBuffer: () => new Promise(resolve => provideBytes = resolve) };
    let reportReady;
    const ready = new Promise(resolve => reportReady = resolve);
    const connection = engine.openMonitor(track, message => { if (!message) reportReady(); }, 'first');
    if (changeScope)
      engine.setTrackSound(track.id, { ...track.sound, volume: 20 }, 'second');
    provideBytes(new ArrayBuffer(0));
    await ready;
    assert.deepEqual(calls, [{ volume: changeScope ? 20 : track.sound.volume, sectionId: changeScope ? 'second' : 'first' }]);
    connection.close();
  }
});

test('closing a preparing analyzer handles both rejected bank and decoder readiness promises', async () => {
  let created;
  const constructed = new Promise(resolve => created = resolve);
  let destroyed = 0;
  class WorkletSpy {
    rejectReady;
    rejectBank;
    isReady = new Promise((_, reject) => this.rejectReady = reject);
    soundBankManager = { addSoundBank: () => new Promise((_, reject) => this.rejectBank = reject) };
    constructor() { created(); }
    connect() {}
    destroy() {
      destroyed++;
      const error = Error('The synthesizer has been destroyed.');
      this.rejectReady(error);
      this.rejectBank(error);
    }
  }
  const { engine, bank, track } = engineHarness({ spessasynth_lib: { WorkletSynthesizer: WorkletSpy } });
  bank.data = { arrayBuffer: async () => new ArrayBuffer(0) };
  const statuses = [];
  const connection = engine.openMonitor(track, message => statuses.push(message));
  await constructed;
  connection.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(destroyed, 1);
  assert.deepEqual(statuses, ['Preparing selected instrument…']);
  assert.equal(engine.monitorTarget, undefined);
});

test('MIDI encodes fader and controller once, preserves silence, and remains stable through reimport', () => {
  for (const volume of [0, 25, 50, 100]) {
    const { project, track } = fixture();
    track.sound.volume = volume;
    track.automation = [point(0, 100), point(PPQ, 40), point(PPQ * 2, 80)];
    const score = parseMidi(exportMidi(project));
    const part = score.parts[0];
    assert.equal(part.sound.volume, 100);
    const values = part.automation.filter(point => point.parameter === 'volume').map(point => point.value);
    assert.deepEqual(values, track.automation.map(point => exportMidiVolume(track.sound, point.value)));
    const imported = openImportedScore(score, [{ part, instrument: track.instrument }]).project;
    const again = parseMidi(exportMidi(imported)).parts[0];
    assert.deepEqual(again.automation.filter(point => point.parameter === 'volume'), part.automation.filter(point => point.parameter === 'volume'));
    assert.equal(again.sound.volume, 100);
  }
});

test('static MIDI gain uses the existing CC100 baseline and MusicXML folds volume exactly once', () => {
  const { project, track } = fixture();
  track.sound.volume = 25;
  let part = parseMidi(exportMidi(project)).parts[0];
  assert.equal(ccFromValue('volume', part.automation.find(point => point.parameter === 'volume').value), 50);
  track.automation = [point(0, 100), point(PPQ, 50)];
  part = parseMusicXml(exportMusicXml(project)).parts[0];
  assert.equal(part.sound.volume, 100);
  near(part.automation.find(point => point.parameter === 'volume' && point.tick === PPQ).value, exportMidiVolume(track.sound, 50), 1e-5);
});

const renderBankPath = process.env.SCHREGER_TEST_RENDER_SF2 || path.resolve('public/soundfonts/generaluser.sf2');
test('installed SpessaSynth audio is silent at zero, halves amplitude at fifty, and preserves migrated automation', {
  skip: !existsSync(renderBankPath) || !existsSync(path.resolve('node_modules/spessasynth_core/package.json'))
    ? 'Requires the staged GeneralUser SF2 bank and installed spessasynth_core' : false
}, async () => {
  const { BasicSoundBank, SoundBankLoader, SpessaSynthProcessor } = await import('spessasynth_core');
  await BasicSoundBank.ready;
  const bytes = readFileSync(renderBankPath);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { engine } = engineHarness();
  const { project, track } = fixture();
  const tempo = new TempoMap(project);
  const sampleRate = 24000;
  const frameCount = sampleRate;

  async function render(selected) {
    // Disable effects to isolate the gain path from effect tails and modulation.
    // This exercises the real processor and GeneralUser piano sample data.
    const synth = new SpessaSynthProcessor(sampleRate, { eventsEnabled: false, effectsEnabled: false });
    synth.soundBankManager.addSoundBank(SoundBankLoader.fromArrayBuffer(buffer), 'test');
    try {
      await synth.ready;
      synth.programChange(0, 0);
      synth.controllerChange(0, 11, 127);
      const bank = { synth };
      engine.applySound(bank, 0, selected, 0);
      const controls = sampledAutomation(selected, tempo, PPQ * 2).map(control => ({
        frame: Math.round(tempo.secondsAt(control.tick) * sampleRate), control
      }));
      const left = new Float32Array(frameCount);
      const right = new Float32Array(frameCount);
      let next = 0;
      let frame = 0;
      while (frame < frameCount) {
        while (next < controls.length && controls[next].frame <= frame) {
          const point = controls[next++].control;
          engine.sendControl(bank, 0, point.parameter, point.value);
        }
        if (frame === 0) synth.noteOn(0, 60, 96);
        const count = Math.min(128, frameCount - frame, (controls[next]?.frame ?? frameCount) - frame);
        synth.process(left, right, frame, count);
        frame += count;
      }
      return [left, right];
    } finally {
      synth.destroy();
    }
  }

  track.automation = [point(0, 100), point(PPQ / 2, 35), point(PPQ, 90)];
  const full = await render({ ...track, sound: { ...track.sound, volume: 100 } });
  const boosted = await render({ ...track, sound: { ...track.sound, volume: 200 } });
  const half = await render({ ...track, sound: { ...track.sound, volume: 50 } });
  const silent = await render({ ...track, sound: { ...track.sound, volume: 0 } });
  let peak = 0;
  let halfError = 0;
  for (let channel = 0; channel < 2; channel++) {
    for (let frame = 0; frame < frameCount; frame++) {
      peak = Math.max(peak, Math.abs(full[channel][frame]));
      halfError = Math.max(halfError, Math.abs(half[channel][frame] - full[channel][frame] * .5));
      near(boosted[channel][frame], 2 * full[channel][frame], 1e-6);
      assert.equal(silent[channel][frame], 0);
    }
  }
  assert.ok(peak > .0001, 'The reference render must contain audible sample data.');
  assert.ok(halfError < peak * 1e-5, `Fader amplitude mismatch: ${halfError} at peak ${peak}`);

  const legacy = { ...track, sound: { ...track.sound, volume: 33.5 },
    automation: [point(PPQ / 2, 80, 'smooth'), point(PPQ, 25, 'linear')] };
  // The old engine used unity gain and its fader value as the initial CC7.
  const reference = { ...legacy, sound: { ...legacy.sound, volume: 100 },
    automation: [point(0, legacy.sound.volume), ...legacy.automation] };
  const before = await render(reference);
  const after = await render(migrateLegacyVolume(legacy));
  assert.deepEqual(after, before, 'Migration must preserve every rendered sample of the original curve.');
});
