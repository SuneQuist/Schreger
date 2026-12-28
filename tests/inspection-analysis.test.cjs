const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const load = name => require(path.join(process.env.STUDIO_TEST_BUILD || path.resolve('.test-build'), name + '.js'));
const {
  auditionGain, inspectStage, inspectionWindows, powerDb, prepareAudition, stageEvolution, stageTiming
} = load('audio/inspection-analysis');
const { spectrumFrames } = load('audio/spectrum');

const sine = (hz, time) => Math.sin(2 * Math.PI * hz * time);
const options = { pitchHz: 98, lowHz: 3000, highHz: 3300 };

function signal(sample, rate = 48000, duration = .224, opposite = false) {
  const left = Float32Array.from({ length: Math.round(rate * duration) }, (_, index) => sample(index / rate, index));
  const right = opposite ? left.map(value => -value) : left;
  const audio = { sampleRate: rate, length: left.length, numberOfChannels: 2, getChannelData: ch => ch ? right : left };
  return { name: 'Test signal', audio, onsetMs: 0 };
}

function near(value, expected, tolerance) {
  assert.ok(Math.abs(value - expected) < tolerance, value + ' differs from ' + expected);
}

test('inspection includes first and last samples and weights every frame boundary equally', () => {
  const length = 12013;
  for (const index of [0, 1, 960, 1920, length - 1]) {
    const samples = new Float32Array(length);
    samples[index] = 1;
    const { power, step } = spectrumFrames(samples, samples, 48000);
    // Single impulse has identical power in every bin. The transform
    // excludes DC and Nyquist, whose combined share is 2 / FFT size.
    near(power.reduce((sum, value) => sum + value, 0) * length, 1 - 2 * step / 48000, 1e-10);
  }
});

test('inspection measures calibrated absolute power, shares and brightness across rates and polarities', () => {
  for (const rate of [44100, 48000, 96000]) {
    const source = signal(time => .4 * sine(98, time) + .2 * sine(3136, time), rate, .5, true);
    const row = inspectStage(source, options);
    near(row.rms ** 2, .1, 1e-6);
    near(row.level, -10, 1e-4);
    near(row.bandPower, .02, .0002);
    near(row.bandShare, .2, .003);
    near(row.highShare, .2, .003);
    near(row.centroid, .8 * 98 + .2 * 3136, 3);
    near(row.harmonics[31], .02, .0003);
    const alternative = inspectStage(source, { ...options, pitchHz: 196 });
    near(alternative.harmonics[15], .02, .0003);
    assert.equal(alternative.level, row.level);
  }
});

test('inspection compares unequal attack and sustain lengths as mean power, with harmonic resolution limits', () => {
  const stage = signal(time => .4 * sine(98, time) + (time < .08 ? .2 : .1) * sine(98 * 32, time));
  const attack = inspectStage(stage, { ...options, endMs: 40 });
  const sustain = inspectStage(stage, { ...options, startMs: 80, endMs: 180 });
  near(sustain.bandDb - attack.bandDb, -6.02, .1);
  assert.equal(attack.resolved, false);
  assert.deepEqual(attack.harmonics, []);
  assert.ok(sustain.resolved);
  assert.equal(sustain.edgeSensitive, false);
  const lowTone = signal(time => .4 * sine(98, time));
  const weak = inspectStage(lowTone, { ...options, startMs: 80, endMs: 180 });
  assert.equal(weak.edgeSensitive, true);
  const { frames, frameMs } = stageEvolution(stage, 98, 0, 224);
  assert.ok(frames.length > 10);
  assert.equal(frames[0].centreMs, frameMs / 2);
  near(frames.at(-1).centreMs, 224 - frameMs / 2, .01);
  near(powerDb(frames.at(-1).harmonics[31] / frames[0].harmonics[31]), -6.02, .01);
  assert.equal(stageEvolution(stage, 98, 0, 10).frames[0].resolved, false);
  assert.throws(() => inspectStage(stage, { ...options, startMs: 345 }), /window/);
  assert.throws(() => inspectStage(stage, { ...options, highHz: 2500 }), /frequency/);
});

test('inspection respects supplied onsets and supports acoustic alignment, custom windows and release', () => {
  const stage = signal(time => time >= .02 ? Math.cos(2 * Math.PI * 200 * time) : 0);
  const detected = { ...stage, onsetMs: undefined };
  assert.equal(stageTiming(detected).onsetMs, 20);
  assert.equal(stageTiming(stage).onsetMs, 0);
  const first = { ...options, endMs: 10 };
  assert.equal(inspectStage(stage, first).peak, 0);
  assert.equal(inspectStage(detected, first).peak, 1);
  assert.equal(inspectStage(detected, { ...first, align: false }).peak, 0);
  const custom = inspectStage(detected, { ...options, startMs: 22.5, endMs: 29.5 });
  assert.equal(custom.end - custom.first, .007 * 48000);
  assert.deepEqual(inspectionWindows(224, 190).slice(-2), [
    { name: 'Late sustain', startMs: 180, endMs: 224 },
    { name: 'Release', startMs: 190, endMs: 224 }
  ]);
  assert.equal(inspectionWindows(50, 100).at(-1).name, 'Early vibration');
});

test('inspection reports unresolved 5 ms rises without a false drop in a short last block', () => {
  const constant = signal(() => .6, 48000, .1001);
  const timing = stageTiming(constant);
  assert.equal(timing.riseMs, 0);
  assert.equal(timing.blockMs, 5);
  assert.equal(timing.dropMs, null);
  const slow = stageTiming(signal(time => time < .02 ? .2 : time < .08 ? 1 : .01));
  assert.equal(slow.riseMs, 20);
  assert.equal(slow.dropMs, 60);
  const silent = inspectStage(signal(() => 0), options);
  assert.equal(silent.riseMs, null);
  assert.equal(silent.bandDb, -Infinity);
  assert.equal(auditionGain(silent, [silent], true), 0);
  assert.throws(() => inspectStage(signal(() => NaN), options), /invalid/);
});

test('inspection audition matching preserves headroom, source samples and stereo polarity', () => {
  const tone = signal(time => .01 * sine(200, time), 48000, .2, true);
  const pulse = signal((_, index) => index === 1200 ? 1 : 0);
  const quiet = inspectStage(tone, options);
  const transient = inspectStage(pulse, options);
  const rows = [quiet, transient];
  const gain = auditionGain(quiet, rows, true);
  const peakGain = auditionGain(transient, rows, true);
  near(gain * quiet.rms, peakGain * transient.rms, 1e-12);
  assert.ok(peakGain * transient.peak <= .880001);
  assert.equal(auditionGain(quiet, rows, false), 1);

  const original = tone.audio.getChannelData(0).slice();
  const previous = globalThis.AudioBuffer;
  try {
    globalThis.AudioBuffer = class {
      constructor({ numberOfChannels, length }) {
        this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      }
      getChannelData(index) { return this.channels[index]; }
    };
    const copy = prepareAudition(tone.audio, quiet, gain);
    near(copy.getChannelData(0)[310], -copy.getChannelData(1)[310], 1e-7);
    near(copy.getChannelData(0)[310], original[310] * gain, 1e-7);
    assert.equal(copy.getChannelData(0)[0], 0);
    assert.deepEqual(tone.audio.getChannelData(0), original);
  } finally {
    if (previous) globalThis.AudioBuffer = previous;
    else delete globalThis.AudioBuffer;
  }
});
