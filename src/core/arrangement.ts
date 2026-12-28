import { clamp, MAX_PROJECT_TICKS, PPQ, uid, measureRange, type ArrangementSection, type Note, type Track } from './project';
import { notesForWindow, sectionSourceStart } from './arrangement-render';

export const SECTION_SNAP = PPQ / 4;
export const MIN_SECTION_TICKS = PPQ / 8;
export const TRACK_DRAG_TYPE = 'application/x-music-studio-track';
export const MAX_SECTION_PREVIEW_NOTES = 64;
export const MAX_ARRANGEMENT_PREVIEW_NOTES = 20000;

export type SectionEdit = 'move' | 'start' | 'end';
export type SectionPlacement = 'restart' | 'continue';

export function sectionEnd(section: ArrangementSection): number {
  return section.start + section.duration;
}

export function sourceNoteEnd(track: Track): number {
  return track.notes.reduce((end, note) => Math.max(end, note.start + note.duration), 0);
}

// These are arranged preview notes. The originals remain in Track.notes.
export function notesInSection(notes: readonly Note[], section: ArrangementSection): Note[] {
  return notesForWindow(notes, sectionSourceStart(section), section.duration, section.start);
}

// Until the first arrangement edit, occupied measures produce implicit source
// windows. Keep leading rests, but finish each window at its actual last note.
export function sectionsForTrack(track: Track, measureTicks: number, totalTicks: number, boundaries?: readonly number[]): ArrangementSection[] {
  if (track.sections !== undefined)
    return track.sections;

  const ranges = track.notes.map(note => ({
    ...measureRange(note.start, note.start + note.duration, measureTicks, totalTicks, boundaries),
    noteEnd: note.start + note.duration
  })).sort((left, right) => left.start - right.start);

  const sections: ArrangementSection[] = [];
  let occupiedEnd = 0;

  for (const range of ranges) {
    const previous = sections.at(-1);

    if (previous && range.start <= occupiedEnd) {
      previous.duration = Math.max(sectionEnd(previous), range.noteEnd) - previous.start;
      occupiedEnd = Math.max(occupiedEnd, range.end);
    } else {
      sections.push({
        id: `${track.id.slice(0, 150)}:auto:${range.start}`,
        name: track.name,
        start: range.start,
        sourceStart: range.start,
        duration: range.noteEnd - range.start
      });
      occupiedEnd = range.end;
    }
  }

  return sections;
}

function boundary(values: readonly number[], tick: number, inclusive = false): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (values[middle] < tick || inclusive && values[middle] === tick)
      low = middle + 1;
    else
      high = middle;
  }
  return low;
}

// Count intersecting notes from sorted endpoints. An interval index selects a
// bounded thumbnail without first expanding all repeated source notes.
function previewReader(notes: readonly Note[]) {
  const ordered = [...notes].sort((left, right) => left.start - right.start);
  const starts = ordered.map(note => note.start);
  const ends = ordered.map(note => note.start + note.duration).sort((left, right) => left - right);
  let size = 1;
  while (size < ordered.length)
    size *= 2;
  const maximumEnd = new Float64Array(size * 2);
  ordered.forEach((note, index) => maximumEnd[size + index] = note.start + note.duration);
  for (let index = size - 1; index > 0; index--)
    maximumEnd[index] = Math.max(maximumEnd[index * 2], maximumEnd[index * 2 + 1]);

  return (section: ArrangementSection, limit: number) => {
    const sourceStart = sectionSourceStart(section);
    const end = sourceStart + section.duration;
    const last = boundary(starts, end);
    const noteCount = last - boundary(ends, sourceStart, true);
    const count = Math.min(noteCount, limit);
    if (count <= 0)
      return { noteCount, members: [] as Note[] };

    function seek(from: number, to: number, reverse = false, node = 1, left = 0, right = size): number {
      if (right <= from || left >= to || maximumEnd[node] <= sourceStart)
        return -1;
      if (right - left === 1)
        return left;
      const middle = (left + right) / 2;
      const first = reverse
        ? seek(from, to, reverse, node * 2 + 1, middle, right)
        : seek(from, to, reverse, node * 2, left, middle);
      if (first >= 0)
        return first;
      return reverse
        ? seek(from, to, reverse, node * 2, left, middle)
        : seek(from, to, reverse, node * 2 + 1, middle, right);
    }

    const first = seek(0, last);
    const final = seek(0, last, true);
    const selected = new Set([first]);
    if (count > 1)
      selected.add(final);
    // Sample across the source, keeping both ends of a phrase visible.
    for (let index = 1; index < count - 1; index++) {
      const target = first + Math.floor((final - first) * index / (count - 1));
      const found = seek(target, final + 1);
      if (found >= 0)
        selected.add(found);
    }
    let cursor = first;
    while (selected.size < count) {
      const found = seek(cursor, last);
      if (found < 0)
        break;
      selected.add(found);
      cursor = found + 1;
    }

    const members = [...selected].sort((left, right) => left - right).map(index => {
      const note = ordered[index];
      const firstTick = Math.max(sourceStart, note.start);
      const lastTick = Math.min(end, note.start + note.duration);
      return { ...note, start: section.start + firstTick - sourceStart, duration: lastTick - firstTick };
    });
    return { noteCount, members };
  };
}

export function sectionEntries(
  track: Track, sections: readonly ArrangementSection[],
  previewLimit = Math.floor(MAX_ARRANGEMENT_PREVIEW_NOTES / Math.max(1, sections.length))
) {
  const readPreview = previewReader(track.notes);
  const limit = Math.max(0, Math.min(MAX_SECTION_PREVIEW_NOTES, Math.floor(previewLimit)));
  return sections.map(section => ({ section, ...readPreview(section, limit) }));
}

// An explicit arrangement is a set of source windows. Source edits must not
// silently expand a trimmed window, merge a split or restore a deleted section.
export function reconcileSections(track: Track): Track {
  return track;
}

function findSection(sections: readonly ArrangementSection[], id: string): number {
  const index = sections.findIndex(section => section.id === id);
  if (index < 0)
    throw Error('This arrangement section no longer exists.');

  return index;
}

// Resize against neighbours; moving searches for the nearest empty gap.
// Left trims advance the source offset, so extending left reveals source again.
export function sectionBounds(
  sections: readonly ArrangementSection[], id: string, edit: SectionEdit,
  delta: number, totalTicks: number
): ArrangementSection {
  const ordered = [...sections].sort((left, right) => left.start - right.start);
  const index = findSection(ordered, id);
  const section = ordered[index];
  const previous = ordered[index - 1];
  const next = ordered[index + 1];
  const sourceStart = sectionSourceStart(section);
  const minimum = Math.max(previous ? sectionEnd(previous) : 0, section.start - sourceStart);
  const maximum = Math.min(next?.start ?? totalTicks, section.start + MAX_PROJECT_TICKS - sourceStart);
  const end = sectionEnd(section);
  const minDuration = Math.min(MIN_SECTION_TICKS, section.duration);
  const offset = Math.round(delta);

  if (edit === 'move') {
    const target = section.start + offset;
    const others = ordered.filter(candidate => candidate.id !== id);
    let gapStart = 0;
    let bestStart = section.start;
    let bestDistance = Math.abs(bestStart - target);

    for (let gapIndex = 0; gapIndex <= others.length; gapIndex++) {
      const nextSection = others[gapIndex];
      const gapEnd = nextSection?.start ?? totalTicks;

      if (gapEnd - gapStart >= section.duration) {
        const candidate = clamp(target, gapStart, gapEnd - section.duration);
        const distance = Math.abs(candidate - target);
        if (distance < bestDistance) {
          bestStart = candidate;
          bestDistance = distance;
        }
      }

      gapStart = nextSection ? sectionEnd(nextSection) : totalTicks;
    }

    return { ...section, sourceStart, start: bestStart };
  }

  if (edit === 'start') {
    const start = clamp(section.start + offset, minimum, end - minDuration);
    return { ...section, sourceStart: sourceStart + start - section.start, start, duration: end - start };
  }

  const finish = clamp(end + offset, section.start + minDuration, maximum);
  return { ...section, sourceStart, duration: finish - section.start };
}

export function editSection(
  track: Track, sections: readonly ArrangementSection[], id: string,
  edit: SectionEdit, delta: number, totalTicks: number
): Track {
  const original = sections[findSection(sections, id)];
  const changed = sectionBounds(sections, id, edit, delta, totalTicks);

  if (original.start === changed.start && original.duration === changed.duration)
    return track;

  return {
    ...track,
    sections: sections.map(section => section.id === id ? changed : section).sort((left, right) => left.start - right.start)
  };
}

export function addSection(
  track: Track, sections: readonly ArrangementSection[], tick: number, length: number,
  totalTicks: number, sourceStart = Math.max(0, Math.round(tick))
): Track {
  const start = clamp(Math.round(tick), 0, totalTicks);
  if (sections.some(section => start >= section.start && start < sectionEnd(section)))
    throw Error('Select an empty area of this track first.');

  const next = [...sections].sort((left, right) => left.start - right.start).find(section => section.start > start);
  const duration = Math.min(Math.round(length), (next?.start ?? totalTicks) - start, MAX_PROJECT_TICKS - sourceStart);
  if (duration < Math.min(MIN_SECTION_TICKS, length) || duration <= 0)
    throw Error('Not enough space to add a section.');

  const section: ArrangementSection = { id: uid(), name: track.name, start, duration, sourceStart };
  return { ...track, sections: [...sections, section].sort((left, right) => left.start - right.start) };
}

export function renameSection(track: Track, sections: readonly ArrangementSection[], id: string, name: string): Track {
  findSection(sections, id);
  return {
    ...track,
    sections: sections.map(section => section.id === id ? { ...section, name: name.trim().slice(0, 200) || track.name } : section)
  };
}

export function splitSection(track: Track, sections: readonly ArrangementSection[], id: string, tick: number): Track {
  const index = findSection(sections, id);
  const section = sections[index];
  const split = Math.round(tick);
  if (split - section.start < MIN_SECTION_TICKS || sectionEnd(section) - split < MIN_SECTION_TICKS)
    throw Error('Place the marker inside the selected section.');

  const sourceStart = sectionSourceStart(section);
  const first = { ...section, sourceStart, duration: split - section.start };
  const second = {
    ...structuredClone(section), id: uid(), start: split,
    sourceStart: sourceStart + split - section.start, duration: sectionEnd(section) - split
  };

  return { ...track, sections: [...sections.slice(0, index), first, second, ...sections.slice(index + 1)] };
}

export function removeSection(track: Track, sections: readonly ArrangementSection[], id: string): Track {
  findSection(sections, id);
  return { ...track, sections: sections.filter(section => section.id !== id) };
}

// Section copies reuse the instrument's source. Notes can be edited once and
// reused by many placements; the copied section's own settings stay independent.
export interface SectionCopy {
  trackId: string;
  name: string;
  duration: number;
  sourceStart: number;
  musician?: ArrangementSection['musician'];
  sound?: ArrangementSection['sound'];
  automation?: ArrangementSection['automation'];
}

export function captureSection(track: Track, section: ArrangementSection): SectionCopy {
  return {
    trackId: track.id,
    name: section.name,
    duration: section.duration,
    sourceStart: sectionSourceStart(section),
    ...(section.musician ? { musician: structuredClone(section.musician) } : {}),
    ...(section.sound ? { sound: structuredClone(section.sound) } : {}),
    ...(section.automation !== undefined ? { automation: structuredClone(section.automation) } : {})
  };
}

export function pasteSection(track: Track, sections: readonly ArrangementSection[], copy: SectionCopy, tick: number, totalTicks: number): Track {
  if (track.id !== copy.trackId)
    throw Error('Paste a section into its original instrument. Use the note clipboard to copy between instruments.');

  const placed = addSection(track, sections, tick, copy.duration, totalTicks, copy.sourceStart);
  const previousIds = new Set(sections.map(section => section.id));
  return {
    ...placed,
    sections: placed.sections!.map(section => previousIds.has(section.id) ? section : {
      ...section,
      name: copy.name,
      ...(copy.musician ? { musician: structuredClone(copy.musician) } : {}),
      ...(copy.sound ? { sound: structuredClone(copy.sound) } : {}),
      ...(copy.automation !== undefined ? { automation: structuredClone(copy.automation) } : {})
    })
  };
}

export function continuationSourceStart(sections: readonly ArrangementSection[], tick: number): number | undefined {
  const previous = [...sections].filter(section => sectionEnd(section) <= tick)
    .sort((left, right) => sectionEnd(right) - sectionEnd(left))[0];
  return previous ? sectionSourceStart(previous) + previous.duration : undefined;
}

export function canContinueInstrument(track: Track, sections: readonly ArrangementSection[], tick: number): boolean {
  const sourceStart = continuationSourceStart(sections, tick);
  return sourceStart !== undefined && sourceStart < sourceNoteEnd(track);
}

export function placeInstrumentSection(
  track: Track, sections: readonly ArrangementSection[], sourceId: string | undefined,
  tick: number, measureTicks: number, totalTicks: number, mode: SectionPlacement = 'restart'
): Track {
  const sourceStart = mode === 'continue' ? continuationSourceStart(sections, tick) : 0;
  if (sourceStart === undefined)
    throw Error('There is no earlier section to continue.');

  const length = track.notes.length ? sourceNoteEnd(track) - sourceStart : (track.editorBars ?? 1) * measureTicks;
  if (length <= 0)
    throw Error('This instrument has no remaining source notes. Choose Start from beginning.');

  const placed = addSection(track, sections, tick, length, totalTicks, sourceStart);
  // When continuing, inherit the preceding section's settings. Restarting
  // inherits the currently selected section when there is one, otherwise track.
  const source = mode === 'continue'
    ? [...sections].filter(section => sectionEnd(section) <= tick).sort((left, right) => sectionEnd(right) - sectionEnd(left))[0]
    : sections.find(section => section.id === sourceId);
  if (!source)
    return placed;

  const ids = new Set(sections.map(section => section.id));
  return {
    ...placed,
    sections: placed.sections!.map(section => ids.has(section.id) ? section : {
      ...section,
      ...(source.musician ? { musician: structuredClone(source.musician) } : {}),
      ...(source.sound ? { sound: structuredClone(source.sound) } : {}),
      ...(source.automation !== undefined ? { automation: structuredClone(source.automation) } : {})
    })
  };
}

export function removeSections(track: Track, sections: readonly ArrangementSection[], ids: ReadonlySet<string>): Track {
  return { ...track, sections: sections.filter(section => !ids.has(section.id)) };
}
