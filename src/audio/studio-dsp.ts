import { cleanMix, type MixEffects } from '../core/mix';

interface Transport {
  start: number;
  seed: number;
  volume: number;
}
export interface StudioMessage {
  settings?: MixEffects;
  transport?: Transport;
  volume?: number;
  stop?: boolean;
  close?: boolean;
}

// A small parallel colour path. Keep strong highs out of the nonlinear
// branch before generating a second harmonic, leaving the dry attack intact.
class Transformer {
  private p1 = 0;
  private p2 = 0;
  private p3 = 0;
  private p4 = 0;
  private bias = 0;
  private cutoff: number;
  private servo: number;
  constructor(rate: number) {
    this.cutoff = 1 - Math.exp(-2 * Math.PI * Math.min(2900 / rate, .068));
    this.servo = 1 - Math.exp(-2 * Math.PI * 14 / rate);
  }

  reset() { this.p1 = this.p2 = this.p3 = this.p4 = this.bias = 0; }

  sample(x: number, colour: number, texture: number) {
    this.p1 += this.cutoff * (x - this.p1);
    this.p2 += this.cutoff * (this.p1 - this.p2);
    this.p3 += this.cutoff * (this.p2 - this.p3);
    this.p4 += this.cutoff * (this.p3 - this.p4);
    // Bounded asymmetric residual with slow DC rejection. Tape modulation
    // multiplies the signal itself, so no free-running noise leaks into rests.
    const square = this.p4 * this.p4;
    const even = square / (1 + square);
    this.bias += this.servo * (even - this.bias);
    return x === 0 ? 0 : x + colour * (even - this.bias) + texture * this.p3;
  }
}

// Independent from the master hiss seed and the audio context's clock.
// Instrument inserts receive no transport start, so advance only with sound.
// Both channels share one modulation signal, preserving the stereo image.
class AnalogueTexture {
  private l: Transformer;
  private r: Transformer;
  private seed = 1;
  private noise = 0;
  private filtered = 0;
  private phase = 0;
  private from = 0;
  private to = 0;
  private rateStep: number;
  private cutoff: number;
  private silent = true;
  left = 0;
  right = 0;

  constructor(rate: number) {
    this.l = new Transformer(rate);
    this.r = new Transformer(rate);
    this.rateStep = 1 / (.58 * rate);
    this.cutoff = 1 - Math.exp(-2 * Math.PI * Math.min(4800 / rate, .11));
  }

  reset(seed = 1) {
    this.seed = seed >>> 0 || 1;
    this.phase = this.from = this.noise = this.filtered = 0;
    this.to = .65;
    this.l.reset(); this.r.reset();
    this.silent = true;
  }

  sample(a: number, b: number, colour: number, grain: number, drift: number) {
    if (!a && !b) {
      this.left = this.right = 0;
      // Preserve filter history at isolated zero crossings.
      if (this.silent) { this.l.reset(); this.r.reset(); }
      this.silent = true;
      return;
    }
    this.silent = false;
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    const noise = this.seed / 2147483648 - 1;
    this.noise += this.cutoff * (noise - this.noise);
    this.filtered += this.cutoff * (this.noise - this.filtered);
    if ((this.phase += this.rateStep) >= 1) {
      this.phase -= 1;
      this.from = this.to;
      this.to = noise;
    }
    const t = this.phase * this.phase * (3 - 2 * this.phase);
    const gain = 1 + drift * (this.from + t * (this.to - this.from));
    const texture = grain * this.filtered;
    this.left = gain * this.l.sample(a, colour, texture);
    this.right = gain * this.r.sample(b, colour, texture);
  }
}

// One stereo delay line for linked tape speed, and a separate stereo history
// for the short room. No allocations in the sample loop.
export class StudioDSP {
  private size: number;
  private left: Float32Array;
  private right: Float32Array;
  private roomL: Float32Array;
  private roomR: Float32Array;
  private position = 0;
  private env = 0;
  private highL = 0;
  private highR = 0;
  private lowL = 0;
  private lowR = 0;
  private settings = cleanMix;
  private start = Infinity;
  private seed = 1;
  private volume = 0;
  private delayDepth = 0;
  private hissGain = 0;
  private cutoff: number;
  private bass: number;
  private analogue?: AnalogueTexture;

  constructor(private rate: number) {
    this.size = Math.ceil(rate * .08);
    this.left = new Float32Array(this.size);
    this.right = new Float32Array(this.size);
    this.roomL = new Float32Array(this.size);
    this.roomR = new Float32Array(this.size);
    this.cutoff = 1 - Math.exp(-2 * Math.PI * 3700 / rate);
    this.bass = 1 - Math.exp(-2 * Math.PI * 95 / rate);
  }

  update(m: StudioMessage) {
    if (m.settings) {
      this.settings = m.settings;
      if (m.settings.transformer || m.settings.grain || m.settings.drift) {
        if (!this.analogue) {
          this.analogue = new AnalogueTexture(this.rate);
          this.analogue.reset();
        }
      } else this.analogue = undefined;
    }
    if (m.volume !== undefined) this.volume = m.volume;
    if (m.stop || m.transport) {
      this.analogue?.reset(m.transport?.seed);
      this.left.fill(0); this.right.fill(0);
      this.roomL.fill(0); this.roomR.fill(0);
      this.position = this.env = this.lowL = this.lowR = this.highL = this.highR = this.hissGain = 0;
      this.start = Infinity;
    }
    if (m.transport) {
      this.start = Math.round(m.transport.start * this.rate);
      this.seed = m.transport.seed >>> 0 || 1;
      this.volume = m.transport.volume;
    }
  }

  process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frame: number) {
    const s = this.settings, rate = this.rate, size = this.size;
    const cab = (s.cabinet ?? 0) * .01, mic = (s.mic ?? 0) * .01;
    const drive = (s.harmonics ?? 0) * .01, room = (s.room ?? 0) * .01;
    const analogue = this.analogue;
    const transformer = (s.transformer ?? 0) * .007;
    const grain = (s.grain ?? 0) * .0016, drift = (s.drift ?? 0) * .0008;
    const cross = (s.crosstalk ?? 0) * .0012;
    const wow = (s.wow ?? 0) * .01, flutter = (s.flutter ?? 0) * .01;
    const hiss = (s.hiss ?? 0) * .000023 * this.volume;
    const tap1 = Math.round(rate * .011), tap2 = Math.round(rate * .017);
    const tap3 = Math.round(rate * .031), tap4 = Math.round(rate * .043);
    for (let i = 0; i < l.length; i++) {
      let a = l[i], b = r[i];
      const p = this.position;
      const elapsed = frame + i - this.start;
      if (drive) {
        this.env += (Math.max(Math.abs(a), Math.abs(b)) - this.env) * .006;
        const g = 1 + 8 * drive * Math.min(1, this.env * 5);
        a += drive * (Math.tanh(g * a) / g - a);
        b += drive * (Math.tanh(g * b) / g - b);
      }
      if (analogue) {
        analogue.sample(a, b, transformer, grain, drift);
        a = analogue.left; b = analogue.right;
      }
      if (cab || mic) {
        this.highL += (a - this.highL) * this.cutoff;
        this.highR += (b - this.highR) * this.cutoff;
        this.lowL += (a - this.lowL) * this.bass;
        this.lowR += (b - this.lowR) * this.bass;
        a += (cab * .93 + mic * .36) * (this.highL - a) - (cab * .88 + mic * .55) * this.lowL;
        b += (cab * .93 + mic * .36) * (this.highR - b) - (cab * .88 + mic * .55) * this.lowR;
      }
      if (room) {
        const h = p + size;
        const u = .21 * this.roomL[(h - tap1) % size] + .12 * this.roomR[(h - tap3) % size];
        const v = .20 * this.roomR[(h - tap2) % size] + .13 * this.roomL[(h - tap4) % size];
        this.roomL[p] = a + .93 * v;
        this.roomR[p] = b + .93 * u;
        a += room * u; b += room * v;
      }
      this.left[p] = a; this.right[p] = b;
      // Delay modulation changes playback speed without sending a pitch bend.
      const moving = !!(wow || flutter);
      this.delayDepth += ((moving ? 1 : 0) - this.delayDepth) * .002;
      if (moving || this.delayDepth > .00001) {
        const phase = 2 * Math.PI * Math.max(0, elapsed) / rate;
        const lag = rate * (.0024 + .0018 * wow * Math.sin(.61 * phase)
          + .00010 * flutter * Math.sin(7.7 * phase + .25 * Math.sin(1.7 * phase)));
        const offset = Math.floor(lag), part = lag - offset;
        const j = (p + size - offset) % size, k = (j + size - 1) % size;
        a += this.delayDepth * (this.left[j] * (1 - part) + this.left[k] * part - a);
        b += this.delayDepth * (this.right[j] * (1 - part) + this.right[k] * part - b);
      }
      const bleed = cross * (b - a);
      a += bleed; b -= bleed;
      if (elapsed >= 0 && this.volume > 0) {
        this.hissGain += (hiss - this.hissGain) * .004;
        if (this.hissGain > 1e-10) {
          this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
          a += this.hissGain * (this.seed / 2147483648 - 1);
          this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
          b += this.hissGain * (this.seed / 2147483648 - 1);
        }
      }
      outL[i] = a; outR[i] = b;
      this.position = (p + 1) % size;
    }
  }
}
