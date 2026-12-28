// Optional insert parameters. Monitoring and A/B state are session-only.
export const FILTER_TYPES = ['highpass', 'lowshelf', 'bell', 'notch', 'highshelf', 'lowpass'] as const;
export type FilterType = typeof FILTER_TYPES[number];
export interface EqBand {
  enabled: boolean;
  type: FilterType;
  frequency: number;
  gain: number;
  q: number;
}
export interface EqSettings {
  enabled: boolean;
  autoGain: boolean;
  bands: EqBand[];
}
export interface CompressorSettings {
  enabled: boolean;
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  knee: number;
  makeup: number;
  autoMakeup: boolean;
  mix: number;
  sidechain: number;
}
export interface LimiterSettings {
  enabled: boolean;
  input: number;
  threshold: number;
  ceiling: number;
  lookahead: number;
  release: number;
  truePeak: boolean;
}
export interface ProcessingSettings {
  eq: EqSettings;
  compressor: CompressorSettings;
  limiter?: LimiterSettings;
}
export interface MeterReading {
  inputPeak: number;
  compressorInput: number;
  compressorOutput: number;
  limiterInput: number;
  outputPeak: number;
  peak: number;
  truePeak: number;
  rms: number;
  momentary: number;
  shortTerm: number;
  integrated: number;
  compressorReduction: number;
  limiterReduction: number;
  clipping: boolean;
  matchGain: number;
}

function band(type: FilterType, frequency: number, gain = 0, q = 1): EqBand {
  return { enabled: true, type, frequency, gain, q };
}

export function slapEq(): EqSettings {
  return { enabled: true, autoGain: false, bands: [
    band('highpass', 35, 0, .707), band('bell', 70, -4), band('bell', 180, 2),
    band('bell', 700, -1), band('bell', 1500, 2), band('bell', 5000, 3)
  ] };
}

export function slapCompressor(): CompressorSettings {
  return { enabled: true, threshold: -20, ratio: 3, attack: 9, release: 85, knee: 7,
    makeup: 0, autoMakeup: false, mix: 100, sidechain: 68 };
}

export function defaultProcessing(master = false): ProcessingSettings {
  return {
    eq: { enabled: false, autoGain: false, bands: [
      band('lowshelf', 60, 0, .707), band('bell', 160), band('bell', 500),
      band('bell', 1500), band('bell', 4000), band('highshelf', 10000, 0, .707)
    ] },
    compressor: { ...slapCompressor(), enabled: false, sidechain: 0 },
    ...(master && { limiter: { enabled: false, input: 0, threshold: -1, ceiling: -1,
      lookahead: 4, release: 100, truePeak: true } })
  };
}

export function hasProcessing(settings?: ProcessingSettings) {
  return !!(settings?.eq.enabled || settings?.compressor.enabled || settings?.limiter?.enabled);
}

export function readProcessing(raw: unknown, master = false): ProcessingSettings {
  const invalid = (): never => { throw Error('Invalid EQ or dynamics settings.'); };
  const object = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v)
    ? v as Record<string, unknown> : invalid();
  const flag = (v: unknown) => typeof v === 'boolean' ? v : invalid();
  const num = (v: unknown, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : invalid();
  const data = object(raw), eq = object(data.eq), c = object(data.compressor);
  if (!Array.isArray(eq.bands) || eq.bands.length !== 6) return invalid();
  const bands = eq.bands.map(value => {
    const b = object(value);
    const type = FILTER_TYPES.find(t => t === b.type);
    if (!type) return invalid();
    return { enabled: flag(b.enabled), type, frequency: num(b.frequency, 20, 20000),
      gain: num(b.gain, -18, 18), q: num(b.q, .1, 18) };
  });
  const result: ProcessingSettings = {
    eq: { enabled: flag(eq.enabled), autoGain: flag(eq.autoGain), bands },
    compressor: {
      enabled: flag(c.enabled), threshold: num(c.threshold, -60, 0), ratio: num(c.ratio, 1, 30),
      attack: num(c.attack, .1, 200), release: num(c.release, 5, 2000), knee: num(c.knee, 0, 30),
      makeup: num(c.makeup, -18, 24), autoMakeup: flag(c.autoMakeup), mix: num(c.mix, 0, 100),
      sidechain: num(c.sidechain, 0, 1000)
    }
  };
  if (data.limiter !== undefined) {
    if (!master) return invalid();
    const l = object(data.limiter);
    result.limiter = {
      enabled: flag(l.enabled), input: num(l.input, -24, 24), threshold: num(l.threshold, -30, 0),
      ceiling: num(l.ceiling, -18, 0), lookahead: num(l.lookahead, 0, 20),
      release: num(l.release, 5, 2000), truePeak: flag(l.truePeak)
    };
  }
  return result;
}

// RBJ biquads, normalized by a0. The graph and actual stereo filters use
// exactly the same coefficient function, including near the Nyquist limit.
export type Coefficients = [number, number, number, number, number];
export function coefficients(band: EqBand, rate: number): Coefficients {
  const { type, q, gain } = band;
  if (!band.enabled || (gain === 0 && (type === 'bell' || type.endsWith('shelf'))))
    return [1, 0, 0, 0, 0];
  const w = 2 * Math.PI * Math.min(.49, band.frequency / rate);
  const c = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  const a = 10 ** (gain / 40);
  const b = 2 * Math.sqrt(a) * alpha;
  const plus = a + 1, minus = a - 1;
  function normalize(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Coefficients {
    return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
  }
  switch (type) {
    case 'highpass':
      return normalize((1 + c) / 2, -1 - c, (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
    case 'lowpass':
      return normalize((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
    case 'notch':
      return normalize(1, -2 * c, 1, 1 + alpha, -2 * c, 1 - alpha);
    case 'bell':
      return normalize(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a);
    case 'lowshelf':
      return normalize(a * (plus - minus * c + b), 2 * a * (minus - plus * c), a * (plus - minus * c - b),
        plus + minus * c + b, -2 * (minus + plus * c), plus + minus * c - b);
    case 'highshelf':
      return normalize(a * (plus + minus * c + b), -2 * a * (minus + plus * c), a * (plus + minus * c - b),
        plus - minus * c + b, 2 * (minus - plus * c), plus - minus * c - b);
  }
}

// Magnitude before the optional global compensation trim.
export function eqResponse(eq: EqSettings, hz: number, rate = 48000) {
  if (!eq.enabled) return 0;
  const w = 2 * Math.PI * Math.min(.5, hz / rate);
  const c = Math.cos(w), s = Math.sin(w);
  let result = 0;
  for (const band of eq.bands) {
    if (!band.enabled) continue;
    const [b0, b1, b2, a1, a2] = coefficients(band, rate);
    const num = ((b0 + b2) * c + b1) ** 2 + ((b0 - b2) * s) ** 2;
    const den = ((1 + a2) * c + a1) ** 2 + ((1 - a2) * s) ** 2;
    result += 10 * Math.log10(Math.max(1e-14, num / den));
  }
  return result;
}

// Pink-noise reference. Sample equal log-frequency intervals so that no
// single octave dominates the estimate. A/B uses measured loudness instead.
export function eqCompensation(eq: EqSettings, rate = 48000) {
  if (!eq.enabled || !eq.autoGain) return 0;
  let power = 0;
  const samples = 128;
  const ratio = Math.min(20000, rate * .48) / 20;
  for (let i = 0; i < samples; i++)
    power += 10 ** (eqResponse(eq, 20 * ratio ** ((i + .5) / samples), rate) / 10);
  return Math.max(-18, Math.min(9, -10 * Math.log10(power / samples)));
}
