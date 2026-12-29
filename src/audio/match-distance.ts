import type { Clip } from './reference';
import { frameMeter } from './spectrum';

/** Source time in seconds. Notes starting together share an observation. */
export type MatchWindow = { start: number; end: number };

// Overlapping log bands are wide enough to tolerate slight differences in
// tuning. Broader spacing at the low end accounts for short FFT windows.
const bandAt = (hz: number) => 4 * Math.log2(1 + hz / 220);
const bandCount = Math.ceil(bandAt(20000)) + 2;

// Reuse the analyser's packed stereo transform. A 40 ms frame fits a
// 2048-point FFT at both 44.1 kHz and 48 kHz. Zero-padding at the edges
// keeps the attack of a note shorter than the frame in the comparison.
function makeMeter(rate: number) {
  const length = Math.round(rate * .04);
  const size = 2 ** Math.ceil(Math.log2(length));
  const measure = frameMeter(size);
  const binCount = Math.min(size / 2, Math.floor(20000 * size / rate) + 1);
  const bands = Float64Array.from({ length: binCount }, (_, i) => bandAt(i * rate / size));

  return (left: Float32Array, right: Float32Array, start: number, end: number, peak: number) => {
    const power = new Float64Array(bandCount);
    // Cover short phases with overlapping frames. Bound the number of
    // transforms on long selections, while measuring the entire envelope.
    const count = Math.min(5, Math.ceil((end - start) / .02));
    const stride = (end - start) * rate / count;
    for (let frame = 0; frame < count; frame++) {
      const slot = start * rate + frame * stride;
      // On sparse phrases, keep a short accent from falling entirely
      // between the sampled frames. Other slots remain fixed in time.
      const anchor = stride > length && peak >= slot && peak < slot + stride;
      const first = Math.round((anchor ? peak : slot + stride / 2) - length / 2);
      const bins = measure(left, right, first, length);
      for (let i = 1; i < bands.length; i++) {
        // Quadratic B-spline weights sum to one and transition smoothly
        // when recordings use different sample rates and FFT bin centres.
        const centre = Math.round(bands[i]);
        const offset = bands[i] - centre;
        power[Math.max(0, centre - 1)] += bins[i] * .5 * (.5 - offset) ** 2;
        power[centre] += bins[i] * (.75 - offset ** 2);
        power[centre + 1] += bins[i] * .5 * (.5 + offset) ** 2;
      }
    }
    return power;
  };
}

function describeWindow(clip: Clip, { start, end }: MatchWindow, meter: ReturnType<typeof makeMeter>) {
  const { rate } = clip;
  const first = Math.max(0, Math.round(start * rate));
  const last = Math.max(first, Math.round(end * rate));
  const left = clip.left.subarray(first, last);
  const right = clip.right.subarray(first, last);
  const duration = left.length / rate;
  const attack = Math.min(.05, duration / 3);
  const tail = duration * .7;
  const envelope = new Float64Array(12);
  const spectrum = new Float64Array(bandCount);
  const phases = new Float64Array(3 * bandCount);

  // Four short intervals at the strike, eight across the rest of the note.
  const energyByPhase = new Float64Array(3);
  const peakEnergy = new Float64Array(3);
  const peakIndex = new Uint32Array(3);
  let total = 0;
  for (let i = 0; i < left.length; i++) {
    const time = i / rate;
    const bin = time < attack ? 4 * time / attack : 4 + 8 * (time - attack) / (duration - attack);
    const energy = (left[i] ** 2 + right[i] ** 2) / 2;
    envelope[Math.floor(bin)] += energy;
    const phase = time < attack ? 0 : time < tail ? 1 : 2;
    energyByPhase[phase] += energy;
    if (energy > peakEnergy[phase]) {
      peakEnergy[phase] = energy;
      peakIndex[phase] = i;
    }
    total += energy;
  }
  if (!Number.isFinite(total)) throw Error('The comparison contains invalid audio.');

  const edges = [0, attack, tail, duration];
  for (let phase = 0; phase < 3; phase++) {
    if (!energyByPhase[phase]) continue;

    // Weight each spectral estimate by its actual time-domain energy, so a
    // quiet tail never dominates merely because it contains more frames.
    const power = meter(left, right, edges[phase], edges[phase + 1], peakIndex[phase]);
    const scale = energyByPhase[phase] / (power.reduce((sum, p) => sum + p, 0) || 1);
    for (let i = 0; i < bandCount; i++) {
      const energy = power[i] * scale;
      phases[phase * bandCount + i] = energy;
      spectrum[i] += energy;
    }
  }
  return { duration, rms: Math.sqrt(total / (left.length || 1)), envelope, spectrum, phases };
}

export function describeMatch(clip: Clip, windows: readonly MatchWindow[]) {
  if (!Number.isFinite(clip.rate) || clip.rate < 8000 || clip.rate > 192000 ||
      clip.left.length !== clip.right.length) throw Error('Invalid comparison audio.');

  const meter = makeMeter(clip.rate);
  const features = windows.map(window => describeWindow(clip, window, meter));
  const loudest = features.reduce((peak, feature) => Math.max(peak, feature.rms), 0);
  return { features, loudest };
}

export type MatchFeatures = ReturnType<typeof describeMatch>;

// Hellinger distance between normalized power distributions. A single
// recording gain cancels out. Squared pressure from either channel counts,
// so inverted stereo and mathematical silence cannot masquerade as a match.
function distance(a: Float64Array, b: Float64Array) {
  const sumA = a.reduce((sum, power) => sum + power, 0);
  const sumB = b.reduce((sum, power) => sum + power, 0);
  if (!sumA || !sumB) return sumA === sumB ? 0 : 1;

  let squared = 0;
  for (let i = 0; i < a.length; i++) {
    squared += (Math.sqrt(a[i] / sumA) - Math.sqrt(b[i] / sumB)) ** 2;
  }
  return Math.min(1, Math.sqrt(squared / 2));
}

export function compareMatch(target: MatchFeatures, candidate: MatchFeatures) {
  if (target.features.length !== candidate.features.length) {
    throw Error('Use the same note windows for both recordings.');
  }
  let total = 0;
  let weights = 0;
  const perWindow = target.features.map((a, i) => {
    const b = candidate.features[i];
    const levelA = a.rms / (target.loudest || 1);
    const levelB = b.rms / (candidate.loudest || 1);
    const level = Math.max(levelA, levelB);
    const weight = level * Math.min(1, Math.max(a.duration, b.duration) / .04);
    // Joint time/frequency power captures changing harmonics without
    // normalizing a nearly silent tail up to the weight of the attack.
    const shape = .5 * distance(a.spectrum, b.spectrum)
      + .3 * distance(a.phases, b.phases)
      + .2 * distance(a.envelope, b.envelope);
    const dynamics = Math.abs(levelA - levelB) / (level || 1);
    const error = target.features.length > 1 ? .8 * shape + .2 * dynamics : shape;
    total += weight * error;
    weights += weight;
    return error;
  });
  return { error: total / (weights || 1), perWindow };
}
