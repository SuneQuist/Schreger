import {
  barTicks, copyPatch, makeTrack, MAX_PROJECT_BARS,
  parseProject, uid, type Patch, type Project
} from '../project';
import { reconcileSections } from '../arrangement';
import { placeCopies, type CopyPlacement } from '../composition';
import { MAX_IMPORT_NOTES, type ImportedPart, type ImportedScore } from './types';

export interface ImportAssignment {
  part: ImportedPart;
  instrument: Patch;
  trackId?: string;
  reinterpretKeys?: boolean;
}

export interface ScorePlacement {
  project: Project;
  trackIds: string[];
  insertedIds: string[];
  trimmed: number;
  skipped: number;
}

// Share the exact arrangement-length calculation with the import preview.
// Parts can include leading or trailing rests; never sum parallel parts.
export function requiredImportBars(
  project: Project,
  parts: readonly ImportedPart[],
  marker: number
): number {
  let requiredEnd = marker;

  for (const part of parts) {
    requiredEnd = Math.max(requiredEnd, marker + part.duration);

    for (const note of part.notes)
      requiredEnd = Math.max(requiredEnd, marker + note.start + note.duration);
  }

  return Math.max(project.bars, Math.ceil(requiredEnd / barTicks(project)));
}

// A score import is an atomic project edit. Leading rests are preserved,
// and enough bars are added to hold the selected parts (up to project limits).
export function importParts(
  project: Project,
  assignments: readonly ImportAssignment[],
  marker: number
): ScorePlacement {
  if (!assignments.length || !Number.isInteger(marker) || marker < 0 || marker >= MAX_PROJECT_BARS * barTicks(project))
    throw Error('Choose a part and a valid playback marker.');

  const next = structuredClone(project);
  const trackIds: string[] = [];
  const insertedIds: string[] = [];
  let trimmed = 0;
  let skipped = 0;

  const parts = assignments.map(assignment => assignment.part);

  next.bars = requiredImportBars(project, parts, marker);

  if (next.bars > MAX_PROJECT_BARS)
    throw Error(`The imported score requires ${next.bars} bars, exceeding the ${MAX_PROJECT_BARS}-bar project limit.`);

  for (const assignment of assignments) {
    const { part, instrument, trackId } = assignment;

    const existing = trackId ? next.tracks.find(track => track.id === trackId) : undefined;

    if (trackId && !existing)
      throw Error('The destination track no longer exists.');

    const targetInstrument = existing?.instrument ?? instrument;
    const differentType = part.percussion !== targetInstrument.isDrum;

    if (differentType && !assignment.reinterpretKeys)
      throw Error(`Choose a matching melodic or percussion instrument for ${part.name}.`);

    const track = existing ?? makeTrack(instrument);

    if (!existing) {
      track.name = part.name.slice(0, 200) || instrument.name;
      track.instrument = copyPatch(instrument);
      next.tracks.push(track);
    }

    const copies = part.notes.map(note => ({
      ...structuredClone(note),
      id: uid(),
      start: marker + note.start,
      fingering: undefined,
      ...(differentType ? { notation: undefined } : {})
    }));

    // A new track keeps the source rhythms. Imports into an existing track
    // use the ordinary paste policy, including its minimum copy duration.
    let placement: CopyPlacement;

    if (existing) {
      placement = placeCopies(track.notes, copies, track.instrument);
    } else {
      placement = { notes: copies, inserted: copies, trimmedCopies: 0, skippedCopies: 0 };
    }

    track.notes = placement.notes;

    if (track.sections !== undefined)
      track.sections = reconcileSections(track).sections;
    trackIds.push(track.id);
    insertedIds.push(...placement.inserted.map(note => note.id));
    trimmed += placement.trimmedCopies;
    skipped += placement.skippedCopies;
  }

  if (next.tracks.length > 64 || next.tracks.reduce((count, track) => count + track.notes.length, 0) > MAX_IMPORT_NOTES)
    throw Error('Import exceeds the project track or note limit.');

  if (!insertedIds.length)
    throw Error('No notes could be inserted at the playback marker.');

  // Use the ordinary save/load validator so an import cannot make a project
  // which the studio is unable to reopen.
  return { project: parseProject(JSON.stringify(next)), trackIds, insertedIds, trimmed, skipped };
}

export function combinePages(pages: readonly ImportedScore[]): ImportedScore {
  if (!pages.length)
    throw Error('No recognized score pages.');

  const first = pages[0];
  const parts = first.parts.map(part => ({ ...part, notes: [] as ImportedPart['notes'], duration: 0 }));
  const warnings = new Set<string>();
  let offset = 0;

  for (const page of pages) {
    // Don't silently attach a staff to the wrong instrument when recognition
    // changes the number or identity of parts between pages.
    if (page.parts.length !== parts.length || page.parts.some((part, index) =>
      part.percussion !== parts[index].percussion || part.name !== parts[index].name))
      throw Error('Recognized part layout changed between pages. Import pages separately.');

    for (const [index, part] of page.parts.entries()) {
      parts[index].notes.push(...part.notes.map(note => ({ ...note, start: note.start + offset })));
      // Single images retain individual part lengths. Multi-page imports use
      // a common page boundary so shorter staves do not drift between pages.
      parts[index].duration = offset + (pages.length === 1 ? part.duration : page.duration);
    }

    for (const warning of page.warnings)
      warnings.add(warning);

    if (page.parts.some(part => part.duration !== page.duration))
      warnings.add('Recognized parts have different page lengths; verify their alignment.');

    offset += page.duration;
  }

  if (parts.reduce((count, part) => count + part.notes.length, 0) > MAX_IMPORT_NOTES)
    throw Error('Recognized pages exceed 20,000 notes.');

  warnings.add('Recognition is approximate. Compare the imported notes with your original score.');

  return { ...first, parts, warnings: [...warnings], tempos: [], duration: offset };
}
