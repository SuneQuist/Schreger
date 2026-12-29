import type { ExcitationLoad } from './excitation';
import type { Articulation } from '../core/articulation';

// A sine mode has coordinates (ωn qn, q̇n), in a common relative scale.
// Static deflection from a point force has qn ∝ sin(nπp)/ωn². A short
// force impulse produces q̇n ∝ sin(nπp). They have different spectra even
// when the energy and strike point are the same.
export function exciteString(out: Float64Array, ratios: Float64Array, gesture: Articulation,
  position: number, fundamental: number, rate: number, length: number, duration: number,
  effort: number, upper: number, touch: number, muted: number, contact?: ExcitationLoad) {
  const count = out.length - 1; // the bridge neighbour is not struck
  const pop = gesture === 'pop', slap = gesture === 'slap';
  const pick = gesture === 'pick', tap = gesture === 'tap' || gesture === 'hammer';
  const impact = slap || tap || gesture === 'dead';
  // The compressed patch on the string and the time over which pressure
  // falls are separate low passes. Width is relative to vibrating length.
  // Duration already includes effort, material and contact hardness.
  const openness = upper * .5 * 2 ** (touch / 125);
  const hardness = Math.min(1.6, 1 / Math.sqrt(duration));
  const edge = (effort * hardness) / (.43 + .64 * effort * hardness) * openness * (1 - .75 * muted) * (contact?.edge ?? 1);
  const width = (contact?.width ?? 1) * (pick ? .0017 : pop ? .003 : slap ? .008 : tap ? .005 : .009)
    / (length * hardness) + .032 * Math.max(0, 1 - openness) ** 2 + .01 * muted;
  const seconds = duration * (pop ? .000028 : pick ? .00005 : slap ? .000083 : .00023);
  // A hooked fingertip lifts both the long triangular string shape and a
  // shorter deformation under the pad. An exponential local deflection has
  // coefficients proportional to 1/(κ²+n²). Resolve that shape before
  // releasing from rest. A soft stroke stores little work in the crease.
  const knee = 1 + length * (pop ? 12 : pick ? 7 : 3) * edge;
  const local = pop ? edge / (.29 + edge) : (pick ? .33 : .08) * edge;
  const crease = contact ? Math.min(.98,local*(1+contact.blend*(contact.grip-.4))) : local;
  const point = Math.PI * position;
  let norm = 0;
  for (let i=0; i<count; i++) {
    const n = i + 1, ratio = ratios[i], hz = fundamental * ratio;
    const spatial = Math.exp(-.5 * (Math.PI * width * n) ** 2);
    const time = 2 * Math.PI * seconds * hz;
    const patch = spatial / Math.sqrt(1 + time * time);
    let response: number;
    if (impact) {
      // Thumb/fret momentum has a compliant bulk pulse and a shorter
      // leading edge. The faster component grows with the same effort.
      const fast = (slap ? .085 : .075) * edge;
      response = fast + (1 - fast) / Math.sqrt(1 + (time * 20) ** 2);
    } else {
      response = (1 - crease) / ratio + crease * ratio / (knee * knee + ratio * ratio);
    }
    const value = hz < .47 * rate ? Math.sin(n * point) * response * patch : 0;
    out[i] = value;
    norm += value * value;
  }
  // Distribute a finite strike budget, independent of how many modes fit.
  // A given pull closer to a fixed end requires more work. Bound the
  // leverage near the bridge and leave a wholly out-of-band bank silent.
  const leverage = Math.min(1.6, .5 / Math.sqrt(position * (1 - position)));
  const scale = norm > 1e-18 ? leverage / Math.sqrt(norm) : 0;
  for (let i=0; i<count; i++) out[i] *= scale;
}

// Cycle-average squared slope. Position carries a factor 1/ratio and
// its spatial derivative a factor n. Averaging avoids audio-rate pitch FM.
export function stringStrain(x: Float64Array, y: Float64Array, harmonics: Float64Array, ratios: Float64Array,
  compliance: number, release: number) {
  let slope = 0;
  for (let n=0; n<harmonics.length; n++)
    slope += (x[n]*x[n] + y[n]*y[n]) * (harmonics[n]/ratios[n]) ** 2;
  return Math.min(.009, compliance * slope * release ** 2);
}

export function tuneModes(freq: number, rate: number, ratios: Float64Array, decay: Float64Array,
  x: Float64Array, y: Float64Array, re: Float64Array, im: Float64Array) {
  let audible = ratios.length - 1;
  for (let n = 0; n < ratios.length; n++) {
    const w = (2 * Math.PI) * freq * ratios[n] / rate;
    if (w >= .94 * Math.PI) {
      // Silence the rotation too, so state transferred by a finger lift
      // between two control ticks cannot restart an out-of-band mode.
      x[n] = y[n] = 0;
      re[n] = im[n] = 0;
      audible = Math.min(audible,n);
      continue;
    }
    const r = decay[n];
    re[n] = Math.cos(w) * r;
    im[n] = Math.sin(w) * r;
  }
  return audible;
}

// During separation the pad can absorb and return energy. Its velocity
// couples to the signed average over the patch, never to the independent
// neighbour. Rotation is lossless, slip and pad deformation dissipate work.
export class ReleaseContact {
  private weights:Float64Array;
  private pad=0;
  private hold=1;
  private drag=1;
  private holdLoss:number;
  private dragLoss:number;
  private coupling:number;
  private friction:number;
  private slipSpeed:number;
  private padLoss:number;
  private residual:number;
  private active:number;
  constructor(rate:number,harmonics:Float64Array, position:number, contact:ExcitationLoad,
    impact:boolean, intensity:number) {
    const {blend,pressure,stiff,angle,grip,residual,slip,width,release}=contact;
    this.active=harmonics.length;
    this.weights=new Float64Array(this.active);
    const point=Math.PI*(position+.012*angle);
    const spread=(impact?.019:.012)*width;
    let norm=0;
    for (let i=0;i<this.active;i++) {
      const n=harmonics[i];
      const w=Math.sin(n*point)*Math.exp(-.5*(n*Math.PI*spread)**2);
      this.weights[i]=w;
      norm+=w*w;
    }
    const gain=1/Math.sqrt(Math.max(1e-12,norm));
    for (let i=0;i<this.active;i++) this.weights[i]*=gain;
    this.holdLoss=Math.exp(-1/(rate*(impact?.00036:.00082)*release));
    this.dragLoss=Math.exp(-1/(rate*(.0007+.009*residual*residual)*Math.sqrt(release)));
    this.residual=residual;
    this.padLoss=Math.exp(-1/(rate*(.00028+.0012*grip)));
    this.coupling=Math.min(.65,blend*intensity*2*Math.PI*(170+930*pressure)*Math.sqrt(stiff)/rate);
    this.friction=Math.min(.72,blend*intensity*slip*5800/rate);
    this.slipSpeed=.0015+.026*pressure*(.26+grip);
  }
  tune(audible:number) { this.active=Math.min(this.weights.length,audible); }
  get done() { return this.hold<.0005 && this.drag*this.residual<.0005; }
  step(y:Float64Array) {
    let v=0;
    for (let i=0;i<this.active;i++) v+=this.weights[i]*y[i];
    const s=this.coupling*this.hold, c=Math.sqrt(1-s*s);
    const free=c*v-s*this.pad;
    this.pad=(s*v+c*this.pad)*this.padLoss;
    // Static friction gives way as the string slips off the fingertip.
    const slip=1/(1+(free/this.slipSpeed)**2);
    const contact=this.hold+(1-this.hold)*this.drag*this.residual;
    const loss=this.friction*contact*(.23+.77*slip);
    const after=free*(1-loss);
    const change=after-v;
    for (let i=0;i<this.active;i++) y[i]+=this.weights[i]*change;
    this.hold*=this.holdLoss;
    this.drag*=this.dragLoss;
    return Math.abs(free)*Math.sqrt(loss*(2-loss));
  }
}
