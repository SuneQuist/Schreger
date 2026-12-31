import { renderTrackSections } from './arrangement-render';
import { baseValue, lanePoints, limitValue, MAX_AUTOMATION_POINTS, parameters, sliceAutomation, sortedPoints, trimTransition, valueAt, type AutomationParameter, type AutomationPoint } from './automation';
import { audibleTracks, measureAt, meterTicks, ticksForBars, clamp, makeNote, MAX_PROJECT_BARS, PPQ, type Fingering, type Note, type Project, type Track } from './project';
import { TempoMap } from './tempo';
import { placeCopies } from './composition';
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
  automation?: AutomationPoint[];
}

interface HeldNote {
  pitch: PlayedPitch;
  start: number;
}

export class PerformanceCapture {
  private held = new Map<string, HeldNote>();
  private notes: Note[] = [];
  private controls = new Map<string, AutomationPoint>();
  private tempo: TempoMap;
  private markerSeconds: number;
  readonly limit: number;

  constructor(project: Project, readonly marker: number, readonly startClock: number, maxDuration = Infinity) {
    this.tempo = new TempoMap(project);
    this.markerSeconds = this.tempo.secondsAt(marker);
    const available = Math.max(0, ticksForBars(project, MAX_PROJECT_BARS) - marker);
    const requested = Number.isNaN(maxDuration) ? available : Math.floor(maxDuration);
    // A placed source passage can have less writable space than its position
    // in the arrangement. Bound notes and controllers before the UI polls.
    this.limit = Math.max(0, Math.min(available, requested));
  }

  tickAt(clock: number): number {
    const seconds = this.markerSeconds + Math.max(0, clock - this.startClock);
    return clamp(Math.round(this.tempo.tickAt(seconds) - this.marker), 0, this.limit);
  }

  press(id: string, pitch: PlayedPitch, clock: number) {
    const start = this.tickAt(clock);

    if (clock < this.startClock || this.held.has(id) || start >= this.limit || this.notes.length + this.held.size >= 20000)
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
    note.entryVelocity = 'authored';
    note.entryDuration = 'authored';

    if (pitch.fingering)
      note.fingering = { ...pitch.fingering };

    this.notes.push(note);
  }

  control(parameter: AutomationParameter, value: number, clock: number) {
    if (clock < this.startClock || !Number.isFinite(value)) return true;
    const tick = this.tickAt(clock);
    if (tick >= this.limit) return true;
    const identity = `${parameter}:${tick}`;
    if (!this.controls.has(identity) && this.controls.size >= MAX_AUTOMATION_POINTS)
      return false;
    this.controls.set(identity, { parameter, tick, value: limitValue(parameter, value), curve: 'step' });
    return true;
  }

  finish(clock: number): Take {
    for (const id of [...this.held.keys()])
      this.release(id, clock);

    const automation = sortedPoints([...this.controls.values()]);
    return {
      ...(automation.length ? { automation } : {}),
      notes: [...this.notes].sort((left, right) => left.start - right.start || left.key - right.key),
      duration: Math.max(this.tickAt(clock), ...this.notes.map(note => note.start + note.duration), ...automation.map(point => point.tick + 1), 0)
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

  return { ...take, notes, duration: Math.min(limit, Math.max(take.duration, ...notes.map(note => note.start + note.duration), 0)) };
}

// Review an isolated, temporary project at the same local tempo as the take.
// Shift the original tempo changes, rather than assuming constant BPM.
export function reviewProject(project: Project, track: Track, take: Take, marker: number): Project {
  const tempo = new TempoMap(project);
  const bpm = tempo.points.filter(point => point.tick <= marker).at(-1)?.bpm ?? project.bpm;
  const localMeter = measureAt(project, marker).meter;
  const bars = Math.max(1, Math.ceil(take.duration / meterTicks(localMeter)));
  const end = marker + bars * meterTicks(localMeter);

  return {
    ...project,
    bpm,
    bars,
    timeSignature: localMeter,
    meterChanges: undefined,
    tempoChanges: tempo.points.filter(point => point.tick > marker && point.tick < end)
      .map(point => ({ tick: point.tick - marker, bpm: point.bpm })),
    tracks: [{ ...track, notes: take.notes, automation: take.automation, sections: undefined, editorBars: undefined, muted: false, solo: false }],
    patterns: []
  };
}

export const DEFAULT_RECORD_SNAP = PPQ / 4;

// A backing project is a disposable transport snapshot. Extend it to the
// recording limit so the performer can continue beyond the written ending.
// The live voice has its own channel and is never part of these tracks.
export function backingProject(project: Project, listening: Project | undefined, track: Track, marker: number, previous?: Take): Project {
  const tracks = (listening ? audibleTracks(listening) : []).map(item => ({ ...item, muted: false, solo: false }));

  if (previous?.notes.length) {
    tracks.push({
      ...track, id: `${track.id}:overdub`, muted: false, solo: false, sections: undefined,
      notes: previous.notes.map(note => ({ ...note, start: marker + note.start })),
      automation: previous.automation?.map(point => ({ ...point, tick: marker + point.tick }))
    });
  }

  return { ...project, bars: MAX_PROJECT_BARS, tracks, patterns: [] };
}

// Listen to only the time occupied by the take, including accompaniment
// notes held across its starting marker. No notes outside the review range
// are retained in this temporary playback project.
export function accompaniedReview(project: Project, listening: Project, track: Track, take: Take, marker: number): Project {
  const result = reviewProject(project, track, take, marker);
  const end = marker + take.duration;
  const backing = audibleTracks(listening).flatMap(source => renderTrackSections(source)).map(({ track: item }) => ({
    ...item, muted: false, solo: false, sections: undefined, editorBars: undefined,
    automation: sliceAutomation(item, marker, end),
    notes: item.notes.flatMap(note => {
      const start = Math.max(marker, note.start);
      const stop = Math.min(end, note.start + note.duration);

      return stop > start ? [{ ...note, start: start - marker, duration: stop - start }] : [];
    })
  }));

  return { ...result, tracks: [...backing, { ...result.tracks[0], id: `${track.id}:review` }] };
}

// Overdubbing is an addition to an unaccepted take, not a destructive edit
// of the original project. Earlier passes retain priority on collisions.
export function overdubTake(previous: Take, next: Take, track: Track): Take {
  const available = Math.max(0, 20000 - previous.notes.length);
  const placement = placeCopies(previous.notes, next.notes.slice(0, available), track.instrument, undefined, true);

  const automation = sortedPoints([...(next.automation ?? []), ...(previous.automation ?? [])]);
  if (automation.length > MAX_AUTOMATION_POINTS)
    throw Error('The combined recording exceeds the automation point limit.');
  return { notes: placement.notes, duration: Math.max(previous.duration, next.duration), ...(automation.length ? { automation } : {}) };
}

// Keep existing automation points at identical ticks. Bound recorded changes
// to the take's region, restoring the prior value for subsequent music.
// A linear curve crossing the start gets an anchor one tick earlier so its
// pre-take portion retains its original slope.
export function mergeRecordedAutomation(track: Track, take: Take, marker: number, end: number): AutomationPoint[] | undefined {
  if (!take.automation?.length)
    return track.automation;

  const points = [...(track.automation ?? [])];
  const stop = marker + take.duration;
  for (const parameter of parameters) {
    const recorded = take.automation.filter(point => point.parameter === parameter);
    if (!recorded.length) continue;
    const lane = lanePoints(track, parameter);
    const base = baseValue(track.sound, parameter);
    const before = lane.find(point => point.tick >= marker);
    if (marker > 0 && before && before.curve !== 'step' && !lane.some(point => point.tick === marker - 1)) {
      const previous = lane.filter(point => point.tick < marker).at(-1);
      points.push(trimTransition(previous?.tick ?? 0, previous?.value ?? base, before, previous?.tick ?? 0, marker - 1));
    }
    const existing = new Set(lane.map(point => point.tick));
    if (recorded[0].tick > 0 && !existing.has(marker))
      points.push({ parameter, tick: marker, value: base, curve: 'step' });
    for (const point of recorded) {
      const tick = marker + point.tick;
      if (tick < end && !existing.has(tick))
        points.push({ ...point, tick });
    }
    if (stop < end && !existing.has(stop)) {
      points.push({ parameter, tick: stop, value: valueAt(lane, base, stop), curve: 'step' });
      const next = lane.find(point => point.tick > stop);
      if (next?.curve === 'smooth') {
        const previous = lane.filter(point => point.tick < stop).at(-1);
        points.push(trimTransition(previous?.tick ?? 0, previous?.value ?? base, next, stop, next.tick));
      }
    }
  }
  return sortedPoints(points);
}
