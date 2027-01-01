import type { Coefficients } from '../core/processing';

export const db = (linear: number) => linear > 0 ? 20 * Math.log10(linear) : -Infinity;
export const amplitude = (decibels: number) => 10 ** (decibels / 20);
const lufs = (power: number) => power > 1e-14 ? -.691 + 10 * Math.log10(power) : -Infinity;

// Two channels, direct form II transposed. Coefficients are normalized to a0.
export class StereoBiquad {
  private l1 = 0;
  private l2 = 0;
  private r1 = 0;
  private r2 = 0;
  left = 0;
  right = 0;
  constructor(readonly c: Coefficients) {}
  reset() { this.l1 = this.l2 = this.r1 = this.r2 = 0; }
  filter(l: number, r: number) {
    const c = this.c;
    this.left = c[0] * l + this.l1;
    this.right = c[0] * r + this.r1;
    this.l1 = c[1] * l - c[3] * this.left + this.l2;
    this.r1 = c[1] * r - c[3] * this.right + this.r2;
    this.l2 = c[2] * l - c[4] * this.left;
    this.r2 = c[2] * r - c[4] * this.right;
  }
}

// Stereo K-weighting. Bilinear transforms of the pre-filter and RLB stage
// reproduce the BS.1770 reference response at 48 kHz and adapt to other rates.
export class KWeight {
  private shelf: StereoBiquad;
  private highpass: StereoBiquad;
  constructor(rate: number) {
    const k = Math.tan(Math.PI * 1681.974450955533 / rate);
    const h = 10 ** (3.999843853973347 / 20);
    const mid = h ** .4996667741545416;
    const t = k / .7071752369554196;
    const n = 1 + t + k * k;
    this.shelf = new StereoBiquad([
      (h + mid * t + k * k) / n, 2 * (k * k - h) / n, (h - mid * t + k * k) / n,
      2 * (k * k - 1) / n, (1 - t + k * k) / n
    ]);
    const p = Math.tan(Math.PI * 38.13547087602444 / rate), u = p / .5003270373238773;
    const a = 1 + u + p * p;
    this.highpass = new StereoBiquad([1, -2, 1, 2 * (p * p - 1) / a, (1 - u + p * p) / a]);
  }
  reset() { this.highpass.reset(); this.shelf.reset(); }
  power(l: number, r: number) {
    this.shelf.filter(l, r);
    const hp = this.highpass;
    hp.filter(this.shelf.left, this.shelf.right);
    return hp.left * hp.left + hp.right * hp.right;
  }
}

// 4x polyphase interpolation. The actual sample supplies phase 0, the
// remaining phases are normalized Blackman-windowed sinc kernels. This is
// an estimate of reconstruction peaks, not a certified hardware meter.
export const PEAK_TAPS = 16;
function phase(fraction: number) {
  const values = new Float64Array(PEAK_TAPS);
  let sum = 0;
  for (let i = 0; i < PEAK_TAPS; i++) {
    const distance = i - (PEAK_TAPS / 2 - 1 + fraction);
    const x = Math.PI * distance, w = x / (PEAK_TAPS / 2);
    values[i] = Math.sin(x) / x * (.42 + .5 * Math.cos(w) + .08 * Math.cos(2 * w));
    sum += values[i];
  }
  for (let i = 0; i < PEAK_TAPS; i++) values[i] /= sum;
  return values;
}
const a = phase(.25), b = phase(.5), c = phase(.75);
export class Peak4x {
  private left = new Float64Array(2 * PEAK_TAPS);
  private right = new Float64Array(2 * PEAK_TAPS);
  private cursor = 0;
  reset() {
    this.left.fill(0);
    this.right.fill(0);
    this.cursor = 0;
  }
  // Keep the most recent reconstruction window even when nobody reads
  // true peak, so opening the display mid-note never pads it with silence.
  push(l: number, r: number) {
    const { left, right, cursor } = this;
    left[cursor] = left[cursor + PEAK_TAPS] = l;
    right[cursor] = right[cursor + PEAK_TAPS] = r;
    this.cursor = (cursor + 1) & (PEAK_TAPS - 1);
  }
  next(l: number, r: number) {
    this.push(l,r);
    const { left, right } = this;
    let la = 0, lb = 0, lc = 0, ra = 0, rb = 0, rc = 0;
    for (let i = 0; i < PEAK_TAPS; i++) {
      const x = left[this.cursor + i], y = right[this.cursor + i];
      la += x * a[i]; lb += x * b[i]; lc += x * c[i];
      ra += y * a[i]; rb += y * b[i]; rc += y * c[i];
    }
    return Math.max(Math.abs(la), Math.abs(lb), Math.abs(lc), Math.abs(ra),
      Math.abs(rb), Math.abs(rc), Math.abs(l), Math.abs(r));
  }
}

// 100 ms hops, 400 ms windows (75% overlap), 3 s short-term. Integrated
// gating uses a fixed-size 0.1 LU histogram, storing the actual energy in
// each bin rather than a rounded level. Memory stays bounded in long sessions.
export class Loudness {
  private step: number;
  private window = new Float64Array(30);
  private blocks = 0;
  private samples = 0;
  private total = 0;
  private energy = new Float64Array(1201);
  private count = new Float64Array(1201);
  private integratedPower = 0;
  private integratedBlocks = 0;
  momentary = -Infinity;
  shortTerm = -Infinity;
  constructor(rate: number) {
    this.step = Math.round(rate * .1);
  }
  reset() {
    this.window.fill(0); this.energy.fill(0); this.count.fill(0);
    this.blocks = this.samples = this.total = this.integratedPower = this.integratedBlocks = 0;
    this.momentary = this.shortTerm = -Infinity;
  }
  add(power: number) {
    this.total += power;
    if (++this.samples < this.step) return;
    this.window[this.blocks % 30] = this.total / this.step;
    this.total = this.samples = 0;
    this.blocks++;
    let rolling = 0, block = 0;
    for (let i = 0; i < 30; i++) {
      const v = this.window[(this.blocks + 29 - i) % 30];
      rolling += v;
      if (i < 4) block += v;
    }
    this.momentary = lufs(block / 4);
    this.shortTerm = lufs(rolling / 30);
    if (this.blocks < 4 || this.momentary < -70) return;
    const bin = Math.min(1200, Math.round((this.momentary + 70) * 10));
    this.integratedBlocks++;
    this.integratedPower += block / 4;
    this.energy[bin] += block / 4;
    this.count[bin]++;
  }
  integrated() {
    if (!this.integratedBlocks) return -Infinity;
    const threshold = lufs(this.integratedPower / this.integratedBlocks) - 10;
    const first = Math.min(1200, Math.max(0, Math.round((threshold + 70) * 10)));
    let power = this.integratedPower, blocks = this.integratedBlocks;
    for (let i = 0; i < first; i++) {
      power -= this.energy[i];
      blocks -= this.count[i];
    }
    return blocks ? lufs(power / blocks) : -Infinity;
  }
}
