import type { EditorLayout, Note, Patch } from './project';

export interface Row {
  label: string;
  key: number;
  string?: number;
}

export const noteName = (key: number) => `${[
  'C',
  'C♯',
  'D',
  'D♯',
  'E',
  'F',
  'F♯',
  'G',
  'G♯',
  'A',
  'A♯',
  'B'
][key % 12]}${Math.floor(key / 12) - 1}`;
const drumNames = [
  'Acoustic Bass Drum',
  'Kick',
  'Side Stick',
  'Snare',
  'Clap',
  'Electric Snare',
  'Low Floor Tom',
  'Closed Hi-hat',
  'High Floor Tom',
  'Pedal Hi-hat',
  'Low Tom',
  'Open Hi-hat',
  'Low Mid Tom',
  'High Mid Tom',
  'Crash 1',
  'High Tom',
  'Ride 1',
  'Chinese Cymbal',
  'Ride Bell',
  'Tambourine',
  'Splash',
  'Cowbell',
  'Crash 2',
  'Vibraslap',
  'Ride 2',
  'High Bongo',
  'Low Bongo',
  'Mute Conga',
  'Open Conga',
  'Low Conga',
  'High Timbale',
  'Low Timbale',
  'High Agogo',
  'Low Agogo',
  'Cabasa',
  'Maracas',
  'Short Whistle',
  'Long Whistle',
  'Short Guiro',
  'Long Guiro',
  'Claves',
  'High Wood Block',
  'Low Wood Block',
  'Mute Cuica',
  'Open Cuica',
  'Mute Triangle',
  'Open Triangle'
];
const gmDrums = new Map(drumNames.map((name, index) => [35 + index, name]));

// Editor preference and physical instrument identity are separate. Auto
// always means a pitch grid for pitched instruments.
export function layoutFor(patch: Patch): EditorLayout {
  return patch.isDrum ? 'percussion' : patch.layout ?? 'keyboard';
}

export function instrumentFamily(patch: Patch): EditorLayout {
  if (patch.isDrum)
    return 'percussion';

  // Custom banks have no reliable GM family. An explicit layout or tuning
  // is a user-provided hint; otherwise use a generic pitched surface.
  if (patch.bankId)
    return patch.layout ?? (patch.tuning?.length ? 'tablature' : 'melodic');

  const program = patch.program;

  if (program <= 5 || (program >= 16 && program <= 23) || (program >= 80 && program <= 87))
    return 'keyboard';

  if (program >= 24 && program <= 37)
    return 'tablature';

  if (program >= 40 && program <= 43)
    return 'strings';

  if (program >= 8 && program <= 14)
    return 'mallet';

  return 'melodic';
}

// GM-based starter mappings, not claims about the physical limits of every variation.
export function tuning(patch: Patch): number[] {
  if (patch.tuning?.length)
    return [...patch.tuning];

  if (patch.bankId)
    return (patch.layout === 'strings' || instrumentFamily(patch) === 'strings') ? [76, 69, 62, 55] : [64, 59, 55, 50, 45, 40];

  if (patch.program >= 32 && patch.program <= 39)
    return [43, 38, 33, 28];

  if (patch.program === 40)
    return [76, 69, 62, 55];

  if (patch.program === 41)
    return [69, 62, 55, 48];

  if (patch.program === 42)
    return [57, 50, 43, 36];

  if (patch.program === 43)
    return [43, 38, 33, 28];

  return (patch.layout === 'strings' || instrumentFamily(patch) === 'strings')
    ? [76, 69, 62, 55]
    : [64, 59, 55, 50, 45, 40];
}

export function rowsFor(patch: Patch, notes: Note[]): Row[] {
  const layout = layoutFor(patch);

  if (layout === 'percussion') {
    const defaultKeys = patch.bankId
      ? Array.from({ length: 128 }, (_, key) => key)
      : [...gmDrums.keys()];

    const keys = new Set([...defaultKeys, ...notes.map(note => note.key)]);

    return [...keys].sort((left, right) => left - right).map(key => ({ key, label: `${(patch.bankId ? undefined : gmDrums.get(key)) ?? 'Drum'} · ${key}` }));
  }

  if (layout === 'tablature' || layout === 'strings') {
    const openStrings = tuning(patch);

    if (openStrings.length) {
      return [
        ...openStrings.map((key, string) => ({ key, string, label: `${noteName(key)} · ${string + 1}` })),
        { key: -1, label: 'Unassigned' }
      ];
    }
  }

  return Array.from({ length: 128 }, (_, index) => ({ key: 127 - index, label: noteName(127 - index) }));
}

export function rowForNote(rows: Row[], note: Note): number {
  if (rows[0]?.string === undefined)
    return rows.findIndex(row => row.key === note.key);

  const valid = (row: Row) =>
    row.string !== undefined &&
    note.key >= row.key &&
    note.key - row.key <= 24;
  const explicit = rows.findIndex(row => row.string === note.fingering?.string && valid(row));

  if (explicit >= 0)
    return explicit;

  const first = rows.findIndex(valid);

  return first >= 0 ? first : rows.length - 1;
}

export function noteOnRow(row: Row, offset: number): Pick<Note, 'key' | 'fingering'> | null {
  if (row.key < 0 || (row.string !== undefined && row.key + offset > 127))
    return null;

  return row.string === undefined ? { key: row.key, fingering: undefined } : { key: row.key + offset, fingering: { string: row.string } };
}
