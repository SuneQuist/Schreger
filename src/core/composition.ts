import { shapePhrase, type Humanize } from './humanize';
import { clamp, PPQ, uid, type Note, type Pattern, type Patch } from './project';
import { bassTuning, instrumentFamily, layoutFor, noteOnRow, retainedBassFingering, rowForNote, rowsFor, tuning, type FingeringPatch, type Row } from './instruments';
import { pitchFromSpelling } from './notation/pitch';

// A pattern is a reusable snapshot, not another playback track. Its notes
// start at zero and receive fresh identities whenever they are inserted.
export function capturePattern(
  notes: readonly Note[],
  name: string,
  instrument: Patch
): Pattern {
  if (!notes.length)
    throw Error('Select at least one note first.');

  const start = Math.min(...notes.map(note => note.start));
  const end = Math.max(...notes.map(note => note.start + note.duration));

  return {
    id: uid(),
    name: name.trim().slice(0, 200) || 'Pattern',
    duration: end - start,
    percussion: instrument.isDrum,
    notes: notes.map(note => ({
      ...structuredClone(note),
      id: uid(),
      start: note.start - start
    }))
  };
}

export function insertPattern(
  pattern: Pattern,
  start: number,
  totalTicks: number,
  instrument: FingeringPatch,
  clipAtEnd = false
): Note[] {
  if (pattern.percussion !== instrument.isDrum)
    throw Error('Use a matching melodic or percussion track.');

  if (!Number.isInteger(start) || start < 0 || start >= totalTicks ||
      (!clipAtEnd && start + pattern.duration > totalTicks))
    throw Error('The pattern would extend beyond the arrangement. Add more bars first.');

  const layout = layoutFor(instrument);
  const family = instrumentFamily(instrument);
  const strings = [layout, family].some(kind => kind === 'tablature' || kind === 'strings') ? tuning(instrument) : [];

  const bass = bassTuning(instrument);

  return pattern.notes.filter(note => start + note.start < totalTicks).map(note => {
    const inserted = structuredClone(note);

    inserted.id = uid();
    inserted.start += start;
    inserted.duration = Math.min(inserted.duration, totalTicks - inserted.start);

    // Preserve a string assignment when it remains valid on the destination.
    if (inserted.fingering) {
      const open = instrument.modelStrings ?? (inserted.articulation && inserted.articulation !== 'normal' ? bass : strings);
      const openKey = open[inserted.fingering.string];
      const fret = inserted.key - openKey;

      if (openKey === undefined || fret < 0 || fret > 24)
        delete inserted.fingering;
    }

    return inserted;
  });
}

export function duplicateNotes(
  notes: readonly Note[],
  totalTicks: number,
  clipAtEnd = false
): Note[] {
  if (!notes.length)
    return [];

  const start = Math.min(...notes.map(note => note.start));
  const end = Math.max(...notes.map(note => note.start + note.duration));
  const duration = end - start;

  if (!clipAtEnd && end + duration > totalTicks)
    throw Error('The duplicate would extend beyond the arrangement. Add more bars first.');

  return notes.filter(note => note.start + duration < totalTicks).map(note => {
    const start = note.start + duration;

    return {
      ...structuredClone(note),
      id: uid(),
      start,
      duration: Math.min(note.duration, totalTicks - start)
    };
  });
}

export function toggleNote(selection: readonly string[], id: string): string[] {
  return selection.includes(id)
    ? selection.filter(selectedId => selectedId !== id)
    : [...selection, id];
}

// Half of the standard sixteenth-note snap. Keep intentional editing separate.
export const MIN_COPY_TICKS = PPQ / 8;

// A collision must not leave a newly trimmed, almost unselectable fragment.
export const MIN_TRIMMED_NOTE_TICKS = PPQ / 8;

export interface CopyPlacement {
  notes: Note[];
  inserted: Note[];
  trimmedCopies: number;
  skippedCopies: number;
}

interface Interval {
  start: number;
  end: number;
}

// A string is one playing lane, even when two notes have different pitches.
// Unassigned string notes fall back to their pitch, rather than blocking all
// other unassigned pitches. Other editors use one lane per MIDI key.
function laneResolver(instrument: Patch) {
  const layout = layoutFor(instrument);
  const stringLayout = layout === 'tablature' || layout === 'strings';
  const rows = stringLayout ? rowsFor(instrument, []) : [];

  return (note: Note): string => {
    if (stringLayout) {
      const row = rows[rowForNote(rows, note)];

      if (row?.string !== undefined)
        return `string:${row.string}`;
    }

    return `key:${note.key}`;
  };
}

function occupiedIntervals(
  notes: readonly Note[],
  laneFor: (note: Note) => string
): Map<string, Interval[]> {
  const lanes = new Map<string, Interval[]>();
  const sorted = [...notes].sort((left, right) => left.start - right.start);

  for (const note of sorted) {
    const lane = laneFor(note);
    const intervals = lanes.get(lane) ?? [];
    const end = note.start + note.duration;
    const previous = intervals[intervals.length - 1];

    if (previous && note.start <= previous.end)
      previous.end = Math.max(previous.end, end);
    else
      intervals.push({ start: note.start, end });

    lanes.set(lane, intervals);
  }

  return lanes;
}

// Keep the first contiguous free portion. Never split one played note into
// two attacks. Touching endpoints are legal: [start, end) intervals.
function trimAgainst(note: Note, intervals: readonly Interval[]): Note | null {
  const originalEnd = note.start + note.duration;
  let start = note.start;
  let end = originalEnd;

  // Find the first occupied interval that ends after this note starts.
  let lower = 0;
  let upper = intervals.length;

  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);

    if (intervals[middle].end <= start)
      lower = middle + 1;
    else
      upper = middle;
  }

  let index = lower;
  const first = intervals[index];

  if (first && first.start <= start) {
    start = first.end;
    index++;
  }

  const next = intervals[index];

  if (next)
    end = Math.min(end, next.start);

  if (end <= start)
    return null;

  if (start === note.start && end === originalEnd)
    return note;

  return { ...note, start, duration: end - start };
}

// Existing notes always have priority. Only incoming notes may be shortened
// or skipped; unrelated overlaps in older projects are left untouched.
export function placeCopies(
  existing: readonly Note[],
  copies: readonly Note[],
  instrument: Patch,
  minimumDuration = MIN_COPY_TICKS,
  preserveShortOriginal = false
): CopyPlacement {
  const laneFor = laneResolver(instrument);
  const blocked = occupiedIntervals(existing, laneFor);

  const sorted = [...copies].sort((left, right) => left.start - right.start);
  const laneEnds = new Map<string, number>();
  const inserted: Note[] = [];

  let trimmedCopies = 0;
  let skippedCopies = 0;

  for (const copy of sorted) {
    const lane = laneFor(copy);
    const end = copy.start + copy.duration;
    const start = Math.max(copy.start, laneEnds.get(lane) ?? 0);

    // Earlier accepted copies have priority over later copies.
    const candidate = start < end
      ? trimAgainst({ ...copy, start, duration: end - start }, blocked.get(lane) ?? [])
      : null;

    const unchanged = candidate && candidate.start === copy.start && candidate.duration === copy.duration;

    if (!candidate || (candidate.duration < minimumDuration && !(preserveShortOriginal && unchanged))) {
      skippedCopies++;

      continue;
    }

    if (candidate.start !== copy.start || candidate.duration !== copy.duration)
      trimmedCopies++;

    inserted.push(candidate);
    laneEnds.set(lane, candidate.start + candidate.duration);
  }

  return {
    notes: [...existing, ...inserted],
    inserted,
    trimmedCopies,
    skippedCopies
  };
}

// Both clipboard paste and saved-pattern insertion use the transport marker.
// A paused audio clock can produce fractional ticks, so normalize once here.
export function pasteAtMarker(
  existing: readonly Note[],
  pattern: Pattern,
  positionTick: number,
  totalTicks: number,
  instrument: FingeringPatch
): CopyPlacement {
  const start = Math.round(positionTick);

  if (start >= totalTicks)
    throw Error('Move the playback marker before the end of the arrangement to paste.');

  const copies = insertPattern(pattern, start, totalTicks, instrument, true);

  return placeCopies(existing, copies, instrument);
}

// Treat timing/pitch edits like placement, but leave unrelated and velocity-only
// changes untouched. A fully blocked move restores the previous notes.
export function resolveNoteEdits(
  previous: readonly Note[],
  proposed: readonly Note[],
  instrument: Patch
): Note[] {
  const originals = new Map(previous.map(note => [note.id, note]));
  const moved: Note[] = [];
  const unchanged: Note[] = [];

  for (const note of proposed) {
    const original = originals.get(note.id);
    const changed = !original || geometryChanged(original, note);

    if (changed)
      moved.push(note);
    else
      unchanged.push(note);
  }

  if (!moved.length)
    return [...proposed];

  const placement = placeCopies(unchanged, moved, instrument, 1);
  const insertedIds = new Set(placement.inserted.map(note => note.id));

  // Reject a blocked move as a group rather than silently deleting a user's note.
  const blockedMove = moved.some(note => originals.has(note.id) && !insertedIds.has(note.id));

  if (blockedMove)
    return [...previous];

  return placement.notes;
}

function geometryChanged(original: Note, note: Note): boolean {
  return original.key !== note.key ||
    original.start !== note.start ||
    original.duration !== note.duration ||
    original.fingering?.string !== note.fingering?.string;
}

// Explicit edits to existing selected notes take priority over their neighbours.
// This is separate from paste/creation, where existing notes remain protected.
// Resolve against the original snapshot, both during preview and on commit.
export function resolveSelectedNoteEdits(
  previous: readonly Note[],
  edited: readonly Note[],
  instrument: Patch
): Note[] {
  const originals = new Map(previous.map(note => [note.id, note]));
  const replacements = new Map<string, Note>();
  const changed: Note[] = [];

  for (const note of edited) {
    const original = originals.get(note.id);

    if (!original)
      continue;

    replacements.set(note.id, note);

    if (geometryChanged(original, note))
      changed.push(note);
  }

  if (!changed.length)
    return previous.map(note => replacements.get(note.id) ?? note);

  const laneFor = laneResolver(instrument);
  const occupied = occupiedIntervals(changed, laneFor);
  const result: Note[] = [];

  for (const note of previous) {
    const replacement = replacements.get(note.id);

    if (replacement) {
      result.push(replacement);

      continue;
    }

    const intervals = occupied.get(laneFor(note));
    const remaining = intervals ? trimAgainst(note, intervals) : note;

    // Keep an untouched short note, but discard tiny leftovers from a collision.
    if (remaining && (remaining === note || remaining.duration >= MIN_TRIMMED_NOTE_TICKS))
      result.push(remaining);
  }

  return result;
}

export type NoteResizeEdge = 'start' | 'end';

// Resize all selected notes by the same snapped delta. The opposite edge stays
// anchored. Do not let the group overwrite itself or cross the editor bounds.
export function resizeSelectedNotes(
  notes: readonly Note[],
  edge: NoteResizeEdge,
  delta: number,
  snapTicks: number,
  totalTicks: number,
  instrument: Patch
): Note[] {
  if (!notes.length || !delta)
    return [...notes];

  let minimum = -Infinity;
  let maximum = Infinity;

  for (const note of notes) {
    // Imported notes shorter than the snap must not jump in length on a click.
    const minimumDuration = Math.min(note.duration, snapTicks);
    const shrink = note.duration - minimumDuration;

    if (edge === 'start') {
      minimum = Math.max(minimum, -note.start);
      maximum = Math.min(maximum, shrink);
    } else {
      minimum = Math.max(minimum, -shrink);
      maximum = Math.min(maximum, totalTicks - note.start - note.duration);
    }
  }

  const laneFor = laneResolver(instrument);
  const laneEnds = new Map<string, number>();
  const sorted = [...notes].sort((left, right) => left.start - right.start);

  for (const note of sorted) {
    const lane = laneFor(note);
    const previousEnd = laneEnds.get(lane);

    if (previousEnd !== undefined) {
      // Do not increase a pre-existing overlap, but allow it to be shortened.
      const gap = Math.max(0, note.start - previousEnd);

      if (edge === 'start')
        minimum = Math.max(minimum, -gap);
      else
        maximum = Math.min(maximum, gap);
    }

    laneEnds.set(lane, Math.max(previousEnd ?? 0, note.start + note.duration));
  }

  const offset = clamp(Math.round(delta), minimum, maximum);

  if (!offset)
    return [...notes];

  return notes.map(note => edge === 'start'
    ? { ...note, start: note.start + offset, duration: note.duration - offset }
    : { ...note, duration: note.duration + offset }
  );
}

// Translate the entire selection, preserving time offsets and row intervals.
// A single common bound prevents a chord from collapsing against a grid edge.
export function moveSelectedNotes(
  notes: readonly Note[],
  rows: Row[],
  tickDelta: number,
  rowDelta: number,
  totalTicks: number,
  instrument?: FingeringPatch
): Note[] {
  if (!notes.length)
    return [];

  const earliest = Math.min(...notes.map(note => note.start));
  const latest = Math.max(...notes.map(note => note.start + note.duration));
  const timeOffset = clamp(Math.round(tickDelta), -earliest, Math.max(0, totalTicks - latest));
  const positions = notes.map(note => rowForNote(rows, note));
  const lastPlayable = rows.length - 1 - (rows.at(-1)?.key === -1 ? 1 : 0);
  let rowOffset = 0;

  if (positions.every(index => index >= 0 && index <= lastPlayable)) {
    rowOffset = clamp(Math.round(rowDelta), -Math.min(...positions), lastPlayable - Math.max(...positions));

    // String positions keep their fret/offset. If a target would exceed MIDI
    // range, do not move any of the group vertically.
    const valid = notes.every((note, index) => {
      const originalRow = rows[positions[index]];
      const offset = originalRow.string === undefined ? 0 : note.key - originalRow.key;

      return noteOnRow(rows[positions[index] + rowOffset], offset) !== null;
    });

    if (!valid)
      rowOffset = 0;
  }

  return notes.map((note, index) => {
    if (!rowOffset)
      return timeOffset ? { ...note, start: note.start + timeOffset } : note;

    const originalRow = rows[positions[index]];
    const offset = originalRow.string === undefined ? 0 : note.key - originalRow.key;
    const mapped = noteOnRow(rows[positions[index] + rowOffset], offset);

    if (!mapped)
      return note;
    if (instrument && originalRow.string === undefined)
      mapped.fingering = retainedBassFingering(note, instrument, mapped.key);

    return {
      ...note,
      ...mapped,
      start: note.start + timeOffset,
      notation: mapped.key !== note.key && note.notation
        ? { ...note.notation, spelling: undefined }
        : note.notation
    };
  });
}

export interface GridPoint {
  tick: number;
  row: number;
}

// A note is selected when its time interval and displayed row intersect the
// rectangle. The same row mapping is used to draw the note and test collisions.
export function notesInRectangle(
  notes: readonly Note[],
  instrument: Patch,
  first: GridPoint,
  last: GridPoint
): string[] {
  const left = Math.min(first.tick, last.tick);
  const right = Math.max(first.tick, last.tick);
  const top = Math.floor(Math.min(first.row, last.row));
  const bottom = Math.floor(Math.max(first.row, last.row));

  const rows = rowsFor(instrument, [...notes]);

  return notes.filter(note => {
    const rowIndex = rowForNote(rows, note);
    const inRows = rowIndex >= top && rowIndex <= bottom;
    const inTime = note.start < right && note.start + note.duration > left;

    return inRows && inTime;
  }).map(note => note.id);
}

// A split creates two independently editable notes, without changing the
// original pitch, velocity or total duration. Avoid tiny accidental fragments.
export function canSplitNote(note: Note, tick: number): boolean {
  return Number.isInteger(tick) && tick - note.start >= MIN_COPY_TICKS &&
    note.start + note.duration - tick >= MIN_COPY_TICKS;
}

export function splitSelectedNotes(notes: readonly Note[], selectedIds: ReadonlySet<string>, tick: number): Note[] {
  return notes.flatMap(note => {
    if (!selectedIds.has(note.id) || !canSplitNote(note, tick))
      return [note];

    return [
      { ...note, duration: tick - note.start },
      { ...structuredClone(note), id: uid(), start: tick, duration: note.start + note.duration - tick }
    ];
  });
}

export type NoteAdjustment =
  | { kind: 'set-velocity' | 'adjust-velocity'; value: number }
  | { kind: 'transpose'; semitones: -12 | 12 }
  | { kind: 'close-gaps' }
  | { kind: 'quantize'; step: number }
  | Humanize;

export interface AdjustmentResult {
  notes: Note[];
  changed: number;
  blocked: number;
}

export function canTransposeOctave(notes: readonly Note[], instrument: Patch, semitones: -12 | 12): boolean {
  return notes.length > 0 && !instrument.isDrum && notes.every(note =>
    Number.isInteger(note.key) && note.key + semitones >= 0 && note.key + semitones <= 127
  );
}

function octaveNote(note: Note, instrument: FingeringPatch, semitones: -12 | 12): Note {
  const moved = structuredClone(note);
  moved.key += semitones;

  // An octave retains the written accidental, including enharmonic choices.
  // Discard stale imported spellings rather than carrying a wrong octave.
  const spelling = note.notation?.spelling;

  if (spelling && moved.notation) {
    const written = /^([a-g][#bn]{0,2})\/?(-?\d+)$/i.exec(spelling);

    if (written && pitchFromSpelling(spelling) === note.key)
      moved.notation.spelling = `${written[1]}/${Number(written[2]) + semitones / 12}`;
    else
      delete moved.notation.spelling;
  }

  if (moved.fingering) {
    const open = instrument.modelStrings ?? (moved.articulation && moved.articulation !== 'normal' ? bassTuning(instrument) : tuning(instrument));
    const openKey = open[moved.fingering.string];

    if (openKey === undefined || moved.key < openKey || moved.key - openKey > 24)
      delete moved.fingering;
  }

  return moved;
}

// Transposition is one group edit. A single out-of-range note or collision
// rejects it instead of changing the chord or trimming unrelated material.
function transposeOctave(
  notes: readonly Note[], ids: ReadonlySet<string>, instrument: FingeringPatch, semitones: -12 | 12
): AdjustmentResult {
  const selected = notes.filter(note => ids.has(note.id));

  if (!selected.length)
    return { notes: [...notes], changed: 0, blocked: 0 };

  if (semitones !== -12 && semitones !== 12)
    throw Error('Choose one octave up or down.');

  if (instrument.isDrum)
    throw Error('Octave transposition is unavailable for percussion tracks.');

  if (!canTransposeOctave(selected, instrument, semitones))
    throw Error('The whole selection must stay within MIDI pitches 0–127.');

  const moved = selected.map(note => octaveNote(note, instrument, semitones));
  const laneFor = laneResolver(instrument);
  const occupied = occupiedIntervals(notes.filter(note => !ids.has(note.id)), laneFor);

  for (const note of moved) {
    const available = trimAgainst(note, occupied.get(laneFor(note)) ?? []);

    if (!available || available.start !== note.start || available.duration !== note.duration)
      throw Error('The octave move would overlap another note. Select those notes too, or move this selection first.');
  }

  const replacements = new Map(moved.map(note => [note.id, note]));

  return { notes: notes.map(note => replacements.get(note.id) ?? note), changed: moved.length, blocked: 0 };
}

// A chord is every selected note with exactly the same start tick. Keep
// that shared onset, and use the latest note-off as the chord's end. This is
// deliberately tick-based: no quantization or rhythm rounding takes place.
function onsetGroups(notes: readonly Note[]): { start: number; end: number; notes: Note[] }[] {
  const groups = new Map<number, Note[]>();
  for (const note of notes) {
    const group = groups.get(note.start) ?? [];
    group.push(note);
    groups.set(note.start, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([start, members]) => ({ start, end: Math.max(...members.map(note => note.start + note.duration)), notes: members }));
}

// The first selected chord stays anchored. Later chords may move backwards
// to the preceding selected chord's latest note-off, but never forwards.
export function canCloseNoteGaps(selected: readonly Note[]): boolean {
  const groups = onsetGroups(selected);
  if (groups.length < 2) return false;
  let end = groups[0].end;
  for (const group of groups.slice(1)) {
    if (group.start > end) return true;
    end = Math.max(end, group.end);
  }
  return false;
}

function closeNoteGaps(notes: readonly Note[], ids: ReadonlySet<string>, instrument: Patch): AdjustmentResult {
  const selected = notes.filter(note => ids.has(note.id));
  const groups = onsetGroups(selected);
  if (groups.length < 2)
    return { notes: [...notes], changed: 0, blocked: 0 };

  const replacements = new Map<string, Note>();
  let previousEnd = groups[0].end;
  for (const group of groups.slice(1)) {
    const start = Math.min(group.start, previousEnd);
    if (start < group.start)
      for (const note of group.notes)
        replacements.set(note.id, { ...note, start });
    previousEnd = Math.max(previousEnd, start + group.end - group.start);
  }

  if (!replacements.size)
    return { notes: [...notes], changed: 0, blocked: 0 };

  // Never overwrite or shorten an unselected note. Check every moved note
  // against the unaffected notes on its pitch (or instrument string lane).
  const laneFor = laneResolver(instrument);
  const occupied = occupiedIntervals(notes.filter(note => !ids.has(note.id)), laneFor);
  for (const note of replacements.values()) {
    const available = trimAgainst(note, occupied.get(laneFor(note)) ?? []);
    if (!available || available.start !== note.start || available.duration !== note.duration)
      throw Error('Closing gaps would overlap an unselected note. Include it in the selection or move it first.');
  }

  return { notes: notes.map(note => replacements.get(note.id) ?? note), changed: replacements.size, blocked: 0 };
}

interface NoteClock {
  secondsAt(tick: number): number;
  tickAt(seconds: number): number;
}

function firstNoteAt(notes: readonly Note[], tick: number): number {
  let low = 0;
  let high = notes.length;

  while (low < high) {
    const middle = Math.floor((low + high) / 2);

    if (notes[middle].start < tick)
      low = middle + 1;
    else
      high = middle;
  }

  return low;
}

// Unlike explicit drag edits, these batch tools never shorten or erase another
// note. Move a whole simultaneous group only when its new position is free.
export function adjustNotes(
  notes: readonly Note[], ids: ReadonlySet<string>, instrument: FingeringPatch,
  adjustment: NoteAdjustment, clock: NoteClock, totalTicks: number,
  random: () => number = Math.random
): AdjustmentResult {
  const selected = notes.filter(note => ids.has(note.id));
  const replacements = new Map<string, Note>();
  let blocked = 0;

  if (!Number.isSafeInteger(totalTicks) || totalTicks < 1)
    throw Error('Invalid editor length.');

  if (adjustment.kind === 'transpose')
    return transposeOctave(notes, ids, instrument, adjustment.semitones);

  if (adjustment.kind === 'close-gaps')
    return closeNoteGaps(notes, ids, instrument);

  function setVelocity(note: Note, value: number) {
    const velocity = clamp(Math.round(value), 0, 127);

    if (velocity !== note.velocity)
      replacements.set(note.id, { ...note, velocity });
  }

  if (adjustment.kind === 'set-velocity' || adjustment.kind === 'adjust-velocity') {
    if (!Number.isFinite(adjustment.value))
      throw Error('Choose a valid velocity.');

    for (const note of selected)
      setVelocity(note, adjustment.kind === 'set-velocity' ? adjustment.value : note.velocity + adjustment.value);
  } else {
    const human = adjustment.kind === 'humanize' ? adjustment : null;

    if (adjustment.kind === 'quantize' && (!Number.isSafeInteger(adjustment.step) || adjustment.step < 1))
      throw Error('Choose a valid quantization grid.');

    if (human && (!Number.isFinite(human.timingMs) || human.timingMs < 0 || human.timingMs > 50 ||
      !Number.isFinite(human.velocity) || human.velocity < 0 || human.velocity > 30))
      throw Error('Choose timing from 0–50 ms and velocity variation from 0–30.');

    const laneFor = laneResolver(instrument);
    if (human?.style && human.style !== 'random') {
      if (instrument.isDrum || (human.style !== 'phrase' && human.style !== 'arpeggio'))
        throw Error('Choose Random for percussion or a supported melodic style.');
      return shapePhrase(notes, ids, human, clock, totalTicks, laneFor);
    }
    const lanes = new Map<string, Note[]>();
    const longest = new Map<string, number>();

    for (const note of [...notes].sort((a, b) => a.start - b.start)) {
      const lane = laneFor(note);
      const entries = lanes.get(lane) ?? [];

      entries.push(note);
      lanes.set(lane, entries);
      longest.set(lane, Math.max(longest.get(lane) ?? 0, note.duration));
    }

    const groups = new Map<number | string, Note[]>();

    for (const note of selected) {
      const key = !human || human.keepChords ? note.start : note.id;
      const group = groups.get(key) ?? [];
      group.push(note);
      groups.set(key, group);

      if (human?.velocity)
        setVelocity(note, note.velocity + (random() * 2 - 1) * human.velocity);
    }

    const moves = [...groups.values()].map(group => {
      const start = group[0].start;
      const end = Math.max(...group.map(note => note.start + note.duration));
      const destination = adjustment.kind === 'quantize'
        ? Math.round(start / adjustment.step) * adjustment.step
        : human?.timingMs
          ? Math.round(clock.tickAt(clock.secondsAt(start) + (random() * 2 - 1) * human.timingMs / 1000))
          : start;
      const requested = destination - start;
      const delta = clamp(requested, -start, Math.max(0, totalTicks - end));

      // Quantization must not move to a non-grid position at the last bar.
      if (adjustment.kind === 'quantize' && delta !== requested) {
        blocked += group.length;
        return { group, delta: 0 };
      }

      return { group, delta };
    });

    // Negative moves go left-to-right, positive moves right-to-left. This
    // frees adjacent slots before moving into them when several notes align.
    moves.sort((a, b) => {
      const direction = Number(a.delta >= 0) - Number(b.delta >= 0);
      return direction || (a.delta < 0 ? a.group[0].start - b.group[0].start : b.group[0].start - a.group[0].start);
    });

    for (const { group, delta } of moves) {
      if (!delta)
        continue;

      const members = new Set(group.map(note => note.id));
      const collision = group.some(note => {
        const lane = laneFor(note);
        const entries = lanes.get(lane)!;
        const start = note.start + delta;
        const end = start + note.duration;
        const first = firstNoteAt(entries, start - (longest.get(lane) ?? 0));

        for (let index = first; index < entries.length && entries[index].start < end; index++) {
          const other = entries[index];

          if (!members.has(other.id) && other.start + other.duration > start)
            return true;
        }

        return false;
      });

      if (collision) {
        blocked += group.length;
        continue;
      }

      for (const note of group) {
        const entries = lanes.get(laneFor(note))!;
        const original = firstNoteAt(entries, note.start);
        let index = original;

        while (index < entries.length && entries[index].id !== note.id)
          index++;

        entries.splice(index, 1);
        const moved = { ...(replacements.get(note.id) ?? note), start: note.start + delta };
        entries.splice(firstNoteAt(entries, moved.start), 0, moved);
        replacements.set(note.id, moved);
      }
    }
  }

  return { notes: notes.map(note => replacements.get(note.id) ?? note), changed: replacements.size, blocked };
}
