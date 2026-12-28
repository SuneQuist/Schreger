import type { MixEffects } from '../core/mix';

// Centre, relative bandwidth, contact decay in ms, held friction, lift.
const profiles = {
  pick:   [3600, .61, 13, .035, .36],
  hammer: [1450, .78, 20, .008, .22],
  breath: [2400, .54, 60, .52, .12],
  bow:    [1250, .48, 41, .32, .25]
};
export class Mechanics {
  private held = new Map<number, number>();
  private rng = 1;
  private impact = 0;
  private sustain = 0;
  private low = 0;
  private high = 0;
  private followerL = 0;
  private followerR = 0;
  private frame = 0;
  private strike = 0;
  private amount = 0;
  private attack = 0;
  private fall = 0;
  constructor(private rate: number, public settings: MixEffects) {
    this.attack = 1 - Math.exp(-1 / (.0015 * rate));
    this.fall = 1 - Math.exp(-1 / (.022 * rate));
  }

  press(id: number, velocity: number, seed: number) {
    const strength = velocity / 127;
    const legato = this.held.size > 0;
    this.held.set(id, this.frame);
    this.rng = (seed || ((id % 128 + 1) * 65537 + velocity * 31 + Math.imul(++this.strike, 0x9e3779b9))) >>> 0 || 1;
    this.impact = Math.max(this.impact, (.2 + .8 * strength) * (legato ? .73 : 1));
    this.sustain = .3 + .7 * strength;
  }
  lift(id: number) {
    const start = this.held.get(id);
    if (start === undefined) return;
    this.held.delete(id);
    const duration = (this.frame - start) / this.rate;
    const lift = profiles[this.settings.profile ?? 'pick'][4];
    this.impact = Math.max(this.impact, lift * (.45 + .55 * this.sustain) / (1 + duration * 1.8));
  }
  clear(channel: number) {
    for (const id of this.held.keys()) if (Math.floor(id / 128) === channel) this.held.delete(id);
    if (!this.held.size) this.impact = this.followerL = this.followerR = 0;
  }

  process(left: Float32Array, right: Float32Array, start = 0, count = left.length) {
    const fx = this.settings;
    const [centre, spread, decay, friction] = profiles[fx.profile ?? 'pick'];
    const target = (fx.noise ?? 0) * .0032;
    const freq = Math.min(.25 * this.rate, centre * 2 ** (((fx.brightness ?? 50) - 50) / 40));
    const a = 1 - Math.exp(-2 * Math.PI * freq * (1 - spread) / this.rate);
    const b = 1 - Math.exp(-2 * Math.PI * freq * (1 + spread) / this.rate);
    const release = Math.exp(-1000 / (this.rate * decay * 2 ** (((fx.tail ?? 50) - 50) / 30)));
    const held = this.held.size ? friction * this.sustain : 0;
    this.frame += count;
    if (!held && this.impact < .00001) return;
    for (let i = start; i < start + count; i++) {
      let x = this.rng;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      this.rng = x;
      const white = x / 2147483648;
      this.low += a * (white - this.low);
      this.high += b * (white - this.high);
      this.amount += .01 * (target - this.amount);
      const noise = (this.high - this.low) * this.amount * (held + this.impact);
      this.impact *= release;
      // Track the actual dry signal, including expression, pan and fader gain.
      const l = Math.abs(left[i]), r = Math.abs(right[i]);
      this.followerL += (l - this.followerL) * (l > this.followerL ? this.attack : this.fall);
      this.followerR += (r - this.followerR) * (r > this.followerR ? this.attack : this.fall);
      if (l) left[i] += noise * this.followerL;
      if (r) right[i] += noise * this.followerR;
    }
  }
}
