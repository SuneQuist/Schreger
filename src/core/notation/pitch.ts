import type { Note, Patch } from '../project';

export type Clef = 'treble' | 'bass' | 'alto' | 'percussion';
export type Accidental = '' | '#' | 'b' | 'n';

const LETTERS = ['c', 'd', 'e', 'f', 'g', 'a', 'b'];
const SEMITONES = [0, 2, 4, 5, 7, 9, 11];
const SHARP_NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const FLAT_NAMES = ['c', 'db', 'd', 'eb', 'e', 'f', 'gb', 'g', 'ab', 'a', 'bb', 'b'];

export const KEY_SIGNATURES = [
  'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#',
  'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'
] as const;

export function signatureFromFifths(fifths: number): string | undefined {
  if (!Number.isInteger(fifths) || Math.abs(fifths) > 7)
    return undefined;

  return KEY_SIGNATURES[fifths >= 0 ? fifths : 7 - fifths];
}

export function clefFor(instrument: Patch): Clef {
  if (instrument.isDrum)
    return 'percussion';

  if (instrument.bankId)
    return 'treble';

  const program = instrument.program;

  if (program === 41)
    return 'alto';

  if ((program >= 32 && program <= 39) || program === 42 || program === 43 ||
      program === 58 || program === 70)
    return 'bass';

  return 'treble';
}

export function pitchFromSpelling(spelling: string): number | null {
  const match = /^([a-g])([#b]{0,2}|n)\/?(-?\d+)$/i.exec(spelling);

  if (!match)
    return null;

  const letter = LETTERS.indexOf(match[1].toLowerCase());
  const accidental = match[2];
  const octave = Number(match[3]);
  const shift = accidental.startsWith('#') ? accidental.length :
    accidental.startsWith('b') ? -accidental.length : 0;

  return (octave + 1) * 12 + SEMITONES[letter] + shift;
}

export function signatureAccidental(letter: string, signature: string): Accidental {
  const sharpOrder = 'fcgdaeb';
  const flatOrder = 'beadgcf';
  const sharpCount = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'].indexOf(signature);
  const flatCount = ['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'].indexOf(signature);

  if (sharpCount > 0 && sharpOrder.slice(0, sharpCount).includes(letter))
    return '#';

  if (flatCount > 0 && flatOrder.slice(0, flatCount).includes(letter))
    return 'b';

  return '';
}

export function spellPitch(note: Note, signature = 'C'): string {
  const spelling = note.notation?.spelling?.toLowerCase();

  if (spelling && pitchFromSpelling(spelling) === note.key) {
    const match = /^([a-g][#bn]{0,2})\/?(-?\d+)$/.exec(spelling);

    if (match)
      return `${match[1]}/${match[2]}`;
  }

  // Prefer a spelling belonging to the selected key, including Cb and B#.
  for (const letter of LETTERS) {
    const accidental = signatureAccidental(letter, signature);
    const octave = Math.floor(note.key / 12) - 1;

    for (const candidateOctave of [octave, octave - 1, octave + 1]) {
      const candidate = `${letter}${accidental}/${candidateOctave}`;

      if (pitchFromSpelling(candidate) === note.key)
        return candidate;
    }
  }

  const names = ['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'].includes(signature)
    ? FLAT_NAMES : SHARP_NAMES;

  return `${names[note.key % 12]}/${Math.floor(note.key / 12) - 1}`;
}

// A diatonic step counts staff positions, not semitones. C4 is step 28.
export function staffStep(spelling: string): number {
  const [name, octave] = spelling.split('/');

  return Number(octave) * 7 + LETTERS.indexOf(name[0]);
}

export function bottomStep(clef: Clef): number {
  if (clef === 'bass') return 18; // G2
  if (clef === 'alto') return 24; // F3
  return 30; // E4, also used by VexFlow's percussion staff geometry
}

export function spellingAtStep(step: number, accidental: Accidental, signature: string): string {
  const letter = LETTERS[((step % 7) + 7) % 7];
  const octave = Math.floor(step / 7);
  const modifier = accidental === 'n' ? 'n' : accidental || signatureAccidental(letter, signature);

  return `${letter}${modifier}/${octave}`;
}

// Common GM percussion positions. Other sounds receive an explicitly labelled position.
const DRUM_POSITIONS: Record<number, string> = {
  35: 'd/4', 36: 'f/4', 37: 'c/5', 38: 'c/5', 39: 'b/4', 40: 'c/5',
  41: 'g/4', 42: 'g/5', 43: 'a/4', 44: 'd/4', 45: 'a/4', 46: 'g/5',
  47: 'd/5', 48: 'e/5', 49: 'a/5', 50: 'f/5', 51: 'f/5', 52: 'b/5',
  53: 'e/5', 55: 'a/5', 57: 'b/5', 59: 'f/5'
};

export function drumSpelling(key: number): string {
  return DRUM_POSITIONS[key] ?? 'b/4';
}
