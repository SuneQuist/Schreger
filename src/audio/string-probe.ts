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
}

// Sum the modal coordinates with unit weights for a diagnostic signal.
// The free bank replays the *same* initial state, pitch, hand damping and
// note-off, without subsequent fret impulses or energy exchange at the
// bridge. The live bank is read only. Differences therefore include both
// contact and coupling. Neither sum is a microphone measurement.
export class StringProbe {
  private x: Float64Array;
  private y: Float64Array;
  constructor(x: Float64Array, y: Float64Array, private report?: StringExcitation) {
    this.x = x.slice();
    this.y = y.slice();
  }

  tune(freq: number, audible: number, rate: number, harmonics: Float64Array,
    ratios: Float64Array, decay: Float64Array, pickup?: Float64Array) {
    // Apply the same alias guard to the free bank on every retune, including
    // the independent sympathetic mode at the end of the arrays.
    for (let i=audible; i<harmonics.length; i++) this.x[i] = this.y[i] = 0;
    const last = harmonics.length;
    if (freq * ratios[last] >= .47 * rate) this.x[last] = this.y[last] = 0;
    const report = this.report;
    if (!report || report.partials.length || report.modes === 0) return;
    report.displacement = this.x[0];
    report.speed = this.y[0];
    report.modes = audible;
    report.highestHz = audible ? ratios[audible - 1] * freq : 0;
    for (let i=0; i<audible; i++) {
      report.partials.push({
        n: harmonics[i], hz: freq * ratios[i], energy: this.x[i] ** 2 + this.y[i] ** 2,
        loss: -rate * Math.log(decay[i]), weight: pickup?.[i] ?? 1
      });
    }
  }

  sample(probe: BassProbe, i: number, re: Float64Array, im: Float64Array, live: Float64Array,
    sensed: number, release: number, l: number, r: number, impacts: number) {
    const {x, y} = this;
    let free = 0, raw = 0;
    for (let n=0; n<x.length; n++) {
      const a = x[n] * re[n] + y[n] * im[n];
      y[n] = y[n] * re[n] - x[n] * im[n];
      x[n] = a;
      free += a;
      raw += live[n];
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
