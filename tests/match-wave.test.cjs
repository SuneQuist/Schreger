const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = process.env.STUDIO_TEST_BUILD || path.resolve('.test-build');
const { compareWave } = require(path.join(build, 'audio/match-wave.js'));

function clip(fn, rate = 48000, seconds = .224) {
  const left = Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => fn(i / rate, i));
  return { left, right: left, rate };
}

function attack(t) {
  if (t <= .01 || t >= .21) return 0;
  const time = t - .01;
  return Math.exp(-14 * time) * (.4 * Math.sin(2 * Math.PI * 98 * time)
    + .18 * Math.sin(2 * Math.PI * 3111 * time));
}

test('alignment keeps the sign of the waveform and ignores global recording gain', () => {
  const a = clip(attack);
  const late = clip(t => -.0625 * attack(t - .005));
  const saved = late.left.slice();
  assert.deepEqual(compareWave(a, a), { correlation: 1, lagMs: 0, envelopeError: 0 });
  for (const [x, y, lag] of [[a, late, 5], [late, a, -5]]) {
    const result = compareWave(x, y);
    assert.equal(result.lagMs, lag);
    assert.equal(result.correlation, -1);
    assert.ok(result.envelopeError < 1e-8);
  }
  assert.deepEqual(late.left, saved);
});

test('recordings with unlike sample rates line up by time and retain their attack', () => {
  for (const rate of [44100, 96000]) {
    const result = compareWave(clip(attack), clip(t => .4 * attack(t - .003), rate));
    assert.ok(result.correlation > .998);
    assert.equal(result.lagMs, 3);
    assert.ok(result.envelopeError < .005);
  }
});

test('stereo alignment does not fold anti-phase channels to silence and agrees with direct sample products', () => {
  const rate = 8000, seconds = .76;
  const a = clip(t => attack(t) + attack(t - .49), rate, seconds);
  a.right = a.left.map(x => -x);
  const b = clip(t => attack(t + .004) + attack(t - .491), rate, seconds + .01);
  b.right = b.left.map((x, i) => -x + .02 * Math.sin(i * .7));
  const energy = c => c.left.reduce((total,x,i) => total + x*x + c.right[i]**2, 0);
  let cross = 0, lag = 0;
  for (let k = -64; k <= 64; k++) {
    let v = 0;
    for (let i = Math.max(0, -k); i < Math.min(a.left.length, b.left.length - k); i++) {
      v += a.left[i] * b.left[i+k] + a.right[i] * b.right[i+k];
    }
    if (Math.abs(v) > Math.abs(cross)) { cross = v; lag = k; }
  }
  const result = compareWave(a,b);
  assert.equal(result.lagMs, 1000 * lag / rate);
  assert.ok(Math.abs(result.correlation - cross / Math.sqrt(energy(a) * energy(b))) < 1e-10);
  assert.ok(result.envelopeError > .01 && result.envelopeError < 1);
});

test('bounded alignment cannot shift an unmatched hit out of the comparison', () => {
  const hit = (at, seconds = .1) => clip((_,i) => i === at ? 1 : 0, 8000, seconds);
  assert.equal(compareWave(hit(20), hit(84)).lagMs, 8);
  assert.equal(compareWave(hit(20), hit(85)).correlation, 0);
  assert.equal(compareWave(hit(10,.02), hit(27,.02)).correlation, 0);
  const burst = clip((_,i) => i === 3 || i === 82 ? 1 : 0, 8000, .1);
  const result = compareWave(hit(42), burst);
  assert.ok(Math.abs(result.correlation - Math.SQRT1_2) < 1e-9);
  assert.ok(result.envelopeError > .4);
  const acrossSeam = compareWave(hit(3967, 12), hit(4010, 12));
  assert.equal(acrossSeam.lagMs, 43 / 8);
  assert.equal(acrossSeam.correlation, 1);
});

test('silence, sparse attacks and invalid waveform inputs have explicit results', () => {
  const a = clip(attack), silent = clip(() => 0);
  assert.deepEqual(compareWave(silent, silent), { correlation: 0, lagMs: 0, envelopeError: 0 });
  assert.deepEqual(compareWave(a, silent), { correlation: 0, lagMs: 0, envelopeError: 1 });
  assert.ok(compareWave(a, clip(t => attack(t - .12))).envelopeError > .5);
  assert.throws(() => compareWave(a, clip(() => NaN)), /invalid audio/);
  assert.throws(() => compareWave(a, { ...a, rate: 0 }), /Invalid comparison/);
  assert.throws(() => compareWave(a, { ...a, right: new Float32Array(2) }), /Invalid comparison/);
});
