import type { Articulation } from '../core/articulation';

// A sine mode has coordinates (ωn qn, q̇n), in a common relative scale.
// Static deflection from a point force has qn ∝ sin(nπp)/ωn². A short
// force impulse produces q̇n ∝ sin(nπp). They have different spectra even
// when the energy and strike point are the same.
export function exciteString(out: Float64Array, ratios: Float64Array, gesture: Articulation,
  position: number, fundamental: number, rate: number, length: number, duration: number,
  effort: number, upper: number, touch: number, muted: number) {
  const count = out.length - 1; // the bridge neighbour is not struck
  const pop = gesture === 'pop', slap = gesture === 'slap';
  const pick = gesture === 'pick', tap = gesture === 'tap' || gesture === 'hammer';
  const impact = slap || tap || gesture === 'dead';
  // The compressed patch on the string and the time over which pressure
  // falls are separate low passes. Width is relative to vibrating length.
  // Duration already includes effort, material and contact hardness.
  const openness = upper * .5 * 2 ** (touch / 125);
  const hardness = Math.min(1.6, 1 / Math.sqrt(duration));
  const edge = (effort * hardness) / (.43 + .64 * effort * hardness) * openness * (1 - .75 * muted);
  const width = (pick ? .0017 : pop ? .003 : slap ? .008 : tap ? .005 : .009)
    / (length * hardness) + .032 * Math.max(0, 1 - openness) ** 2 + .01 * muted;
  const seconds = duration * (pop ? .000028 : pick ? .00005 : slap ? .000083 : .00023);
  // A hooked fingertip lifts both the long triangular string shape and a
  // shorter deformation under the pad. An exponential local deflection has
  // coefficients proportional to 1/(κ²+n²). Resolve that shape before
  // releasing from rest. A soft stroke stores little work in the crease.
  const knee = 1 + length * (pop ? 12 : pick ? 7 : 3) * edge;
  const local = pop ? edge / (.29 + edge) : (pick ? .33 : .08) * edge;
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
      response = (1 - local) / ratio + local * ratio / (knee * knee + ratio * ratio);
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
