import type { FretSettings } from '../core/physical';

// Contact resonance, retained fraction of rebound speed and surface drag.
// These are relative, deliberately bounded profiles.
const surfaces = {
  steel: [1.18, .98, .73], nickel: [.96, .91, .86], brass: [.84, .83, 1.12], wood: [.46, .52, 1.5]
} as const;

// All coordinates are relative. Displacement is x / modal frequency ratio,
// velocity is y and an energy unit is x² + y², without an SI calibration.
interface CrownReading {
  position: number; // fraction of sounding length measured from the bridge
  clearance: number; // threshold projected on the playing axis
  maxDisplacement: number;
  minGap: number; // smallest signed separation, negative under compression
  impacts: number;
}
export interface FretDiagnostics {
  points: CrownReading[];
  firstMs?: number;
  maxImpulse: number;
  transferred: number;
  dissipated: number;
  stored: number;
  before: number[];
  after: number[];
}

class Crown {
  weights: Float64Array;
  position: Float64Array;
  inverseNorm = 0;
  curvature = 0;
  lastGap = 0;
  // Small impact-driven motion of this fret relative to the neck.
  motion = 0;
  velocity = 0;
  stored = 0;
  reading?: CrownReading;
  changes?: Float64Array;
  transferred = 0;
  first = false;

  constructor(ratios: Float64Array, contiguous: boolean, rigid: number,
    fraction: number, readonly clearance: number, report?: FretDiagnostics, compliance = 0) {
    // The independent sympathetic neighbour cannot hit this fret.
    const count = ratios.length - 1;
    this.weights = new Float64Array(count);
    this.position = new Float64Array(count);
    const point = Math.PI * fraction;
    // The local deformation of a compliant string spreads the point force
    // over a wider patch, both for testing and for returning the impulse.
    const width = 9 + 12 * rigid;
    const cutoff = contiguous ? 1 / (1 / width + Math.PI * compliance) : width;
    for (let i=0; i<count; i++) {
      const n = i + 1 + (contiguous ? 0 : 3 * Math.max(0, i - count + 4) ** 2);
      const weight = Math.sin(n * point) / (1 + (n / cutoff) ** 2);
      this.weights[i] = weight;
      this.position[i] = weight / ratios[i];
    }
    if (report) {
      this.reading = { position:fraction, clearance, maxDisplacement:0, minGap:clearance, impacts:0 };
      this.changes = new Float64Array(count);
      report.points.push(this.reading);
    }
  }

  tune(ratios: Float64Array, audible: number) {
    let norm = 0, acceleration = 0;
    for (let i=0; i<audible; i++) {
      const w = this.weights[i];
      norm += w * w;
      acceleration += (w * ratios[i]) ** 2;
    }
    this.inverseNorm = norm > 0 ? 1 / Math.sqrt(norm) : 0;
    // Max deviation from the straight chord is bounded by |d''| / 8.
    // Cauchy-Schwarz, with headroom above the .018 strike energy cap.
    this.curvature = .2 * Math.sqrt(acceleration) / 8;
  }
}

export class FretContact {
  private crowns: Crown[] = [];
  private active = 0;
  private step = 1;
  private frequency: number;
  private drag: number;
  private recover: number;
  private rebound: number;
  private chatter: number;
  private ringCos=0;
  private ringSin=0;
  private texture: number;
  private grain=0;
  private band = 0;
  private edge = 0;
  private smoothing: number;
  private colour: number;
  private frames = 0;
  private halfStep?: Float64Array;
  private prepared = false;
  readonly diagnostics?: FretDiagnostics;
  impacts = 0;

  constructor(settings: FretSettings, private rate: number, private ratios: Float64Array, openClearance: number,
    fret: number, direction: number, pressure: number, hardness: number, roughness: number,
    private contiguous = false, observe = false, upper = 2) {
    const [elasticity, rebound, texture] = surfaces[settings.material];
    const rigid = (.45 + settings.hardness / 105) * elasticity * hardness;
    const axis = Math.max(.07, direction);
    this.frequency = Math.min(.60, 2 * Math.PI * 1950 * rigid / rate) * Math.sqrt(pressure);
    this.recover = (.15 + settings.restitution * .0083) ** 2 * rebound ** 2;
    this.drag = Math.min(.9, settings.friction / 100 * texture * roughness);
    this.rebound=(settings.reboundTime ?? 0)*.01;
    this.chatter=(settings.chatter ?? 0)*.01;
    this.texture=(settings.texture ?? 0)*.01;
    if (this.chatter) {
      const phase=2*Math.PI*Math.min(.35,(710+1180*rigid)/rate);
      const loss=Math.exp(-1/(rate*(.0012+.006*this.rebound)));
      this.ringCos=loss*Math.cos(phase);
      this.ringSin=loss*Math.sin(phase);
    }
    this.colour = Math.min(1.6, rigid);
    this.smoothing = 1 - Math.exp(-2 * Math.PI * Math.min(.28, 4300 * rigid / rate));
    if (observe) this.diagnostics = { points:[], before:[], after:[], maxImpulse:0, transferred:0, dissipated:0, stored:0 };
    if (!contiguous) {
      // Preserve the effective single crown and sparse shape of Classic.
      this.crowns.push(new Crown(ratios, false, rigid, .84 + .0013 * fret,
        openClearance * (.54 + fret * .0035) / axis, this.diagnostics));
      return;
    }
    // Sample representative near, medium and far crowns of a 24-fret
    // neck. Reference action to the third crown on an open string. A
    // string slopes from nut (or pressed fret) to saddle, with a
    // little relief in the middle. A short string sees less of the slope.
    this.halfStep = new Float64Array(2 * (ratios.length - 1));
    const length = 2 ** (-fret / 12);
    const reference = 2 ** (-3 / 12);
    const nominal = 2 * (1 - reference) + .21 * reference + .32 * reference * (1 - reference);
    const compliance = .032 * (1 - Math.min(1, upper * .5)) ** 2 / length;
    for (const offset of [1,3,8]) {
      if (fret + offset > 24) break;
      const at = 2 ** (-offset / 12);
      const slope = 2 * length * (1 - at);
      const end = (fret ? .04 : .21) * at;
      const relief = .32 * at * (1 - at);
      const height = openClearance * (slope + end + relief) / (nominal * axis);
      this.crowns.push(new Crown(ratios, true, rigid, at, height, this.diagnostics, compliance));
    }
  }

  tune(step: number, audible: number) {
    this.step = step;
    this.prepared = false;
    if (audible === this.active) return;
    this.active = audible;
    for (let i=0; i<this.crowns.length; i++) this.crowns[i].tune(this.ratios, audible);
  }

  private finish(c: Crown) {
    if (this.diagnostics) {
      this.diagnostics.dissipated += c.stored;
      c.first = false;
      c.changes!.fill(0);
      c.transferred = 0;
    }
    c.stored = 0;
  }

  private react(c: Crown, x: Float64Array, y: Float64Array, depth: number, ahead = 0) {
    const report = this.diagnostics;
    if (c.lastGap <= 0) {
      this.impacts++;
      if (report) {
        c.reading!.impacts++;
        if (this.impacts === 1) {
          report.firstMs = (this.frames + 1 + ahead) * 1000 / this.rate;
          c.first = true;
          for (let i=0; i<this.active; i++) report.before.push(x[i] ** 2 + y[i] ** 2);
        }
      }
    }
    let speed = 0;
    const {weights, inverseNorm} = c;
    for (let i=0; i<this.active; i++) speed += weights[i] * y[i];
    speed *= inverseNorm;
    const spring = this.frequency * Math.min(1.2, Math.sqrt(depth * 3500));
    const compression = depth * inverseNorm / this.step;
    const damping = .08 + .36 * (1 - this.recover) + .4 * this.drag;
    // A longer rebound unloads the compressed contact more gradually.
    // The energy cap below still applies, even if a crown touches twice.
    const unloading = speed<0 && this.rebound ? 1/(1+3*this.rebound) : 1;
    const force = spring * (spring * compression + damping * Math.max(0, speed))*unloading;
    // The reaction changes kinetic energy by J² - 2 J v along a unit
    // projection. Cap J by this crown's elastic work. No surface noise
    // or other fret can feed the spring, even at simultaneous contacts.
    const incoming = Math.max(0, speed);
    const recoverable = c.stored + incoming * incoming * this.recover;
    const limit = speed + Math.sqrt(recoverable + (speed < 0 ? speed * speed : 0));
    const impulse = Math.min(force, Math.max(0, limit));
    const outgoing = Math.max(0, speed - impulse);
    const work = impulse * (2 * speed - impulse);
    const loss = (incoming * incoming - outgoing * outgoing) * (1 - this.recover);
    c.stored = Math.max(0, c.stored + work - loss);
    // Drive chatter only from an actual collision. Ringing moves the
    // contact threshold but cannot supply work to the vibrating string.
    if (this.chatter && impulse>0)
      c.velocity=Math.min(.35,c.velocity+this.chatter*impulse*15);
    const reaction = impulse * inverseNorm;
    let gain = 0;
    for (let i=0; i<this.active; i++) {
      const delta = weights[i] * reaction;
      const before = report ? x[i] ** 2 + y[i] ** 2 : 0;
      y[i] -= delta;
      if (report) {
        const after = x[i] ** 2 + y[i] ** 2;
        c.changes![i] += after - before;
        gain += Math.max(0, c.changes![i]);
        if (c.first) report.after[i] = after;
      }
    }
    if (report) {
      // Per episode, sum the net gains of modes receiving energy. This
      // excludes ordinary decay and the spring returning its own work
      // to the same mode. Dissipation includes unused work at separation.
      report.transferred += gain - c.transferred;
      c.transferred = gain;
      report.dissipated += loss;
      report.maxImpulse = Math.max(report.maxImpulse, impulse);
    }
    return impulse;
  }

  // Check for a brief graze in the *next* step. Predict the half-step and
  // endpoint while the string is still approaching the fret, so even this
  // impulse changes only velocity and obeys the same passive energy bound.
  // Ignore damping and controller motion over the fraction of a sample.
  private graze(c: Crown, x: Float64Array, y: Float64Array, release: number, gap: number, clearance:number) {
    // All crowns share one half-step rotation table between retunes.
    const half = this.halfStep!;
    if (!this.prepared) {
      for (let i=0; i<this.active; i++) {
        const a = this.step * .5 * this.ratios[i];
        half[2*i] = Math.cos(a);
        half[2*i+1] = Math.sin(a);
      }
      this.prepared = true;
    }
    let midpoint = 0, end = 0;
    for (let i=0; i<this.active; i++) {
      const cos = half[2*i];
      const mid = x[i] * cos + y[i] * half[2*i+1];
      midpoint += c.position[i] * mid;
      end += c.position[i] * (2 * cos * mid - x[i]);
    }
    const depth = midpoint * release - clearance;
    if (depth <= 0 || end * release > clearance) return 0;
    if (c.reading) {
      c.reading.minGap = Math.min(c.reading.minGap, -depth);
      c.reading.maxDisplacement = Math.max(c.reading.maxDisplacement, midpoint * release);
    }
    // Integrate over the approaching half of the reconstructed triangle.
    const fraction = depth / (depth - gap);
    const impulse = this.react(c, x, y, .25 * fraction * depth, .5 * (1 - fraction));
    this.finish(c);
    return impulse;
  }

  private visit(c: Crown, x: Float64Array, y: Float64Array, release: number, displacement: number) {
    let impulse = 0;
    let clearance=c.clearance;
    if (this.chatter && (c.motion || c.velocity)) {
      const next=c.motion*this.ringCos+c.velocity*this.ringSin;
      c.velocity=c.velocity*this.ringCos-c.motion*this.ringSin;
      c.motion=next;
      clearance*=1+Math.max(-.34,Math.min(.34,next));
      if (Math.abs(next)+Math.abs(c.velocity)<1e-8) c.motion=c.velocity=0;
    }
    const gap = displacement * release - clearance;
    const last = c.lastGap;
    if (c.reading) {
      c.reading.maxDisplacement = Math.max(c.reading.maxDisplacement, displacement * release);
      c.reading.minGap = Math.min(c.reading.minGap, -gap);
    }
    if (gap > 0) {
      // Mean positive penetration along this step, including the fraction
      // before first touch. Only positive penetration can apply a force.
      const depth = last > 0 ? (last + gap) * .5 : .5 * gap * gap / (gap - last);
      impulse = this.react(c, x, y, depth);
    } else if (last > 0) this.finish(c);
    // Midpoint extrapolation error over a half-step is bounded by
    // 3/8 times maximum acceleration on a free stretch. The expensive
    // rotation is only needed close to a possible crossing.
    else if (this.contiguous && gap + .5 * (gap - last) + 3 * this.step ** 2 * c.curvature * release > 0)
      impulse = this.graze(c, x, y, release, gap, clearance);
    c.lastGap = gap;
    return impulse;
  }

  scatter(x: Float64Array, y: Float64Array, release: number, surfaceNoise: number) {
    let impulse = 0;
    const points = this.crowns;
    if (points.length === 3) {
      // A kick changes only velocity. Project all three positions in
      // one pass, then react sequentially to conserve their shared work.
      const a = points[0].position, b = points[1].position, c = points[2].position;
      let first = 0, middle = 0, far = 0;
      for (let i=0; i<this.active; i++) {
        const d = x[i];
        first += d * a[i];
        middle += d * b[i];
        far += d * c[i];
      }
      impulse = this.visit(points[0],x,y,release,first)
        + this.visit(points[1],x,y,release,middle)
        + this.visit(points[2],x,y,release,far);
    } else for (let j=0; j<points.length; j++) {
      const c = points[j];
      let displacement = 0;
      for (let i=0; i<this.active; i++) displacement += x[i] * c.position[i];
      impulse += this.visit(c,x,y,release,displacement);
    }
    if (this.diagnostics) {
      let stored = 0;
      for (let j=0; j<points.length; j++) stored += points[j].stored;
      this.diagnostics.stored = stored;
      this.frames++;
    }
    // The short acoustic tick is downstream of actual contact work.
    this.band += this.smoothing * (impulse - this.band);
    this.edge += this.smoothing * .19 * (this.band - this.edge);
    const tick=this.band - this.edge + this.band * this.drag * surfaceNoise;
    if (!this.texture) return this.colour*tick;
    // The same deterministic surface grain is heard through the scrape and
    // the short high-frequency edge of each rebound, never during silence.
    const grit=surfaceNoise-this.grain;
    this.grain+=.24*grit;
    return this.colour*(tick+this.texture*(impulse+this.band)*grit);
  }
}
