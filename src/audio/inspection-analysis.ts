import { frameMeter, spectrumFrames } from './spectrum';

export interface InspectionStage {
  name: string;
  audio: AudioBuffer;
  description?: string;
  // Parallel branches share the graph clock. Only known processing delays
  // are removed from the automatic comparison, never a musical delay.
  path?: 'Model' | 'Sample' | 'Bus';
  latencyFrames?: number;
  // Both markers are absolute times in this buffer. A known note-on can
  // intentionally retain latency or silence in a downstream stage.
  releaseMs?: number;
  onsetMs?: number;
}

export interface InspectionOptions {
  pitchHz: number;
  lowHz: number;
  highHz: number;
  startMs?: number;
  endMs?: number;
  align?: boolean;
}

export const partialCount = 96;
export const powerDb = (power: number) => 10 * Math.log10(power);
const bound = (value: number, max: number) => Math.min(max, Math.max(0, value));

export function stageTiming(stage: InspectionStage) {
  const { audio } = stage;
  const rate = audio.sampleRate;
  const left = audio.getChannelData(0);
  const right = audio.getChannelData(audio.numberOfChannels - 1);
  const durationMs = audio.length * 1000 / rate;
  const chunk = Math.round(.005 * rate);
  // Exclude the incomplete trailing block from the envelope. Treating its
  // lower sample count as a drop in level gives spurious decay times.
  const envelope = new Float64Array(Math.floor(audio.length / chunk));
  let peak = 0;
  for (let i = 0; i < left.length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    if (i < envelope.length * chunk) envelope[Math.floor(i / chunk)] += left[i] ** 2 + right[i] ** 2;
  }
  if (!Number.isFinite(peak)) throw Error('A stage contains invalid audio.');

  // A low threshold on either channel preserves the first strike. Never
  // move a stage with a known physical start to a later, louder collision.
  const threshold = Math.max(.01 * peak, 1e-6);
  const first = stage.onsetMs ?? 1000 * left.findIndex((sample, i) =>
    Math.max(Math.abs(sample), Math.abs(right[i])) >= threshold) / rate;
  const onsetMs = bound(first, durationMs);
  const top = Math.max(0, ...envelope);
  const index = envelope.indexOf(top);
  const onset = envelope.findIndex(value => value >= top * .01);
  const rise = envelope.findIndex(value => value >= top * .81);
  const fall = envelope.findIndex((value, i) => i > index && value <= top * 10 ** -1.2);
  const blockMs = 1000 * chunk / rate;
  const riseMs = top > 0 ? (rise - onset) * blockMs : null;
  const dropMs = top > 0 && fall >= 0 ? (fall - index) * blockMs : null;
  return { onsetMs, riseMs, dropMs, blockMs, durationMs };
}

export function inspectionWindows(durationMs: number, releaseMs?: number) {
  const windows = [
    { name: 'Whole note', startMs: 0, endMs: durationMs },
    { name: 'Initial impact', startMs: 0, endMs: 10 },
    { name: 'Attack', startMs: 0, endMs: 40 },
    { name: 'Early vibration', startMs: 40, endMs: 80 },
    { name: 'Sustain', startMs: 80, endMs: 180 },
    { name: 'Late sustain', startMs: 180, endMs: 400 }
  ];
  if (releaseMs !== undefined && releaseMs > 0) {
    windows.push({ name: 'Release', startMs: releaseMs, endMs: durationMs });
  }
  return windows.map(window => ({ ...window, endMs: Math.min(durationMs, window.endMs) }))
    .filter(window => window.endMs - window.startMs >= 1);
}

// Integrate fractional coverage at the edges so a small frequency adjustment
// changes a band smoothly, even when two recordings have different rates.
export function bandPower(power: Float64Array, step: number, low: number, high: number) {
  const first = Math.max(1, Math.round(low / step));
  const last = Math.min(power.length - 1, Math.round(high / step));
  let total = 0;
  for (let i = first; i <= last; i++) {
    const fraction = Math.min(i + .5, high / step) - Math.max(i - .5, low / step);
    total += power[i] * Math.max(0, fraction);
  }
  return total;
}

function distribution(power: Float64Array, step: number, pitchHz: number, frameMs: number) {
  const limit = Math.min(power.length * step, 20000);
  const spectrum = Array.from({ length: 96 }, (_, i) =>
    bandPower(power, step, 20 * 10 ** (i / 32), Math.min(limit, 20 * 10 ** ((i + 1) / 32))));
  // A Hann main lobe spans four nominal bins between its first nulls.
  // Never claim separated harmonics just because a padded FFT looks smooth.
  const resolved = frameMs * pitchHz >= 4000;
  const harmonics = [];
  if (resolved) {
    for (let order = 1; order <= partialCount && (order + .5) * pitchHz <= limit; order++) {
      harmonics.push(bandPower(power, step, (order - .5) * pitchHz, (order + .5) * pitchHz));
    }
  }
  return { spectrum, harmonics, resolved };
}

// Cutting through a loud low-frequency waveform creates two steps. The
// squared transform of a unit step has a 1/(4 sin²(π f / rate)) envelope.
// Integrate the two uncorrelated edge contributions over the selected band
// to flag weak readings. This is a warning heuristic, never a correction.
function edgeLeakage(left: Float32Array, right: Float32Array, rate: number, low: number, high: number) {
  const edgePower = (samples: Float32Array) => samples[0] ** 2 + samples[samples.length - 1] ** 2;
  const edges = (edgePower(left) + edgePower(right)) / 2;
  const cot = (hz: number) => 1 / Math.tan(Math.PI * hz / rate);
  return edges * (cot(low) - cot(high)) / (2 * Math.PI * left.length);
}

export function inspectStage(stage: InspectionStage, options: InspectionOptions, timing = stageTiming(stage)) {
  const { pitchHz, lowHz, highHz, startMs = 0, align = true } = options;
  const { audio } = stage;
  const rate = audio.sampleRate;
  const origin = align ? timing.onsetMs : 0;
  const first = bound(Math.round((origin + startMs) * rate / 1000), audio.length);
  const end = bound(Math.round((origin + (options.endMs ?? timing.durationMs)) * rate / 1000), audio.length);
  if (!(pitchHz > 0 && Number.isFinite(pitchHz)) || !(lowHz >= 0 && highHz > lowHz)) {
    throw Error('Choose a positive pitch and an increasing frequency range.');
  }
  if (!(end - first >= 4)) throw Error('Choose a window within the recording.');

  const left = audio.getChannelData(0).subarray(first, end);
  const right = audio.getChannelData(audio.numberOfChannels - 1).subarray(first, end);
  let peak = 0;
  let energy = 0;
  const wave = new Float32Array(320);
  for (let i = 0; i < left.length; i++) {
    const amplitude = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    const bin = Math.floor(i * wave.length / left.length);
    wave[bin] = Math.max(wave[bin], amplitude);
    peak = Math.max(peak, amplitude);
    energy += (left[i] ** 2 + right[i] ** 2) / 2;
  }
  const rms = Math.sqrt(energy / left.length);
  const { power, step, frameMs } = spectrumFrames(left, right, rate);
  const limit = Math.min(rate / 2, 20000);
  const total = bandPower(power, step, 20, limit);
  const high = bandPower(power, step, 1000, limit);
  const low = Math.max(20, lowHz);
  const upper = Math.min(limit, highHz);
  const band = bandPower(power, step, low, upper);
  const edgeSensitive = band > 0 && band < 10 * edgeLeakage(left, right, rate, low, upper);
  let weighted = 0;
  for (let i = 1; i < power.length; i++) {
    const weight = Math.min(i + .5, limit / step) - Math.max(i - .5, 20 / step);
    weighted += Math.max(0, weight) * i * step * power[i];
  }

  return {
    ...timing, ...distribution(power, step, pitchHz, frameMs),
    first, end, frameMs, step, wave, peak, rms, level: powerDb(rms ** 2),
    centroid: total > 0 ? weighted / total : 0,
    highShare: total > 0 ? high / total : 0,
    bandShare: total > 0 ? band / total : 0,
    bandPower: band, bandDb: powerDb(band), edgeSensitive, total
  };
}

export type InspectionReading = ReturnType<typeof inspectStage>;

// Use complete sliding windows for time-local spectra. The first and last
// time stamps refer to their centres, without inventing edge measurements.
// Cap the display columns for a long recording; never decimate the audio.
export function stageEvolution(stage: InspectionStage, pitchHz: number, originMs: number, durationMs: number) {
  const { audio } = stage;
  const rate = audio.sampleRate;
  const first = Math.round(originMs * rate / 1000);
  const end = Math.min(audio.length, Math.round((originMs + durationMs) * rate / 1000));
  const left = audio.getChannelData(0);
  const right = audio.getChannelData(audio.numberOfChannels - 1);
  const length = Math.min(end - first, Math.ceil(rate * Math.max(.025, 5 / pitchHz)));
  const size = 2 ** Math.ceil(Math.log2(length));
  const measure = frameMeter(size);
  const frameMs = 1000 * length / rate;
  const steps = Math.min(120, Math.ceil((end - first - length) / (.005 * rate)));
  const frames = Array.from({ length: steps + 1 }, (_, index) => {
    const offset = Math.round((end - first - length) * index / (steps || 1));
    const power = measure(left, right, first + offset, length);
    // Mean squared gain of one periodic Hann is 3/8.
    const scale = 1 / (.375 * length * size);
    for (let i = 1; i < power.length; i++) power[i] *= scale;
    return { centreMs: 1000 * offset / rate + frameMs / 2, ...distribution(power, rate / size, pitchHz, frameMs) };
  });
  return { frames, frameMs };
}

// Level matching modifies audition copies only. Preserve headroom in both
// recordings when the stage with the largest crest factor is normalized.
export function auditionGain(row: InspectionReading, rows: InspectionReading[], match: boolean) {
  if (!row.rms) return 0;
  if (!match) return Math.min(1, .95 / row.peak);
  const target = Math.min(.09, ...rows.filter(other => other.peak > 0).map(other => .88 * other.rms / other.peak));
  return target / row.rms;
}

export function prepareAudition(audio: AudioBuffer, row: InspectionReading, gain: number) {
  const length = row.end - row.first;
  const rate = audio.sampleRate;
  const copy = new AudioBuffer({ numberOfChannels: 2, sampleRate: rate, length });
  const fade = Math.max(1, Math.min(rate * .002, length / 10));
  for (let channel = 0; channel < 2; channel++) {
    const samples = audio.getChannelData(channel ? audio.numberOfChannels - 1 : 0);
    const out = copy.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      out[i] = samples[row.first + i] * gain * Math.min(1, i / fade, (length - i - 1) / fade);
    }
  }
  return copy;
}
