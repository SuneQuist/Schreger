import { clamp, PPQ, uid, measureRange, type ArrangementSection, type Note, type Track } from './project';
import { MIN_COPY_TICKS } from './composition';

export const SECTION_SNAP = PPQ / 4;
export const MIN_SECTION_TICKS = PPQ / 8;

export type SectionEdit = 'move' | 'start' | 'end';

export function sectionEnd(section: ArrangementSection): number {
  return section.start + section.duration;
}

export function notesInSection(notes: readonly Note[], section: ArrangementSection): Note[] {
  return notes.filter(note => note.start >= section.start && note.start < sectionEnd(section));
}

// Old projects need no migration. Display runs of occupied bars as sections
// until the user performs an arrangement edit and saves their boundaries.
export function sectionsForTrack(track: Track, measureTicks: number, totalTicks: number, boundaries?: readonly number[]): ArrangementSection[] {
  if (track.sections !== undefined)
    return track.sections;

  const ranges = track.notes.map(note => measureRange(note.start, note.start + note.duration, measureTicks, totalTicks, boundaries)).sort((left, right) => left.start - right.start);

  const sections: ArrangementSection[] = [];

  for (const range of ranges) {
    const previous = sections.at(-1);

    if (previous && range.start <= sectionEnd(previous)) {
      previous.duration = Math.max(sectionEnd(previous), range.end) - previous.start;
    } else {
      sections.push({
        id: `${track.id.slice(0, 150)}:auto:${range.start}`,
        name: track.name,
        start: range.start,
        duration: range.end - range.start
      });
    }
  }

  return sections;
}

// Build previews in a single pass rather than scanning every note for every
// section. A long imported score can contain thousands of notes.
export function sectionEntries(track: Track, sections: readonly ArrangementSection[]) {
  const orderedNotes = [...track.notes].sort((left, right) => left.start - right.start);
  let noteIndex = 0;

  return sections.map(section => {
    const members: Note[] = [];

    while (noteIndex < orderedNotes.length && orderedNotes[noteIndex].start < section.start)
      noteIndex++;

    while (noteIndex < orderedNotes.length && orderedNotes[noteIndex].start < sectionEnd(section)) {
      members.push(orderedNotes[noteIndex]);
      noteIndex++;
    }

    return { section, members };
  });
}

// Notes remain authoritative. If the note editor adds notes outside explicit
// sections, create a new range or extend/merge intersecting ranges. Never cut
// a note just because it crosses a section boundary in a note editor.
export function reconcileSections(track: Track): Track {
  if (track.sections === undefined)
    return track;

  interface Range {
    start: number;
    end: number;
    section?: ArrangementSection;
  }

  const ranges: Range[] = [
    ...track.sections.map(section => ({ start: section.start, end: sectionEnd(section), section })),
    ...track.notes.map(note => ({ start: note.start, end: note.start + note.duration }))
  ];

  ranges.sort((left, right) => left.start - right.start || Number(Boolean(right.section)) - Number(Boolean(left.section)));

  const merged: Range[] = [];

  for (const range of ranges) {
    const previous = merged.at(-1);
    const overlaps = previous && range.start < previous.end;
    const touchesNewRange = previous && range.start === previous.end && (!previous.section || !range.section);

    if (previous && (overlaps || touchesNewRange)) {
      previous.end = Math.max(previous.end, range.end);
      previous.section ??= range.section;
    } else {
      merged.push({ ...range });
    }
  }

  const sections = merged.map(range => ({
    id: range.section?.id ?? uid(),
    name: range.section?.name ?? track.name,
    start: range.start,
    duration: range.end - range.start
  }));

  return { ...track, sections };
}

function findSection(sections: readonly ArrangementSection[], id: string): number {
  const index = sections.findIndex(section => section.id === id);

  if (index < 0)
    throw Error('This arrangement section no longer exists.');

  return index;
}

// Resize against neighbours; moving searches for the nearest empty gap.
export function sectionBounds(
  sections: readonly ArrangementSection[], id: string, edit: SectionEdit,
  delta: number, totalTicks: number
): ArrangementSection {
  const index = findSection(sections, id);
  const section = sections[index];
  const previous = sections[index - 1];
  const next = sections[index + 1];
  const minimum = previous ? sectionEnd(previous) : 0;
  const maximum = next?.start ?? totalTicks;
  const end = sectionEnd(section);
  const minDuration = Math.min(MIN_SECTION_TICKS, section.duration);
  const offset = Math.round(delta);

  if (edit === 'move') {
    const target = section.start + offset;
    const others = sections.filter(candidate => candidate.id !== id);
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

    return { ...section, start: bestStart };
  }

  if (edit === 'start') {
    const start = clamp(section.start + offset, minimum, end - minDuration);

    return { ...section, start, duration: end - start };
  }

  const finish = clamp(end + offset, section.start + minDuration, maximum);

  return { ...section, duration: finish - section.start };
}

export function editSection(
  track: Track, sections: readonly ArrangementSection[], id: string,
  edit: SectionEdit, delta: number, totalTicks: number
): Track {
  const original = sections[findSection(sections, id)];
  const changed = sectionBounds(sections, id, edit, delta, totalTicks);

  if (original.start === changed.start && original.duration === changed.duration)
    return track;

  const affected = new Set(notesInSection(track.notes, original).map(note => note.id));
  const notes: Note[] = [];

  for (const note of track.notes) {
    if (!affected.has(note.id)) {
      notes.push(note);

      continue;
    }

    if (edit === 'move') {
      notes.push({ ...note, start: note.start + changed.start - original.start });

      continue;
    }

    // A resize is a crop, not time stretching. Keep the audible intersection.
    const start = Math.max(note.start, changed.start);
    const end = Math.min(note.start + note.duration, sectionEnd(changed));

    if (end > start)
      notes.push(start === note.start && end - start === note.duration ? note : { ...note, start, duration: end - start });
  }

  return {
    ...track,
    notes,
    sections: sections.map(section => section.id === id ? changed : section).sort((left, right) => left.start - right.start)
  };
}

export function addSection(track: Track, sections: readonly ArrangementSection[], tick: number, length: number, totalTicks: number): Track {
  const start = clamp(Math.round(tick), 0, totalTicks);

  if (sections.some(section => start >= section.start && start < sectionEnd(section)))
    throw Error('Select an empty area of this track first.');

  const next = sections.find(section => section.start > start);
  const duration = Math.min(length, (next?.start ?? totalTicks) - start);

  if (duration < MIN_SECTION_TICKS)
    throw Error('Not enough space to add a section.');

  const section = { id: uid(), name: track.name, start, duration };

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

  if (notesInSection(track.notes, section).some(note => note.start < split && note.start + note.duration > split))
    throw Error('A sustained note crosses this marker. Split at a note boundary to preserve its sound.');

  const first = { ...section, duration: split - section.start };
  const second = { id: uid(), name: section.name, start: split, duration: sectionEnd(section) - split };

  return { ...track, sections: [...sections.slice(0, index), first, second, ...sections.slice(index + 1)] };
}

export function removeSection(track: Track, sections: readonly ArrangementSection[], id: string): Track {
  const section = sections[findSection(sections, id)];
  const affected = new Set(notesInSection(track.notes, section).map(note => note.id));

  return {
    ...track,
    notes: track.notes.filter(note => !affected.has(note.id)),
    sections: sections.filter(section => section.id !== id)
  };
}

// Clipboard entries are independent of later edits to their source notes.
// Section copying follows the existing same-instrument placement rules.
export interface SectionCopy {
  trackId: string;
  name: string;
  duration: number;
  notes: Note[];
}

export function captureSection(track: Track, section: ArrangementSection): SectionCopy {
  return {
    trackId: track.id,
    name: section.name,
    duration: section.duration,
    notes: notesInSection(track.notes, section).map(note => ({
      ...structuredClone(note), start: note.start - section.start
    }))
  };
}

export function pasteSection(track: Track, sections: readonly ArrangementSection[], copy: SectionCopy, tick: number, totalTicks: number): Track {
  if (track.id !== copy.trackId)
    throw Error('Paste a section into its original instrument. Use the note clipboard to copy between instruments.');

  const placed = addSection(track, sections, tick, copy.duration, totalTicks);
  const previousIds = new Set(sections.map(section => section.id));
  const added = placed.sections!.find(section => !previousIds.has(section.id))!;
  const copies: Note[] = [];

  for (const note of copy.notes) {
    const duration = Math.min(note.duration, added.duration - note.start);
    if (duration < MIN_COPY_TICKS)
      continue;

    copies.push({ ...structuredClone(note), id: uid(), start: added.start + note.start, duration });
  }

  if (copy.notes.length && !copies.length)
    throw Error('Not enough room to copy the section’s notes.');

  return {
    ...placed,
    notes: [...track.notes, ...copies],
    sections: placed.sections!.map(section => section.id === added.id ? { ...section, name: copy.name } : section)
  };
}

// Dragging a sidebar instrument places its selected section (or its earliest
// populated section). The copy is independent and never overwrites a range.
export const TRACK_DRAG_TYPE = 'application/x-music-studio-track';

export function placeInstrumentSection(
  track: Track, sections: readonly ArrangementSection[], sourceId: string | undefined,
  tick: number, measureTicks: number, totalTicks: number
): Track {
  const source = sections.find(section => section.id === sourceId) ??
    sectionEntries(track, sections).find(entry => entry.members.length)?.section ?? sections[0];

  return source
    ? pasteSection(track, sections, captureSection(track, source), tick, totalTicks)
    : addSection(track, sections, tick, (track.editorBars ?? 1) * measureTicks, totalTicks);
}

export function removeSections(
  track: Track, sections: readonly ArrangementSection[], ids: ReadonlySet<string>
): Track {
  const removed = new Set<string>();

  for (const entry of sectionEntries(track, sections)) {
    if (!ids.has(entry.section.id))
      continue;

    for (const note of entry.members)
      removed.add(note.id);
  }

  return {
    ...track,
    notes: track.notes.filter(note => !removed.has(note.id)),
    sections: sections.filter(section => !ids.has(section.id))
  };
}
