import { MAX_VOLUME } from './mix';
import type { SoundSettings, Track } from './project';
import type { TempoMap } from './tempo';

// Values use Soundboard units. A continuous point interpolates FROM the
// preceding point (or base setting) TO its value.
export const AUTOMATION_PARAMETERS = {
  volume: { label: 'Volume', min: 0, max: 100, step: 1, unit: '%', cc: 7 },
  pan: { label: 'Pan', min: -100, max: 100, step: 1, unit: '', cc: 10 },
  pitch: { label: 'Pitch', min: -48, max: 48, step: .01, unit: ' st', cc: -1 },
  expression: { label: 'Expression', min: 0, max: 100, step: 1, unit: '%', cc: 11 },
  modulation: { label: 'Modulation', min: 0, max: 100, step: 1, unit: '%', cc: 1 },
  tone: { label: 'Tone', min: 0, max: 100, step: 1, unit: '%', cc: 74 },
  reverb: { label: 'Reverb', min: 0, max: 100, step: 1, unit: '%', cc: 91 },
  echo: { label: 'Echo', min: 0, max: 100, step: 1, unit: '%', cc: 94 },
  chorus: { label: 'Chorus', min: 0, max: 100, step: 1, unit: '%', cc: 93 },
  resonance: { label: 'Resonance', min: -100, max: 100, step: 1, unit: '%', cc: 71 },
  attack: { label: 'Attack', min: -100, max: 100, step: 1, unit: '%', cc: 73 },
  decay: { label: 'Decay', min: -100, max: 100, step: 1, unit: '%', cc: 75 },
  release: { label: 'Release', min: -100, max: 100, step: 1, unit: '%', cc: 72 },
  glide: { label: 'Glide time', min: 0, max: 100, step: 1, unit: '%', cc: 5 },
  portamento: { label: 'Glide enabled', min: 0, max: 100, step: 100, unit: '%', cc: 65 },
  softPedal: { label: 'Soft pedal', min: 0, max: 100, step: 100, unit: '%', cc: 67 },
  pressure: { label: 'Channel pressure', min: 0, max: 100, step: 1, unit: '%', cc: -2 }
} as const;

export type AutomationParameter = keyof typeof AUTOMATION_PARAMETERS;
export type Curve = 'step' | 'linear' | 'smooth';
export interface AutomationPoint {
  parameter: AutomationParameter;
  tick: number;
  value: number;
  curve: Curve;
  // Only used when a smooth transition is cropped. Keeping the original
  // phase interval preserves its exact shape in recording/backing excerpts.
  phase?: [number, number];
}

export const MAX_AUTOMATION_POINTS = 20000;
export const MAX_AUTOMATION_EVENTS = 640000;
export const PITCH_RANGE = 48;
// Channel volume starts at MIDI CC 100. The Soundboard fader is a separate
// gain stage, so an automation lane must not reuse that fader as its base.
export const DEFAULT_VOLUME_CONTROL = 10000 / 127;
export const parameters = Object.keys(AUTOMATION_PARAMETERS) as AutomationParameter[];

export function isParameter(value: unknown): value is AutomationParameter {
  return typeof value === 'string' && Object.hasOwn(AUTOMATION_PARAMETERS, value);
}

// Relative filter/envelope controls are neutral at exactly MIDI CC 64.
// This also initializes old projects and reused synthesizer channels safely.
export const additionalSoundDefaults = {
  chorus: 0, resonance: 0, attack: 0, decay: 0, release: 0,
  glide: 0, portamento: 0, softPedal: 0
};

export const soundControlParameters = [
  'tone', 'reverb', 'echo', 'chorus', 'resonance', 'attack', 'decay',
  'release', 'glide', 'portamento', 'softPedal'
] as const;

// RP-015 resets performance controllers, not the mixer or patch controls.
export const resetPerformanceControls = [
  ['pitch', 0], ['modulation', 0], ['expression', 100], ['pressure', 0],
  ['portamento', 0], ['softPedal', 0]
] as const;

export function isSwitchParameter(parameter: AutomationParameter): boolean {
  return parameter === 'portamento' || parameter === 'softPedal';
}

export function baseValue(sound: SoundSettings, parameter: AutomationParameter): number {
  if (parameter === 'volume') return sound.volumeControlBase ?? DEFAULT_VOLUME_CONTROL;
  if (parameter === 'expression') return 100;
  if (parameter === 'modulation' || parameter === 'pressure') return 0;
  return sound[parameter] ?? 0;
}

export function limitValue(parameter: AutomationParameter, value: number): number {
  const { min, max } = AUTOMATION_PARAMETERS[parameter];
  if (isSwitchParameter(parameter)) return value >= 50 ? 100 : 0;
  return Math.min(max, Math.max(min, value));
}

export function sortedPoints(points: readonly AutomationPoint[]): AutomationPoint[] {
  return [...new Map(points.map(point => [`${point.parameter}:${point.tick}`, point])).values()]
    .sort((left, right) => left.tick - right.tick || left.parameter.localeCompare(right.parameter));
}

export function readAutomation(raw: unknown, end: number): AutomationPoint[] {
  if (!Array.isArray(raw) || raw.length > MAX_AUTOMATION_POINTS)
    throw Error('Invalid automation list or point limit exceeded.');

  const points: AutomationPoint[] = [];
  const seen = new Set<string>();

  for (const point of raw) {
    if (!point || !isParameter(point.parameter) || !Number.isInteger(point.tick) || point.tick < 0 || point.tick >= end ||
      typeof point.value !== 'number' || !Number.isFinite(point.value) || limitValue(point.parameter, point.value) !== point.value ||
      (!['step', 'linear', 'smooth'].includes(point.curve) || isSwitchParameter(point.parameter) && point.curve !== 'step'))
      throw Error('Invalid automation point.');

    if (point.phase !== undefined && (point.curve !== 'smooth' || !Array.isArray(point.phase) ||
      point.phase.length !== 2 || !point.phase.every((value: unknown) => typeof value === 'number' && Number.isFinite(value)) ||
      point.phase[0] < 0 || point.phase[1] > 1 || point.phase[0] >= point.phase[1]))
      throw Error('Invalid automation curve phase.');

    const key = `${point.parameter}:${point.tick}`;
    if (seen.has(key))
      throw Error('Duplicate automation point.');

    seen.add(key);
    points.push({ parameter: point.parameter, tick: point.tick, value: point.value, curve: point.curve,
      ...(point.phase ? { phase: [point.phase[0], point.phase[1]] } : {}) });
  }

  return sortedPoints(points);
}

export function lanePoints(track: Track, parameter: AutomationParameter): AutomationPoint[] {
  return (track.automation ?? []).filter(point => point.parameter === parameter);
}

export function hasAutomation(track: Track, parameter: AutomationParameter): boolean {
  return Boolean(track.automation?.some(point => point.parameter === parameter));
}

// Version 1 gave a volume lane exclusive ownership of the level. Retain its
// starting value separately, including the origin of a first smooth curve.
// No synthetic points are needed, even for a project at the point limit.
export function migrateLegacyVolume(track: Track): Track {
  if (!hasAutomation(track, 'volume'))
    return track;

  return {
    ...track,
    sound: { ...track.sound, volume: 100, volumeControlBase: track.sound.volume }
  };
}

// A monotone S-curve: slow start, faster middle, slow finish. Evaluate
// a normalized subinterval without subtracting nearly equal cubic values.
function smoothFraction(progress: number, from: number, to: number): number {
  if (from + to > 1)
    return 1 - smoothFraction(1 - progress, 1 - to, 1 - from);

  const position = from + (to - from) * progress;
  const slope = (a: number, b: number) => 3 * (a + b) - 2 * (a * a + a * b + b * b);
  return progress * slope(from, position) / slope(from, to);
}

export function transitionValue(previous: number, point: AutomationPoint, fraction: number): number {
  const progress = Math.max(0, Math.min(1, fraction));
  if (progress === 1) return point.value;
  if (progress === 0 || point.curve === 'step') return previous;
  const [from, to] = point.phase ?? [0, 1];
  const weight = point.curve === 'smooth' ? smoothFraction(progress, from, to) : progress;
  return Math.max(Math.min(previous, point.value), Math.min(Math.max(previous, point.value), previous + (point.value - previous) * weight));
}

// Describe the remaining portion of an incoming transition exactly.
export function trimTransition(previousTick: number, previousValue: number, point: AutomationPoint, start: number, end: number): AutomationPoint {
  const length = point.tick - previousTick;
  if (length <= 0 || point.curve === 'step')
    return { ...point, tick: end };

  const from = (Math.max(previousTick, start) - previousTick) / length;
  const to = (Math.min(point.tick, end) - previousTick) / length;
  const next = { ...point, tick: end, value: transitionValue(previousValue, point, to) };
  if (point.curve === 'smooth' && from < to) {
    const [first, last] = point.phase ?? [0, 1];
    next.phase = [first + (last - first) * from, first + (last - first) * to];
  }
  return next;
}

export function valueAt(points: readonly AutomationPoint[], base: number, tick: number): number {
  if (tick < 0) return base;
  let previousTick = 0;
  let previousValue = base;

  for (const point of points) {
    if (point.tick > tick)
      return transitionValue(previousValue, point, (tick - previousTick) / (point.tick - previousTick));

    previousTick = point.tick;
    previousValue = point.value;
  }

  return previousValue;
}

// Move a group as one unit. A common time/value bound preserves its relative
// spacing. Never replace an unrelated point or change another parameter lane.
export function moveAutomationPoints(points: readonly AutomationPoint[], selected: ReadonlySet<number>, tickDelta: number, valueDelta: number, total: number): AutomationPoint[] | null {
  const members = points.filter(point => selected.has(point.tick));
  if (!members.length || !Number.isFinite(tickDelta) || !Number.isFinite(valueDelta))
    return null;

  const { min, max } = AUTOMATION_PARAMETERS[members[0].parameter];
  const time = Math.max(-Math.min(...members.map(point => point.tick)), Math.min(total - 1 - Math.max(...members.map(point => point.tick)), Math.round(tickDelta)));
  const offset = Math.max(min - Math.min(...members.map(point => point.value)), Math.min(max - Math.max(...members.map(point => point.value)), valueDelta));
  const occupied = new Set(points.filter(point => !selected.has(point.tick)).map(point => point.tick));
  if (members.some(point => occupied.has(point.tick + time)))
    return null;

  return members.map(point => ({ ...point, tick: point.tick + time, value: limitValue(point.parameter, point.value + offset) }));
}

// Sample continuous transitions at a target of 30 Hz, with a bound per segment.
// Imported MIDI step events are never smoothed or quantized. Explicit caps
// avoid turning a long sparse score into millions of scheduled messages.
export function sampledAutomation(track: Track, tempo: TempoMap, end: number): AutomationPoint[] {
  const result: AutomationPoint[] = [];

  for (const parameter of parameters) {
    const points = lanePoints(track, parameter).filter(point => point.tick < end);
    if (!points.length)
      continue;

    let previous = { parameter, tick: 0, value: baseValue(track.sound, parameter), curve: 'step' as Curve };
    if (points[0].tick !== 0)
      result.push(previous);

    for (const point of points) {
      if (point.curve !== 'step' && point.tick > previous.tick && point.value !== previous.value) {
        const duration = tempo.secondsAt(point.tick) - tempo.secondsAt(previous.tick);
        const count = Math.min(256, point.tick - previous.tick, Math.max(1, Math.ceil(duration * 30)));
        let lastMidiValue = parameter === 'pitch'
          ? wheelFromPitch(previous.value)
          : ccFromValue(parameter, previous.value);
        for (let index = 1; index < count; index++) {
          const tick = previous.tick + Math.round((point.tick - previous.tick) * index / count);
          const value = transitionValue(previous.value, point, (tick - previous.tick) / (point.tick - previous.tick));
          const midiValue = parameter === 'pitch' ? wheelFromPitch(value) : ccFromValue(parameter, value);
          if (midiValue === lastMidiValue)
            continue;
          result.push({ parameter, tick, value, curve: 'step' });
          lastMidiValue = midiValue;
        }
      }

      result.push({ parameter: point.parameter, tick: point.tick, value: point.value, curve: 'step' });
      previous = point;
      if (result.length > MAX_AUTOMATION_EVENTS)
        throw Error('Automation playback event limit exceeded. Reduce automation density.');
    }
  }

  return result.sort((left, right) => left.tick - right.tick || left.parameter.localeCompare(right.parameter));
}

export function parameterForCC(cc: number): AutomationParameter | undefined {
  return cc < 0 ? undefined : parameters.find(parameter => AUTOMATION_PARAMETERS[parameter].cc === cc);
}

export function valueFromCC(parameter: AutomationParameter, raw: number): number {
  if (isSwitchParameter(parameter)) return raw >= 64 ? 100 : 0;
  if (AUTOMATION_PARAMETERS[parameter].min === -100)
    return raw < 64 ? (raw - 64) * 100 / 64 : (raw - 64) * 100 / 63;

  return raw * 100 / 127;
}

export function ccFromValue(parameter: AutomationParameter, value: number): number {
  if (isSwitchParameter(parameter)) return value >= 50 ? 127 : 0;
  if (AUTOMATION_PARAMETERS[parameter].min === -100)
    return Math.round(64 + limitValue(parameter, value) * (value < 0 ? 64 : 63) / 100);

  return Math.round(limitValue(parameter, value) * 127 / 100);
}

// MIDI's conventional CC7 response is squared; the Soundboard's gain is
// linear. Fold the fader into that controller without applying it again
// on import. MIDI's 7-bit precision and custom bank modulators can still
// make a rendered MIDI mix differ slightly from the original audio.
export function exportMidiVolume(sound: SoundSettings, value = DEFAULT_VOLUME_CONTROL): number {
  const gain = Math.max(0, Math.min(MAX_VOLUME, sound.volume)) / 100;
  return Math.min(127, Math.round(ccFromValue('volume', value) * Math.sqrt(gain))) * 100 / 127;
}

// A channel-pressure event has no controller number and only one data byte.
// Share this encoding between real-time playback and the MIDI writer.
export function controlMessage(parameter: Exclude<AutomationParameter, 'pitch'>, value: number): number[] {
  const raw = ccFromValue(parameter, value);
  return parameter === 'pressure' ? [0xd0, raw] : [0xb0, AUTOMATION_PARAMETERS[parameter].cc, raw];
}

export function pitchFromWheel(raw: number, range: number): number {
  return limitValue('pitch', (raw - 8192) * range / (raw < 8192 ? 8192 : 8191));
}

export function wheelFromPitch(value: number, range = PITCH_RANGE): number {
  const bounded = Math.max(-range, Math.min(range, value));
  return Math.round(8192 + bounded * (bounded < 0 ? 8192 : 8191) / range);
}

// Used when a temporary recording or backing excerpt is shifted to tick zero.
export function sliceAutomation(track: Track, start: number, end: number): AutomationPoint[] | undefined {
  if (!track.automation?.length)
    return undefined;

  const points: AutomationPoint[] = [];
  for (const parameter of parameters) {
    const lane = lanePoints(track, parameter);
    if (!lane.length)
      continue;

    const base = baseValue(track.sound, parameter);
    points.push({ parameter, tick: 0, value: valueAt(lane, base, start), curve: 'step' });
    let previousTick = 0;
    let previousValue = base;
    for (const point of lane) {
      if (point.tick > start) {
        if (point.tick >= end) {
          if (point.curve !== 'step' && end - 1 > Math.max(start, previousTick))
            points.push({ ...trimTransition(previousTick, previousValue, point, Math.max(start, previousTick), end - 1), tick: end - start - 1 });
          break;
        }
        const clipped = point.curve !== 'step' && previousTick < start
          ? trimTransition(previousTick, previousValue, point, start, point.tick)
          : point;
        points.push({ ...clipped, tick: point.tick - start });
      }
      previousTick = point.tick;
      previousValue = point.value;
    }
  }

  return sortedPoints(points);
}

export type ImportedSound = Partial<Omit<SoundSettings, 'repetition'>>;

// A single initial setting belongs to the Sound tab, except for volume.
// Keep imported channel volume in automation with a neutral fader so it
// is not applied a second time as linear gain.
export function importedControls(points: readonly AutomationPoint[], defaults: ImportedSound = {}): {
  sound: ImportedSound; automation: AutomationPoint[];
} {
  const sound = { ...defaults };
  const automation: AutomationPoint[] = [];
  const sorted = sortedPoints(points);

  if (defaults.volume !== undefined && !sorted.some(point => point.parameter === 'volume'))
    sorted.push({ parameter: 'volume', tick: 0, value: defaults.volume, curve: 'step' });

  for (const parameter of parameters) {
    const lane = sorted.filter(point => point.parameter === parameter);
    if (!lane.length)
      continue;

    if (parameter === 'volume') {
      sound.volume = 100;
      sound.volumeControlBase = defaults.volumeControlBase ?? defaults.volume ?? DEFAULT_VOLUME_CONTROL;
      automation.push(...lane);
      continue;
    }

    if (parameter !== 'expression' && parameter !== 'modulation' && parameter !== 'pressure' && parameter !== 'pitch') {
      if (lane[0].tick === 0) {
        sound[parameter] = lane[0].value;
        if (lane.length === 1)
          continue;
      }
    }

    automation.push(...lane);
  }

  return { sound, automation: sortedPoints(automation) };
}
