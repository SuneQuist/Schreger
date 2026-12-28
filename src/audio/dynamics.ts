import type { CompressorSettings, LimiterSettings } from '../core/processing';
import { amplitude, db, Peak4x } from './levels';

const timeStep = (rate: number, ms: number) => 1 - Math.exp(-1000 / (ms * rate));

export class Compressor {
  private threshold = 0;
  private slope = 0;
  private knee = 0;
  private attack = 1;
  private release = 1;
  private mix = 0;
  private mixTarget = 0;
  private makeup = 1;
  private makeupTarget = 1;
  private smooth: number;
  private sidechain = 0;
  private bassL = 0;
  private bassR = 0;
  reduction = 0;

  constructor(private rate: number) {
    this.smooth = timeStep(rate, 4);
  }
  set(s: CompressorSettings, initial: boolean) {
    this.threshold = s.threshold;
    this.slope = 1 - 1 / s.ratio;
    this.knee = s.knee;
    this.attack = timeStep(this.rate, s.attack);
    this.release = timeStep(this.rate, s.release);
    this.sidechain = 1 - Math.exp(-2 * Math.PI * s.sidechain / this.rate);
    this.mixTarget = s.enabled ? s.mix / 100 : 0;
    // Auto makeup offsets half the theoretical gain reduction at full scale.
    const extra = s.autoMakeup ? Math.min(18, -.5 * s.threshold * this.slope) : 0;
    this.makeupTarget = amplitude(s.makeup + extra);
    if (initial) this.reset();
  }
  reset() {
    this.bassL = this.bassR = this.reduction = 0;
    this.mix = this.mixTarget;
    this.makeup = this.makeupTarget;
  }
  gain(left: number, right: number) {
    this.mix += this.smooth * (this.mixTarget - this.mix);
    if (this.mix < 1e-7 && !this.mixTarget) {
      this.reduction = 0;
      return 1;
    }
    this.makeup += this.smooth * (this.makeupTarget - this.makeup);
    // Filter only the stereo-linked detector. The parallel dry path keeps
    // the same phase and sample position as the compressed path.
    if (this.sidechain) {
      this.bassL += (left - this.bassL) * this.sidechain;
      this.bassR += (right - this.bassR) * this.sidechain;
      left -= this.bassL;
      right -= this.bassR;
    } else this.bassL = this.bassR = 0;
    const over = db(Math.max(Math.abs(left), Math.abs(right))) - this.threshold;
    const half = this.knee / 2;
    const target = this.slope * (over <= -half ? 0 : over >= half ? over : (over + half) ** 2 / (2 * this.knee));
    this.reduction += (target - this.reduction) * (target > this.reduction ? this.attack : this.release);
    return 1 + this.mix * (amplitude(-this.reduction) * this.makeup - 1);
  }
}

// A stereo-linked lookahead limiter. A monotonic queue holds every peak
// until its delayed waveform has left the lookahead window. Hold a few
// extra samples around an interpolated peak to keep the gain nearly
// constant across its reconstruction kernel.
export class Limiter {
  private peak = new Peak4x();
  private bufferL: Float64Array;
  private bufferR: Float64Array;
  private levels: Float64Array;
  private times: Float64Array;
  private head = 0;
  private tail = 0;
  private clock = 0;
  private smoothWindow: Float64Array;
  private windowLength = 1;
  private windowSum = 1;
  private detectorGain = 1;
  private gain = 1;
  private preGain = 1;
  private preTarget = 1;
  private delay = 0;
  private oldDelay = 0;
  private transition = 1;
  private smooth: number;
  private fadeStep: number;
  private truePeak = false;
  private ceiling = 1;
  private release = 1;
  private enabled = false;
  private mix = 0;
  private target = 0;
  left = 0;
  right = 0;
  reduction = 0;

  constructor(private rate: number) {
    const n = Math.ceil(rate * .02) + 64;
    this.bufferL = new Float64Array(n);
    this.bufferR = new Float64Array(n);
    this.smoothWindow = new Float64Array(n).fill(1);
    this.levels = new Float64Array(n);
    this.times = new Float64Array(n);
    this.smooth = timeStep(rate, 3);
    this.fadeStep = 1 / Math.round(.008 * rate);
  }

  set(settings: LimiterSettings | undefined, initial: boolean) {
    this.enabled = !!settings?.enabled;
    this.target = this.enabled ? 1 : 0;
    if (settings) {
      const lookahead = Math.round(settings.lookahead * this.rate / 1000);
      this.truePeak = settings.truePeak;
      // In true-peak mode, keep the full interpolation kernel plus a
      // short gain ramp even when the optional lookahead control is zero.
      const delay = lookahead + (this.truePeak ? 32 : 0);
      const length = Math.max(1, lookahead + (this.truePeak ? 16 : 0));
      if (this.windowLength !== length) {
        this.windowLength = length;
        this.windowSum = 0;
        const n = this.smoothWindow.length;
        for (let i = 1; i <= length; i++) this.windowSum += this.smoothWindow[(this.clock + n - i) % n];
      }
      if (delay !== this.delay) {
        this.oldDelay = this.transition > .5 ? this.delay : this.oldDelay;
        this.transition = 0;
        this.delay = delay;
      }
      this.preTarget = amplitude(settings.input + settings.ceiling - settings.threshold);
      this.ceiling = amplitude(settings.ceiling);
      this.release = timeStep(this.rate, settings.release);
    }
    if (initial) this.reset();
  }

  reset() {
    this.peak.reset();
    this.bufferL.fill(0); this.bufferR.fill(0);
    this.head = this.tail = this.clock = this.reduction = 0;
    this.gain = this.transition = this.detectorGain = 1;
    this.smoothWindow.fill(1);
    this.windowSum = this.windowLength;
    this.preGain = this.preTarget;
    this.mix = this.target;
  }

  private bound(x: number) {
    return Math.max(-this.ceiling, Math.min(this.ceiling, x));
  }

  next(l: number, r: number) {
    if (!this.enabled && !this.mix) {
      this.left = l;
      this.right = r;
      this.reduction = 0;
      return;
    }
    const t = this.clock++, n = this.bufferL.length;
    this.preGain += this.smooth * (this.preTarget - this.preGain);
    const a = l * this.preGain, b = r * this.preGain;
    this.bufferL[t % n] = a;
    this.bufferR[t % n] = b;
    const peak = this.truePeak ? this.peak.next(a, b) : Math.max(Math.abs(a), Math.abs(b));
    const hold = (this.transition < 1 ? Math.max(this.delay, this.oldDelay) : this.delay) + (this.truePeak ? 10 : 0);
    while (this.head < this.tail && this.times[this.head % n] < t - hold) this.head++;
    while (this.head < this.tail && this.levels[(this.tail - 1) % n] <= peak) this.tail--;
    this.times[this.tail % n] = t;
    this.levels[this.tail++ % n] = peak;
    const max = this.levels[this.head % n];
    const goal = Math.min(1, this.ceiling * (this.truePeak ? .989 : 1) / Math.max(1e-9, max));
    this.detectorGain = goal < this.detectorGain ? goal : this.detectorGain + this.release * (goal - this.detectorGain);
    // Average only values that already account for the delayed peak. The
    // ramp completes in time and its slope has a bound even at high levels.
    this.windowSum += this.detectorGain - this.smoothWindow[(t + n - this.windowLength) % n];
    this.smoothWindow[t % n] = this.detectorGain;
    this.gain = Math.min(1, Math.max(1e-14, this.windowSum / this.windowLength));
    const index = (t + n - this.delay) % n;
    let x = this.bufferL[index], y = this.bufferR[index];
    if (this.transition < 1) {
      this.transition = Math.min(1, this.transition + this.fadeStep);
      const old = (t + n - this.oldDelay) % n;
      x += (1 - this.transition) * (this.bufferL[old] - x);
      y += (1 - this.transition) * (this.bufferR[old] - y);
    }
    this.mix = this.enabled ? Math.min(1, this.mix + this.fadeStep) : Math.max(0, this.mix - this.fadeStep);
    this.reduction = -db(this.gain) * this.mix;
    this.left = l + (x * this.gain - l) * this.mix;
    this.right = r + (y * this.gain - r) * this.mix;
    if (this.enabled) {
      this.left = this.bound(this.left);
      this.right = this.bound(this.right);
    } else if (this.mix === 0) this.reset();
  }
}
