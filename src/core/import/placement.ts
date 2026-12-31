import {
  barsForTicks, ticksForBars, copyPatch, createProject, makeTrack, MAX_PROJECT_BARS, MAX_TEMPO_CHANGES, MIN_BPM, MAX_BPM, songTicks,
  parseProject, uid, type Patch, type Project
} from '../project';
import { reconcileSections } from '../arrangement';
import { placeCopies, MIN_COPY_TICKS, type CopyPlacement } from '../composition';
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

function requiredEnd(parts: readonly ImportedPart[], marker: number): number {
  let end = marker;

  for (const part of parts) {
    end = Math.max(end, marker + part.duration);

    for (const note of part.notes)
      end = Math.max(end, marker + note.start + note.duration);
    for (const point of part.automation ?? [])
      end = Math.max(end, marker + point.tick + 1);
  }

  return end;
}

// Share the exact arrangement-length calculation with the import preview.
// Parts can include leading or trailing rests; never sum parallel parts.
export function requiredImportBars(project: Project, parts: readonly ImportedPart[], marker: number): number {
  return Math.max(project.bars, barsForTicks(project, requiredEnd(parts, marker)));
}

export function requiredOpenBars(score: ImportedScore, parts: readonly ImportedPart[]): number {
  const meter = { timeSignature: score.meter ?? [4, 4] as [number, number], meterChanges: score.meterChanges };

  return Math.max(1, barsForTicks(meter, Math.max(score.duration, requiredEnd(parts, 0))));
}

// A score import is an atomic project edit. Leading rests are preserved,
// and enough bars are added to hold the selected parts (up to project limits).
export function importParts(
  project: Project,
  assignments: readonly ImportAssignment[],
  marker: number
): ScorePlacement {
  if (!assignments.length || !Number.isInteger(marker) || marker < 0 || marker >= ticksForBars(project, MAX_PROJECT_BARS))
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
      if (part.sound)
        track.sound = { ...track.sound, ...part.sound };
      if (part.automation?.length)
        track.automation = part.automation.map(point => ({ ...point, tick: marker + point.tick }));
      next.tracks.push(track);
    }

    const copies = part.notes.map(note => ({
      ...structuredClone(note),
      entryVelocity: 'authored' as const, entryDuration: 'authored' as const,
      id: uid(),
      start: marker + note.start,
      fingering: undefined,
      ...(differentType ? { notation: undefined } : {})
    }));

    // Keep source durations on new tracks. On existing tracks, protect
    // existing music without rejecting intact short notes.
    let placement: CopyPlacement;

    if (existing) {
      placement = placeCopies(track.notes, copies, track.instrument, MIN_COPY_TICKS, true);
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
  const validated = parseProject(JSON.stringify(next));
  // Importing MIDI parts leaves existing decoded recordings untouched.
  if (project.audioTracks) validated.audioTracks = project.audioTracks;
  return { project: validated, trackIds, insertedIds, trimmed, skipped };
}

// Opening a score uses a fresh destination, never the existing project's
// tempo, meter, tracks or insertion marker. Preview and actual import share
// this calculation, including intentional leading/trailing silence.
export function importedProjectBase(score: ImportedScore, parts: readonly ImportedPart[]): Project {
  const base = createProject();
  base.name = score.title.slice(0, 200) || 'Imported score';
  base.timeSignature = score.meter ?? base.timeSignature;
  base.keySignature = score.keySignature;
  base.meterChanges = score.meterChanges;
  base.tracks = [];
  base.bars = requiredOpenBars(score, parts);

  if (base.bars > MAX_PROJECT_BARS)
    throw Error(`The imported score requires ${base.bars} bars, exceeding the ${MAX_PROJECT_BARS}-bar project limit.`);

  const tempoByTick = new Map<number, number>();

  for (const change of score.tempos) {
    if (Number.isInteger(change.tick) && change.tick >= 0 &&
      change.bpm >= MIN_BPM && change.bpm <= MAX_BPM)
      tempoByTick.set(change.tick, change.bpm);
  }

  base.bpm = tempoByTick.get(0) ?? base.bpm;
  const changes = [...tempoByTick].filter(([tick]) => tick > 0 && tick < songTicks(base))
    .sort(([left], [right]) => left - right)
    .map(([tick, bpm]) => ({ tick, bpm }));

  // Remove redundant markings without discarding real changes.
  let previous = base.bpm;
  base.tempoChanges = changes.filter(change => {
    const changed = change.bpm !== previous;
    previous = change.bpm;
    return changed;
  });

  if (base.tempoChanges.length > MAX_TEMPO_CHANGES)
    throw Error(`The score exceeds the ${MAX_TEMPO_CHANGES}-change tempo limit.`);

  if (!base.tempoChanges.length)
    delete base.tempoChanges;

  return base;
}

export function openImportedScore(score: ImportedScore, assignments: readonly ImportAssignment[]): ScorePlacement {
  const project = importedProjectBase(score, assignments.map(assignment => assignment.part));

  // Explicit destination IDs from the current project cannot leak into a
  // replacement composition, even if a caller bypasses the import dialog.
  const fresh = assignments.map(assignment => ({ ...assignment, trackId: undefined }));

  return importParts(project, fresh, 0);
}

export function combinePages(pages: readonly ImportedScore[]): ImportedScore {
  if (!pages.length)
    throw Error('No recognized score pages.');

  const first = pages[0];
  const parts = first.parts.map(part => ({ ...part, notes: [] as ImportedPart['notes'], automation: [] as NonNullable<ImportedPart['automation']>, duration: 0 }));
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
      parts[index].automation.push(...(part.automation ?? []).map(point => ({ ...point, tick: point.tick + offset })));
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

  if (pages.length > 1 && pages.some(page => page.meterChanges?.length))
    warnings.add('Meter changes across separately recognized pages require manual verification and were not applied.');

  warnings.add('Recognition is approximate. Compare the imported notes with your original score.');

  return { ...first, parts, warnings: [...warnings], tempos: [], meterChanges: pages.length === 1 ? first.meterChanges : undefined, duration: offset };
}
