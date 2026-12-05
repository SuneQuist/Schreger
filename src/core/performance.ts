import { barTicks, clamp, makeNote, MAX_PROJECT_BARS, PPQ, type Fingering, type Note, type Project, type Track } from './project';
import { TempoMap } from './tempo';
import { instrumentFamily, noteName, rowsFor, tuning } from './instruments';

export interface PlayedPitch {
  key: number;
  velocity: number;
  fingering?: Fingering;
}

export interface PlayingKey {
  key: number;
  label: string;
  black: boolean;
  position: number;
  code?: string;
}

const WHITE_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
const BLACK_CODES = ['KeyW', 'KeyE', 'KeyT', 'KeyY', 'KeyU', 'KeyO', 'KeyP'];

// A two-octave keyboard, beginning on C. Positions are in white-key widths.
export function playingKeys(octave: number): PlayingKey[] {
  const first = (clamp(Math.round(octave), 0, 7) + 1) * 12;
  let white = 0;
  let black = 0;

  return Array.from({ length: 24 }, (_, offset) => {
    const key = first + offset;
    const accidental = [1, 3, 6, 8, 10].includes(key % 12);
    const position = accidental ? white - .5 : white;
    const code = accidental ? BLACK_CODES[black++] : WHITE_CODES[white++];

    return { key, label: noteName(key), black: accidental, position, code };
  });
}

export function playingStrings(track: Track): number[] {
  return tuning(track.instrument);
}

export interface DrumPad {
  key: number;
  label: string;
  code?: string;
  kind: 'cymbal' | 'drum' | 'pad';
}

const PAD_CODES = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyZ', 'KeyX', 'KeyC', 'KeyV'];
const KIT_KEYS = [42, 49, 51, 46, 48, 47, 45, 50, 36, 38, 39, 37];

export function drumPads(track: Track, page: number): DrumPad[] {
  const rows = rowsFor(track.instrument, track.notes);
  const mapped = new Map(rows.map(row => [row.key, row.label]));
  const first = track.instrument.bankId ? [] : KIT_KEYS;
  const keys = [...first, ...rows.map(row => row.key).filter(key => !first.includes(key))];

  return keys.slice(page * 12, page * 12 + 12).map((key, index) => ({
    key,
    label: mapped.get(key) ?? `Drum · ${key}`,
    code: PAD_CODES[index],
    kind: track.instrument.bankId || page > 0 ? 'pad' : index < 4 ? 'cymbal' : 'drum'
  }));
}

export function performanceKind(track: Track) {
  return instrumentFamily(track.instrument);
}

export interface Take {
  // Relative musical ticks, measured from the Record button press. Leading
  // silence is retained; no project data is modified by this object.
  notes: Note[];
  duration: number;
}

interface HeldNote {
  pitch: PlayedPitch;
  start: number;
}

export class PerformanceCapture {
  private held = new Map<string, HeldNote>();
  private notes: Note[] = [];
  private tempo: TempoMap;
  private markerSeconds: number;
  readonly limit: number;

  constructor(project: Project, readonly marker: number, readonly startClock: number) {
    this.tempo = new TempoMap(project);
    this.markerSeconds = this.tempo.secondsAt(marker);
    this.limit = Math.max(0, MAX_PROJECT_BARS * barTicks(project) - marker);
  }

  tickAt(clock: number): number {
    const seconds = this.markerSeconds + Math.max(0, clock - this.startClock);
    return clamp(Math.round(this.tempo.tickAt(seconds) - this.marker), 0, this.limit);
  }

  press(id: string, pitch: PlayedPitch, clock: number) {
    const start = this.tickAt(clock);

    if (this.held.has(id) || start >= this.limit || this.notes.length + this.held.size >= 20000)
      return;

    this.held.set(id, { pitch: { ...pitch }, start });
  }

  release(id: string, clock: number) {
    const held = this.held.get(id);

    if (!held)
      return;

    this.held.delete(id);
    const end = clamp(this.tickAt(clock), held.start + 1, this.limit);
    const { pitch, start } = held;
    const note = makeNote(pitch.key, start, end - start, pitch.velocity);

    if (pitch.fingering)
      note.fingering = { ...pitch.fingering };

    this.notes.push(note);
  }

  finish(clock: number): Take {
    for (const id of [...this.held.keys()])
      this.release(id, clock);

    return {
      notes: [...this.notes].sort((left, right) => left.start - right.start || left.key - right.key),
      duration: Math.max(this.tickAt(clock), ...this.notes.map(note => note.start + note.duration), 0)
    };
  }
}

export function quantizeTake(take: Take, step: number, limit: number): Take {
  if (!step || !Number.isFinite(step))
    return take;

  const notes = take.notes.flatMap(note => {
    const start = Math.round(note.start / step) * step;

    if (start >= limit)
      return [];

    const end = Math.min(limit, Math.max(start + step, Math.round((note.start + note.duration) / step) * step));

    return [{ ...note, start, duration: end - start }];
  });

  return { notes, duration: Math.min(limit, Math.max(take.duration, ...notes.map(note => note.start + note.duration), 0)) };
}

// Review an isolated, temporary project at the same local tempo as the take.
// Shift the original tempo changes, rather than assuming constant BPM.
export function reviewProject(project: Project, track: Track, take: Take, marker: number): Project {
  const tempo = new TempoMap(project);
  const bpm = tempo.points.filter(point => point.tick <= marker).at(-1)?.bpm ?? project.bpm;
  const bars = Math.max(1, Math.ceil(take.duration / barTicks(project)));
  const end = marker + bars * barTicks(project);

  return {
    ...project,
    bpm,
    bars,
    tempoChanges: tempo.points.filter(point => point.tick > marker && point.tick < end)
      .map(point => ({ tick: point.tick - marker, bpm: point.bpm })),
    tracks: [{ ...track, notes: take.notes, sections: undefined, editorBars: undefined, muted: false, solo: false }],
    patterns: []
  };
}

export const DEFAULT_RECORD_SNAP = PPQ / 4;
