import { activeStroke, replacesSample, type Stroke } from './articulation';
import type { Touch } from './feel';

// Modal approximation of a stiff, damped string. Each pair is displacement
// and quadrature velocity. Moving the fret changes the rotation rate of the
// existing modes, so a connected gesture needn't trigger a new sample.
const MODES = 18;
const TAU = 2 * Math.PI;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

// Pitched energy, brightness, extra loss per second, contact, collision,
// excitation rise (ms), centre of contact spectrum (Hz).
const profiles = {
  normal:   [0, 0, 0, 0, 0, 0, 0],
  finger:   [1, .17, .05, .13, .18, 8, 970],
  pick:     [.94, .72, .4, .64, .28, 1.6, 3700],
  slap:     [.89, .95, 1.05, 1.15, 1.15, .65, 1950],
  pop:      [1.12, 1, .6, .86, .9, .48, 4800],
  dead:     [.49, .74, 48, 1.82, .81, .55, 1640],
  hammer:   [.65, .21, .5, .26, .31, 3.2, 1750],
  pull:     [.76, .38, .24, .12, .12, 4.8, 1230],
  tap:      [.57, .41, 1.28, .65, .45, .97, 2300],
  slide:    [.81, .22, .23, .06, .12, 7, 1010],
  palmMute: [.82, .27, 8.5, .33, .09, 2.3, 1720]
} as const;

// Read the same resolved controller state as the sample voice. No additional
// pitch wheels or controllers are sent, including for polyphonic slides.
export interface StringChannel {
  midiControllers: Readonly<Int16Array>;
  systemParameters: { gain: number; isMuted: boolean; fineTune: number };
  midiParameters: { pitchWheel: number; pitchWheelRange: number; pressure: number };
}

class Resonator {
  private x = new Float64Array(MODES + 1);
  private y = new Float64Array(MODES + 1);
  private re = new Float64Array(MODES + 1);
  private im = new Float64Array(MODES + 1);
  private decay = new Float64Array(MODES + 1);
  private ratios = new Float64Array(MODES + 1);
  private age = 0;
  private fundamental: number;
  private lastFrequency = -1;
  private sourceInterval: number;
  private glide: number;
  private stretch: number;
  private rng: number;
  private noise = 0;
  private low = 0;
  private body = 0;
  private collision = 0;
  private force: number;
  private impact: number;
  private scrape: number;
  private noiseCut: number;
  private buzz: number;
  private rise: number;
  private release = 1;
  private releaseRate = 1;
  private envelope = 0;
  private volume: number;
  private t60: number;
  private response: number;
  private strikeDecay: number;
  private buzzDecay: number;
  private contactDecay: number;
  private scrapeDecay: number;
  private previous: number | undefined;
  private filter = 0;
  private readonly liftRate: number;
  readonly id: number;
  readonly stringId: string;
  constructor(private rate: number, public channel: number, public key: number,
    velocity: number, stroke: Stroke, touch?: Touch, old?: Resonator) {
    this.id = channel * 128 + key;
    this.stringId = stroke.stringId;
    const { kind, settings: s, from } = stroke;
    const [level, bright, loss, contact, buzz, rise, centre] = profiles[kind];
    this.rng = (s.variation ? stroke.seed : 65537 * key + velocity) || 1;
    // The same impulse excites the modes, displaces the fundamental, drives
    // contact and crosses the fret threshold. No independent pitch lottery.
    const impulse = Math.min(1.48, (velocity / 127) ** .88 * (.4 + s.strength / 83) *
      (1 + this.white() * .23 * s.variation / 100));
    this.force = impulse;
    const fret = Math.min(24, stroke.fret);
    const gauge = clamp(2 ** ((36 - stroke.open) / 19), .48, 1.78);
    const tension = gauge ** 2 * 2 ** ((stroke.open - 36) / 6);
    const stiffness = (.000018 + .00045 * (s.stiffness / 100) ** 2) *
      gauge ** 2 * 2 ** (fret / 8) / clamp(tension, .62, 1.65);
    const position = .049 + .386 * s.position / 100;
    const colour = clamp(.15 + bright * .6 + .34 * impulse + (touch?.tone ?? 0) * .007, .1, 1.35);
    const damping = .46 + .25 * gauge + s.damping ** 2 * .00045 + loss;
    const linked = from !== undefined;
    const retain = linked ? s.legato / 100 : 0;
    this.fundamental = hz(key + (touch?.pitch ?? 0) / 100);
    this.sourceInterval = linked ? (from - key) / 12 : 0;
    this.glide = rate * (kind === 'slide' && linked ? Math.min(.19, stroke.duration * .7, .042 + .011 * Math.abs(from - key)) :
      linked ? .003 : 0);
    this.stretch = (.0008 + .012 * buzz * impulse * impulse) / Math.sqrt(gauge);
    this.strikeDecay = Math.exp(-1 / (rate * .026));
    this.volume = replacesSample(stroke) ? 1 : s.blend / 100;
    this.t60 = Math.min(14, 8 / damping + .14);
    this.liftRate = Math.exp(-1 / (rate * (.008 + .022 * (1 - s.damping / 100)) * (1 + (touch?.release ?? 0) / 100)));
    this.rise = 1 - Math.exp(-1000 / (rate * rise * (1 + (touch?.attack ?? 0) / 100)));
    const residual = (stroke.fromVelocity ?? velocity) / 127 * Math.exp(-damping * (stroke.fromAge ?? 0));
    // A linked attack after Normal (or at a seek) has no model history.
    // Reconstruct its decayed fundamental instead of a fresh pluck.
    for (let i = 0; i < MODES; i++) {
      const n = i + 1;
      this.ratios[i] = n * Math.sqrt((1 + stiffness * n * n) / (1 + stiffness));
      const lossRate = damping * (1 + (n - 1) * (.095 + s.damping * .0024 + (kind === 'palmMute' ? .74 : 0))) +
        n * n * .046 / colour + .18 * impulse;
      this.decay[i] = Math.exp(-lossRate / (rate * (1 + (touch?.decay ?? 0) / 100)));
      const pluck = Math.sin(n * position * Math.PI) / Math.sin(position * Math.PI);
      const shape = pluck / n ** (2.12 - colour * .43) * Math.exp(-(n - 1) * .07 / colour);
      const attack = .045 * level * impulse * shape * (linked ? (kind === 'slide' ? .04 : .34) * (1 - retain * .55) : 1);
      const energy = retain * (old?.release ?? 1);
      this.y[i] = attack + energy * (old ? old.y[i] : .041 * residual * shape / n);
      this.x[i] = old ? energy * old.x[i] : 0;
    }
    // A weak sympathetic mode couples a nearby open string when its first
    // four partials coincide with the current pitch. It decays independently.
    const ratio = hz(stroke.neighbour ?? stroke.open) / this.fundamental;
    const partial = clamp(Math.round(1 / ratio), 1, 4);
    this.ratios[MODES] = ratio;
    this.decay[MODES] = Math.exp(-(.92 + damping * .75) / rate);
    this.y[MODES] = .0023 * impulse * Math.exp(-14 * Math.abs(1 - ratio * partial));
    this.impact = .075 * contact * impulse * s.contact / 100;
    this.buzz = buzz * s.buzz / 100 * impulse;
    this.scrape = .036 * impulse * s.friction / 100 * (kind === 'slide' && linked ?
      Math.min(1.3, .25 + Math.abs(from - key) * .09) : kind === 'pull' ? .38 : .065);
    this.noiseCut = 1 - Math.exp(-TAU * centre * (.63 + .54 * impulse) / rate);
    this.contactDecay = Math.exp(-1 / (rate * (kind === 'dead' ? .022 : kind === 'pop' ? .006 : .011)));
    this.scrapeDecay = Math.exp(-1 / Math.max(rate * .018, this.glide * .68));
    this.buzzDecay = Math.exp(-1 / (rate * (.017 + .047 * impulse)));
    this.response = 1 - Math.exp(-TAU * 1260 / rate);
    if (old) {
      this.envelope = retain * old.envelope;
      this.filter = old.filter * old.release * retain;
    }
  }
  private white() {
    let v = this.rng;
    v ^= v << 13; v ^= v >>> 17; v ^= v << 5;
    this.rng = v;
    return v / 2147483648;
  }
  releaseKey(fast = false) {
    this.releaseRate = Math.min(this.releaseRate, fast ? Math.exp(-1 / (.0018 * this.rate)) : this.liftRate);
  }
  private tune(freq: number) {
    if (Math.abs(freq - this.lastFrequency) < .00004) return;
    this.lastFrequency = freq;
    for (let n = 0; n <= MODES; n++) {
      const w = TAU * freq * this.ratios[n] / this.rate;
      const r = this.decay[n];
      this.re[n] = Math.cos(w) * r;
      this.im[n] = Math.sin(w) * r;
      if (w >= .94 * Math.PI) this.x[n] = this.y[n] = 0;
    }
  }
  render(ch: StringChannel, master: number, [left, right]: Float32Array[], start: number, count: number) {
    const cc = ch.midiControllers, param = ch.midiParameters, system = ch.systemParameters;
    const bend = (param.pitchWheel - 8192) * param.pitchWheelRange / 8192;
    const target = this.fundamental * 2 ** ((bend + system.fineTune / 100) / 12);
    const pan = clamp(cc[10] / 16256, 0, 1) * Math.PI / 2;
    const gain = system.isMuted ? 0 : master * system.gain * this.volume *
      ((cc[7] / 12800) * (cc[11] / 16256)) ** 2 * (cc[67] >= 8192 ? .72 : 1);
    const tone = 1 - Math.exp(-TAU * (480 + 16000 * (cc[74] / 16256) ** 2) / this.rate);
    const l = gain * Math.cos(pan), r = gain * Math.sin(pan);
    const mod = cc[1] / 16256 * .012 + param.pressure / 127 * .003;
    const { x, y, re, im } = this;
    for (let i = start; i < start + count; i++, this.age++) {
      if (!(this.age % 16)) {
        const t = this.age < this.glide ? this.age / this.glide : 1;
        const slide = 1 - t * t * (3 - 2 * t);
        const vibrato = mod ? mod * Math.sin(this.age * TAU * 5.3 / this.rate) : 0;
        this.tune(target * 2 ** (this.sourceInterval * slide) * (1 + this.stretch + vibrato));
      }
      this.stretch *= this.strikeDecay;
      let wave = 0;
      for (let n = 0; n <= MODES; n++) {
        const a = x[n] * re[n] + y[n] * im[n];
        y[n] = y[n] * re[n] - x[n] * im[n];
        x[n] = a;
        wave += a;
      }
      const noise = this.white();
      this.noise += this.noiseCut * (noise - this.noise);
      this.low += this.response * .46 * (noise - this.low);
      const band = this.noise - this.low;
      // One-sided nonlinear contact at the fret. Differentiate displacement
      // beyond the clearance to avoid adding DC to the resonating string.
      const collision = Math.max(0, wave - .026 / (.56 + this.force));
      const edge = collision - (this.previous ?? 0);
      this.previous = collision;
      this.collision += this.response * (edge * 16 - this.collision);
      this.body += this.response * (this.low - this.body);
      const sound = wave + this.buzz * (this.collision + .014 * band) +
        this.impact * (band + .62 * this.body) + this.scrape * band;
      this.buzz *= this.buzzDecay;
      this.impact *= this.contactDecay;
      this.scrape *= this.scrapeDecay;
      this.envelope += this.rise * (1 - this.envelope);
      this.release *= this.releaseRate;
      this.filter += tone * (sound - this.filter);
      const value = this.filter * this.envelope * this.release;
      left[i] += l * value;
      right[i] += r * value;
    }
    return this.release > .00008 && this.age < this.t60 * this.rate;
  }
}

// Bounded polyphony, keyed by physical string, independent of channel leases.
// The same engine is used for audition, transport, analyzer and WAV capture.
export class BassModel {
  private voices: Resonator[] = [];
  constructor(private rate: number) {}
  get size() { return this.voices.length; }
  press(channel: number, key: number, velocity: number, stroke: Stroke, touch?: Touch) {
    if (stroke.sampleOnly || !stroke.settings.enabled || !stroke.settings.blend || !velocity) return;
    let previous: Resonator | undefined;
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const other = this.voices[i];
      if (other.stringId !== stroke.stringId) continue;
      if (!previous && stroke.from === other.key) {
        previous = other;
        this.voices.splice(i, 1);
      } else other.releaseKey(true);
    }
    if (!activeStroke(stroke)) return;
    if (this.voices.length >= 96) this.voices.shift();
    this.voices.push(new Resonator(this.rate, channel, key, velocity, stroke, touch, previous));
  }
  lift(channel: number, key: number) {
    for (const voice of this.voices) if (voice.id === channel * 128 + key) voice.releaseKey();
  }
  clear(channel: number) {
    for (let i = this.voices.length - 1; i >= 0; i--)
      if (this.voices[i].channel === channel) this.voices.splice(i, 1);
  }
  render(channels: readonly StringChannel[], master: number, slots: Map<number, number>,
    outputs: Float32Array[][], start: number, frames: number) {
    for (let i = this.voices.length - 1; i >= 0; i--) {
      const voice = this.voices[i];
      const channel = channels[voice.channel];
      if (!channel || !voice.render(channel, master, outputs[slots.get(voice.channel) ?? 0], start, frames))
        this.voices.splice(i, 1);
    }
  }
}
