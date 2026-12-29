import { stringStrain, tuneModes } from './string-excitation';
import type { FretDiagnostics } from './fret-contact';
import type { PhysicalSettings } from '../core/physical';

// Offline tap. Each pair is an additive left/right buffer in the caller's
// clock. Keep all extra oscillators and per-strike reports off the live path.
export interface BassProbe {
  free: Float32Array[];
  vibration: Float32Array[];
  pickup: Float32Array[];
  circuitIn?: Float32Array[];
  excitation: StringExcitation[];
}

export interface StringExcitation {
  key: number;
  open: number;
  fret: number;
  course: number;
  velocity: number;
  gesture: string;
  position: number; // fraction of the vibrating length
  riseMs: number; // amplitude envelope time constant
  displacement: number; // signed first-mode coordinates, relative units
  speed: number;
  modes: number;
  highestHz: number;
  impacts: number;
  evolving: boolean;
  frets: boolean;
  spatial: boolean;
  electronics: boolean;
  partials: { n: number; hz: number; energy: number; loss: number; weight: number }[];
  diagnostics?: StringDiagnostics;
}

interface ProbeOptions {
  quality?: PhysicalSettings['quality'];
  velocityPickup?: boolean;
  y: Float64Array; // actual velocity coordinates. Never transfer this view.
  contact?: FretDiagnostics;
  fretEnabled: boolean;
  impact?: number;
}

export interface ModalFrame {
  ms: number;
  fundamental: number;
  active: number;
  actual: Float32Array;
  free: Float32Array;
}

export interface StringDiagnostics {
  quality?: PhysicalSettings['quality'];
  velocityPickup?: boolean;
  allocated: number;
  aliasLimitHz: number;
  initialEnergy: number;
  bandwidthHz: number;
  peakDisplacement: number;
  peakVelocity: number;
  contact?: FretDiagnostics;
  fretEnabled: boolean;
  impact?: number;
  frames: ModalFrame[];
}

// Sum the modal coordinates with unit weights for a diagnostic signal.
// The free bank replays the *same* initial state, pitch, hand damping and
// note-off, without subsequent fret impulses or energy exchange at the
// bridge. The live bank is read only. Differences therefore include both
// contact and coupling. Neither sum is a microphone measurement.
export class StringProbe {
  private x: Float64Array;
  private y: Float64Array;
  private atStrike?: Float64Array;
  private fundamental = 0;
  private active = 0;
  private rate = 0;
  private age = 0;
  private next = 0;
  constructor(x: Float64Array, y: Float64Array, private report?: StringExcitation, private options?: ProbeOptions) {
    this.x = x.slice();
    this.y = y.slice();
  }

  // The unforced observer must not inherit pitch changes caused by
  // reactions in the live string. Follow the same controller clock with
  // the energy of the free bank, including its own anti-alias boundary.
  private freeRe?: Float64Array;
  private freeIm?: Float64Array;
  private lastPitch = -1;
  private strain = 0;
  freePitch(age: number, pitch: number, shift: number, rate: number, harmonics: Float64Array, ratios: Float64Array,
    decay: Float64Array, compliance: number, release: number, changed?: boolean) {
    if (!(age % 64)) this.strain = stringStrain(this.x, this.y, harmonics, ratios, compliance, release);
    const freq = pitch * (shift + this.strain);
    if (Math.abs(freq - this.lastPitch) < .00004 && !changed) return;
    this.lastPitch = freq;
    this.freeRe ??= new Float64Array(ratios.length);
    this.freeIm ??= new Float64Array(ratios.length);
    tuneModes(freq, rate, ratios, decay, this.x, this.y, this.freeRe, this.freeIm);
  }

  tune(freq: number, audible: number, rate: number, harmonics: Float64Array,
    ratios: Float64Array, decay: Float64Array, pickup?: Float64Array) {
    // Apply the same alias guard to the free bank on every retune, including
    // the independent sympathetic mode at the end of the arrays.
    const last = harmonics.length;
    if (!this.freeRe) {
      for (let i=audible; i<last; i++) this.x[i] = this.y[i] = 0;
      if (freq * ratios[last] >= .47 * rate) this.x[last] = this.y[last] = 0;
    }
    this.fundamental = freq;
    this.active = audible;
    this.rate = rate;
    const report = this.report;
    if (!report || report.partials.length || report.modes === 0) return;
    report.displacement = this.x[0];
    report.speed = this.y[0];
    report.modes = audible;
    report.highestHz = audible ? ratios[audible - 1] * freq : 0;
    let initialEnergy = 0;
    for (let i=0; i<audible; i++) {
      const energy = this.x[i] ** 2 + this.y[i] ** 2;
      initialEnergy += energy;
      report.partials.push({
        n: harmonics[i], hz: freq * ratios[i], energy,
        loss: -rate * Math.log(decay[i]), weight: pickup?.[i] ?? 1
      });
    }
    if (!this.options) return;
    const { quality, velocityPickup, contact, fretEnabled, impact } = this.options;
    // In this normalization x = frequency ratio * displacement, while y
    // is velocity in the model's normalized time. Multiplying x by the
    // ratio again would overstate high-mode energy. Exclude the neighbour.
    let remaining = .95 * initialEnergy, bandwidthHz = 0;
    for (const mode of report.partials) {
      if (remaining <= 0) break;
      bandwidthHz = mode.hz;
      remaining -= mode.energy;
    }
    const atStrike = this.atStrike = harmonics.map(n => Math.sin(n * Math.PI * report.position));
    let peakDisplacement = 0, speed = 0;
    // Reconstruct the released string on a grid, including the strike
    // position itself. Distances are not calibrated in millimetres.
    const steps = Math.max(128, 4 * (harmonics[audible-1] || 0));
    for (let j=0; j<steps; j++) {
      let displacement = 0;
      for (let i=0; i<audible; i++) {
        const weight = j ? Math.sin(Math.PI * j * harmonics[i] / steps) : atStrike[i];
        displacement += weight * this.x[i] / ratios[i];
        if (!j) speed += weight * this.y[i];
      }
      peakDisplacement = Math.max(peakDisplacement, Math.abs(displacement));
    }
    report.diagnostics = {
      quality, velocityPickup, allocated:last, aliasLimitHz:.47 * rate, initialEnergy, bandwidthHz, peakDisplacement,
      peakVelocity:Math.abs(speed), contact, fretEnabled, impact, frames:[]
    };
    this.snapshot(report.diagnostics, this.x, this.y);
  }

  // At most about 200 frames per strike over two seconds. Sample densely
  // near onset, where impact and pitch change quickly. Exact first-contact
  // snapshots come from the contact solver, independently of this cadence.
  private snapshot(d: StringDiagnostics, live: Float64Array, speed: Float64Array) {
    const ms = this.age * 1000 / this.rate;
    const count = this.report!.modes;
    const actual = new Float32Array(count), free = new Float32Array(count);
    for (let n=0; n<count; n++) {
      actual[n] = live[n] ** 2 + speed[n] ** 2;
      free[n] = this.x[n] ** 2 + this.y[n] ** 2;
    }
    d.frames.push({ms, fundamental:this.fundamental, active:this.active, actual, free});
    this.next = this.age + Math.max(1, Math.round(this.rate * (ms < 20 ? .0005 : ms < 200 ? .003 : .02)));
  }

  sample(probe: BassProbe, i: number, re: Float64Array, im: Float64Array, live: Float64Array,
    sensed: number, release: number, l: number, r: number, impacts: number) {
    const {x, y} = this;
    re = this.freeRe ?? re;
    im = this.freeIm ?? im;
    let free = 0, raw = 0;
    for (let n=0; n<x.length; n++) {
      const a = x[n] * re[n] + y[n] * im[n];
      y[n] = y[n] * re[n] - x[n] * im[n];
      x[n] = a;
      free += a;
      raw += live[n];
    }
    const d = this.report?.diagnostics;
    if (d && this.options && this.atStrike) {
      const speed = this.options.y;
      let velocity = 0;
      for (let n=0; n<this.active; n++) velocity += speed[n] * this.atStrike[n];
      d.peakVelocity = Math.max(d.peakVelocity, Math.abs(velocity));
      if (++this.age >= this.next && this.age <= 2 * this.rate) this.snapshot(d, live, speed);
    }
    if (this.report) this.report.impacts = impacts;
    const left = l * release, right = r * release;
    probe.free[0][i] += left * free;
    probe.free[1][i] += right * free;
    probe.vibration[0][i] += left * raw;
    probe.vibration[1][i] += right * raw;
    probe.pickup[0][i] += left * sensed;
    probe.pickup[1][i] += right * sensed;
  }
}

