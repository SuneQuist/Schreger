import { instrumentFamily, tuning } from './instruments';
import { PPQ, type Note, type Patch } from './project';

export const PITCH_CLASSES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'] as const;

export const CHORD_QUALITIES = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  diminished: [0, 3, 6],
  augmented: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  dominant7: [0, 4, 7, 10],
  major7: [0, 4, 7, 11],
  minor7: [0, 3, 7, 10]
} as const;

export type ChordQuality = keyof typeof CHORD_QUALITIES;
export type HarmonyStyle = 'block' | 'arpeggio' | 'root-fifth';
export type ScaleMode = 'major' | 'minor';
export type GeneratedNote = Omit<Note, 'id'>;

export interface Chord {
  root: number;
  quality: ChordQuality;
}

export interface ProgressionPreset {
  name: string;
  mode: ScaleMode;
  degrees: number[];
}

export const PROGRESSIONS: readonly ProgressionPreset[] = [
  { name: 'I – V – vi – IV', mode: 'major', degrees: [0, 4, 5, 3] },
  { name: 'I – IV – V – I', mode: 'major', degrees: [0, 3, 4, 0] },
  { name: 'ii – V – I', mode: 'major', degrees: [1, 4, 0] },
  { name: 'vi – IV – I – V', mode: 'major', degrees: [5, 3, 0, 4] },
  { name: 'i – VI – III – VII', mode: 'minor', degrees: [0, 5, 2, 6] },
  { name: 'i – iv – v – i', mode: 'minor', degrees: [0, 3, 4, 0] },
  { name: 'i – VII – VI – VII', mode: 'minor', degrees: [0, 6, 5, 6] }
];

const QUALITY_LABELS: Record<ChordQuality, string> = {
  major: '', minor: 'm', diminished: 'dim', augmented: 'aug',
  sus2: 'sus2', sus4: 'sus4', dominant7: '7', major7: 'maj7', minor7: 'm7'
};

export function chordName(chord: Chord): string {
  return `${PITCH_CLASSES[chord.root]}${QUALITY_LABELS[chord.quality]}`;
}

export function progression(root: number, preset: ProgressionPreset): Chord[] {
  const scale = preset.mode === 'major'
    ? [0, 2, 4, 5, 7, 9, 11]
    : [0, 2, 3, 5, 7, 8, 10];
  const qualities: ChordQuality[] = preset.mode === 'major'
    ? ['major', 'minor', 'minor', 'major', 'major', 'minor', 'diminished']
    : ['minor', 'diminished', 'major', 'minor', 'minor', 'major', 'major'];

  return preset.degrees.map(degree => ({
    root: (root + scale[degree]) % 12,
    quality: qualities[degree]
  }));
}

export function harmonyStyles(instrument: Patch): HarmonyStyle[] {
  const layout = instrumentFamily(instrument);

  if (layout === 'percussion')
    return [];

  if (!instrument.bankId && instrument.program >= 32 && instrument.program <= 39)
    return layout === 'strings' || layout === 'melodic'
      ? ['root-fifth', 'arpeggio']
      : ['root-fifth', 'arpeggio', 'block'];

  if (layout === 'strings' || layout === 'melodic')
    return ['arpeggio', 'root-fifth'];

  return ['block', 'arpeggio', 'root-fifth'];
}

export function harmonyOctave(instrument: Patch): number {
  const layout = instrumentFamily(instrument);

  if (layout === 'tablature' || layout === 'strings')
    return Math.max(0, Math.min(8, Math.floor(Math.min(...tuning(instrument)) / 12) - 1));

  if (!instrument.bankId && [32, 33, 34, 35, 36, 37, 38, 39, 43, 58, 70].includes(instrument.program))
    return 2;

  return 4;
}

interface Voice {
  key: number;
  fingering?: { string: number };
}

interface StringVoice extends Voice {
  fingering: { string: number };
  fret: number;
}

function stringCandidates(key: number, openStrings: number[]): StringVoice[] {
  const candidates: StringVoice[] = [];

  for (const [string, openKey] of openStrings.entries()) {
    for (let fret = (key % 12 - openKey % 12 + 12) % 12; fret <= 24; fret += 12) {
      if (openKey + fret <= 127)
        candidates.push({ key: openKey + fret, fingering: { string }, fret });
    }
  }

  return candidates.sort((left, right) =>
    Math.abs(left.key - key) - Math.abs(right.key - key) || left.fret - right.fret);
}

// Search distinct strings for the chord's pitch classes. Open strings do not
// count against the four-fret hand span. Prefer the requested register.
function frettedChord(keys: number[], openStrings: number[]): Voice[] {
  const options = keys.map(key => stringCandidates(key, openStrings));
  const chosen: StringVoice[] = [];
  const usedStrings = new Set<number>();
  let best: StringVoice[] | null = null;
  let bestCost = Infinity;

  function search(index: number, cost: number, lowFret: number, highFret: number) {
    if (cost >= bestCost)
      return;

    if (index === options.length) {
      best = [...chosen];
      bestCost = cost;
      return;
    }

    for (const candidate of options[index]) {
      const string = candidate.fingering.string;

      if (usedStrings.has(string))
        continue;

      const low = candidate.fret ? Math.min(lowFret, candidate.fret) : lowFret;
      const high = Math.max(highFret, candidate.fret);

      if (low !== Infinity && high - low > 4)
        continue;

      const pitchCost = Math.abs(candidate.key - keys[index]) + candidate.fret * 0.3;
      usedStrings.add(string);
      chosen.push(candidate);

      search(index + 1, cost + pitchCost, low, high);

      chosen.pop();
      usedStrings.delete(string);
    }
  }

  search(0, 0, Infinity, 0);

  if (!best)
    throw Error('No matching chord fingering for this tuning. Try an arpeggio.');

  return (best as StringVoice[]).map(({ key, fingering }) => ({ key, fingering }));
}

function voicesFor(chord: Chord, octave: number, instrument: Patch, style: HarmonyStyle): Voice[] {
  const root = (octave + 1) * 12 + chord.root;
  const intervals = CHORD_QUALITIES[chord.quality];
  // Use the chord's actual fifth (diminished and augmented chords included).
  const steps = style === 'root-fifth' ? [0, intervals[2]] : intervals;
  const keys = steps.map(interval => root + interval);

  if (keys.some(key => key < 0 || key > 127))
    throw Error('Chord is outside the MIDI note range. Choose another octave.');

  const layout = instrumentFamily(instrument);

  if (layout !== 'strings' && layout !== 'tablature')
    return keys.map(key => ({ key }));

  const openStrings = tuning(instrument);

  if (style === 'block')
    return frettedChord(keys, openStrings);

  return keys.map(key => {
    const candidate = stringCandidates(key, openStrings)[0];

    if (!candidate)
      throw Error('A chord tone cannot be played with this string tuning.');

    return { key: candidate.key, fingering: candidate.fingering };
  });
}

export interface HarmonyOptions {
  chords: readonly Chord[];
  octave: number;
  style: HarmonyStyle;
  ticksPerChord: number;
  step: number;
  velocity: number;
}

export function generateHarmony(instrument: Patch, options: HarmonyOptions): GeneratedNote[] {
  const { chords, octave, style, ticksPerChord, step, velocity } = options;

  if (!harmonyStyles(instrument).includes(style))
    throw Error('Choose a playing style supported by this instrument.');

  if (!chords.length || chords.length > 32 || !Number.isInteger(octave) ||
      octave < 0 || octave > 8 || !Number.isInteger(ticksPerChord) ||
      ticksPerChord < PPQ / 8 || ticksPerChord > 48 * PPQ ||
      !Number.isInteger(step) || step < PPQ / 8 || step > 4 * PPQ ||
      !Number.isInteger(velocity) || velocity < 1 || velocity > 127)
    throw Error('Invalid chord or timing settings.');

  const notes: GeneratedNote[] = [];

  for (const [index, chord] of chords.entries()) {
    if (!Number.isInteger(chord.root) || chord.root < 0 || chord.root > 11 ||
        !Object.hasOwn(CHORD_QUALITIES, chord.quality))
      throw Error('Invalid chord.');

    const voices = voicesFor(chord, octave, instrument, style);
    const start = index * ticksPerChord;

    if (style === 'block') {
      for (const voice of voices)
        notes.push({ ...voice, start, duration: ticksPerChord, velocity });

      continue;
    }

    // Single-note patterns avoid impossible simultaneous notes on winds,
    // bowed strings and bass. Never cross into the following chord.
    for (let offset = 0; offset < ticksPerChord; offset += step) {
      const voice = voices[Math.floor(offset / step) % voices.length];
      const duration = Math.min(step, ticksPerChord - offset);

      notes.push({ ...voice, start: start + offset, duration, velocity });
    }
  }

  return notes;
}

// General MIDI drum kits have a conventional mapping. Imported/custom banks
// may not, so the interface does not offer these patterns for those banks.
export function generateBeat(instrument: Patch, bars: number, meter: [number, number], halfTime: boolean): GeneratedNote[] {
  if (!instrument.isDrum || instrument.bankId)
    throw Error('Built-in beats require a General MIDI drum kit.');

  if (!Number.isInteger(bars) || bars < 1 || bars > 32 ||
      !Number.isInteger(meter[0]) || meter[0] < 1 || meter[0] > 12 ||
      ![2, 4, 8, 16].includes(meter[1]))
    throw Error('Invalid beat length or meter.');

  const beat = PPQ * 4 / meter[1];
  const notes: GeneratedNote[] = [];

  function add(key: number, start: number, velocity: number) {
    notes.push({ key, start, duration: Math.min(PPQ / 4, beat / 2), velocity });
  }

  for (let bar = 0; bar < bars; bar++) {
    for (let index = 0; index < meter[0]; index++) {
      const start = (bar * meter[0] + index) * beat;
      add(42, start, 78);
      add(42, start + beat / 2, 60);

      if (index === 0 || (!halfTime && meter[0] === 4 && index === 2))
        add(36, start, 108);

      if (halfTime ? index === Math.floor(meter[0] / 2) && index > 0 : index % 2 === 1)
        add(38, start, 100);
    }
  }

  return notes;
}
