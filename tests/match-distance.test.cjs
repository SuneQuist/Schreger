const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { describeMatch, compareMatch } = require(path.join(build, 'audio/match-distance.js'));

const whole = [{ start: 0, end: .5 }];
const pair = [{ start: 0, end: .25 }, { start: .25, end: .5 }];
const sine = (time, hz) => Math.sin(2 * Math.PI * hz * time);
const strike = time => .6 * sine(time, 98) * Math.exp(-3 * time)
  + .24 * sine(time, 3136) * Math.exp(-7 * time);

function clip(signal, rate = 44100) {
  const left = Float32Array.from({ length: rate / 2 }, (_, i) => signal(i / rate));
  return { left, right: left, rate };
}

test('reference match ignores overall gain and stereo polarity and compares frequencies in Hz', () => {
  const target = describeMatch(clip(strike), whole);
  const quiet = clip(time => strike(time) * .03);
  quiet.right = quiet.left.map(sample => -sample);
  assert.deepEqual(compareMatch(target, target), { error: 0, perWindow: [0] });
  assert.ok(compareMatch(target, describeMatch(quiet, whole)).error < 1e-6);
  for (const rate of [22050, 48000, 96000]) {
    assert.ok(compareMatch(target, describeMatch(clip(strike, rate), whole)).error < .01);
  }
});

test('matching distinguishes the same energy played at different parts of a strike', () => {
  const bright = time => .5 * sine(time, 100) + .4 * sine(time, 3000);
  const dark = time => .5 * sine(time, 100);
  const early = describeMatch(clip(time => time < .05 ? bright(time) : dark(time)), whole);
  const late = describeMatch(clip(time => time >= .45 ? bright(time) : dark(time)), whole);
  const sustain = describeMatch(clip(dark), whole);
  const release = describeMatch(clip(time => dark(time) * Math.exp(-10 * time)), whole);
  assert.ok(compareMatch(early, late).error > .04);
  assert.ok(compareMatch(sustain, release).error > .1);
  const burst = hz => describeMatch(clip(time =>
    time >= .164 && time < .176 ? sine(time, hz) : 0), whole);
  assert.ok(compareMatch(burst(300), burst(3600)).error > .5);
});

test('matching preserves individual note dynamics and discounts very quiet windows', () => {
  const phrase = (level, hz = 220) => describeMatch(clip(time =>
    time < .25 ? sine(time, 110) : level * sine(time, hz)), pair);
  const result = compareMatch(phrase(1), phrase(.5));
  assert.ok(result.perWindow[0] < 1e-6);
  assert.ok(result.perWindow[1] > .05);
  assert.ok(result.error > .01);
  assert.ok(compareMatch(phrase(1), phrase(1, 880)).error > .1);
  assert.ok(compareMatch(phrase(.0001), phrase(.0001, 880)).error < .001);
});

test('short, clipped and silent windows stay finite and missing attacks cost more than a close match', () => {
  const windows = [
    { start: 0, end: 1 / 48000 },
    { start: .005, end: .022 },
    { start: .03, end: .28 },
    { start: .48, end: .58 },
    { start: .7, end: .8 }
  ];
  const audio = describeMatch(clip(strike), windows);
  const silent = describeMatch(clip(() => 0), windows);
  const result = compareMatch(audio, silent);
  assert.equal(compareMatch(silent, silent).error, 0);
  assert.ok(result.error > .95);
  assert.equal(result.perWindow.length, windows.length);
  assert.equal(result.perWindow.at(-1), 0);
  assert.ok(result.perWindow.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  assert.throws(() => compareMatch(audio, describeMatch(clip(strike), whole)), /same note windows/);
  assert.throws(() => describeMatch(clip(() => NaN), whole), /invalid audio/);
});
