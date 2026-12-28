import type { FretSettings } from '../core/physical';

// Contact resonance, retained fraction of rebound speed and surface drag.
// These are relative, deliberately bounded profiles.
const surfaces = {
  steel: [1.18, .98, .73], nickel: [.96, .91, .86], brass: [.84, .83, 1.12], wood: [.46, .52, 1.5]
} as const;

// A single distributed contact near the next few frets. Modal x and y
// have energy units, so displacement uses x / frequency ratio. The pickup
// observes these modes separately and cannot move the contact location.
export class FretContact {
  private weights: Float64Array;
  private position: Float64Array;
  private active = 0;
  private clearance: number;
  private inverseNorm = 0;
  private step = 1;
  private frequency: number;
  private drag: number;
  private recover: number;
  private stored = 0;
  private lastGap = 0;
  private band = 0;
  private edge = 0;
  private smoothing: number;
  private colour: number;
  // Diagnostics for isolated model tests, independent of the output gain.
  impacts = 0;

  constructor(settings: FretSettings, rate: number, ratios: Float64Array, openClearance: number,
    fret: number, direction: number, pressure: number, hardness: number, roughness: number, contiguous = false) {
    const [elasticity, rebound, texture] = surfaces[settings.material];
    const rigid = (.45 + settings.hardness / 105) * elasticity * hardness;
    const axis = Math.max(.07, direction);
    this.clearance = openClearance * (.54 + fret * .0035) / axis;
    this.frequency = Math.min(.60, 2 * Math.PI * 1950 * rigid / rate) * Math.sqrt(pressure);
    this.recover = (.15 + settings.restitution * .0083) ** 2 * rebound ** 2;
    this.drag = Math.min(.9, settings.friction / 100 * texture * roughness);
    this.colour = Math.min(1.6, rigid);
    this.smoothing = 1 - Math.exp(-2 * Math.PI * Math.min(.28, 4300 * rigid / rate));
    // Last mode is an independent sympathetic neighbour. It does not hit
    // this fret. A softer crown presents a wider contact patch.
    const count = ratios.length - 1;
    this.weights = new Float64Array(count);
    this.position = new Float64Array(count);
    const point = Math.PI * (.84 + .0013 * fret);
    for (let i=0; i<count; i++) {
      const n = i + 1 + (contiguous ? 0 : 3 * Math.max(0, i - count + 4) ** 2);
      const weight = Math.sin(n * point) / (1 + (n / (9 + 12 * rigid)) ** 2);
      this.weights[i] = weight;
      this.position[i] = weight / ratios[i];
    }
  }

  tune(step: number, audible: number) {
    this.step = step;
    if (audible === this.active) return;
    this.active = audible;
    let norm = 0;
    for (let i=0; i<audible; i++) norm += this.weights[i] ** 2;
    this.inverseNorm = norm > 0 ? 1 / Math.sqrt(norm) : 0;
  }

  // This method never allocates. The displacement test is the only modal
  // pass on a free string. Only approaching or compressed strings need the
  // velocity and reaction passes.
  scatter(x: Float64Array, y: Float64Array, release: number, surfaceNoise: number) {
    let displacement = 0;
    for (let i=0; i<this.active; i++) displacement += x[i] * this.position[i];
    const gap = displacement * release - this.clearance;
    const last = this.lastGap;
    this.lastGap = gap;
    let impulse = 0;
    if (gap > 0) {
      if (last <= 0) this.impacts++;
      // Mean positive penetration along this step, including the fraction
      // before first touch. Only positive penetration can apply a force.
      const depth = last > 0 ? (last + gap) * .5 : .5 * gap * gap / (gap - last);
      let speed = 0;
      for (let i=0; i<this.active; i++) speed += this.weights[i] * y[i];
      speed *= this.inverseNorm;
      const spring = this.frequency * Math.min(1.2, Math.sqrt(depth * 3500));
      const compression = depth * this.inverseNorm / this.step;
      const damping = .08 + .36 * (1 - this.recover) + .4 * this.drag;
      const force = spring * (spring * compression + damping * Math.max(0, speed));
      // The reaction changes kinetic energy by J² - 2 J v along a unit
      // modal projection. Bound the impulse J by recoverable elastic work.
      // No energy can be borrowed from an earlier contact or from noise.
      const incoming = Math.max(0, speed);
      const recoverable = this.stored + incoming * incoming * this.recover;
      const limit = speed + Math.sqrt(recoverable + (speed < 0 ? speed * speed : 0));
      impulse = Math.min(force, Math.max(0, limit));
      // If the impact crosses zero velocity within the sample, only the
      // incoming part can store energy. The outgoing part withdraws it.
      const outgoing = Math.max(0, speed - impulse);
      const work = impulse * (2 * speed - impulse);
      const loss = (incoming * incoming - outgoing * outgoing) * (1 - this.recover);
      this.stored = Math.max(0, this.stored + work - loss);
      const reaction = impulse * this.inverseNorm;
      for (let i=0; i<this.active; i++) y[i] -= this.weights[i] * reaction;
    } else this.stored = 0;
    // Band-limit the short mechanical tick separately from the returned
    // vibration. Surface noise is driven only by the actual contact force.
    this.band += this.smoothing * (impulse - this.band);
    this.edge += this.smoothing * .19 * (this.band - this.edge);
    return this.colour * (this.band - this.edge + this.band * this.drag * surfaceNoise);
  }
}
