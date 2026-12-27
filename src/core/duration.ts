import { barsForTicks, MAX_PROJECT_BARS, type Project, type Track } from './project';
import { audioEnd } from './audio-clips';
import { TempoMap } from './tempo';
import { sectionSourceStart } from './arrangement-render';

export const DEFAULT_EDITOR_BARS = 4;

export function trackSourceEnd(track: Track): number {
  let end = 0;

  for (const note of track.notes)
    end = Math.max(end, note.start + note.duration);

  for (const section of track.sections ?? []) {
    end = Math.max(end, sectionSourceStart(section) + section.duration);
    for (const point of section.automation ?? [])
      end = Math.max(end, point.tick + 1);
  }

  for (const point of track.automation ?? [])
    end = Math.max(end, point.tick + 1);

  return end;
}

// Explicit sections determine the arranged length. Hidden source notes remain
// editable without extending the song or making a trimmed section play again.
export function trackContentEnd(track: Track): number {
  if (track.sections !== undefined)
    return track.sections.reduce((end, section) => Math.max(end, section.start + section.duration), 0);

  return trackSourceEnd(track);
}

export function trackEditorBars(project: Project, track: Track): number {
  const minimum = track.editorBars ?? DEFAULT_EDITOR_BARS;
  const occupied = barsForTicks(project, trackSourceEnd(track));

  return Math.max(project.bars, minimum, occupied);
}

// Empty editor space does not lengthen the exported song. Placing music in
// that space extends the arrangement atomically with the editing operation.
export function fitArrangement(project: Project): Project {
  for (const track of project.tracks) {
    if (barsForTicks(project, trackSourceEnd(track)) > MAX_PROJECT_BARS)
      throw Error(`Source music exceeds the ${MAX_PROJECT_BARS}-bar project limit.`);
  }
  const occupied = project.tracks.reduce((end, track) => Math.max(end, trackContentEnd(track)), 0);
  const bars = Math.max(project.bars, barsForTicks(project, Math.max(occupied, audioEnd(project))));

  if (bars > MAX_PROJECT_BARS)
    throw Error(`Music exceeds the ${MAX_PROJECT_BARS}-bar project limit.`);

  return bars === project.bars ? project : { ...project, bars };
}

export function formatDuration(seconds: number): string {
  const hundredths = Math.max(0, Math.round(seconds * 100));
  const minutes = Math.floor(hundredths / 6000);
  const remainder = hundredths % 6000;
  const wholeSeconds = Math.floor(remainder / 100).toString().padStart(2, '0');
  const fraction = (remainder % 100).toString().padStart(2, '0').replace(/0+$/, '');

  return `${minutes}:${wholeSeconds}${fraction ? `.${fraction}` : ''}`;
}

// Accept ordinary seconds, or minutes:seconds with an optional fraction.
export function parseDuration(text: string): number {
  const value = text.trim();
  const match = /^(?:(\d+):([0-5]?\d(?:\.\d+)?)|(\d+(?:\.\d+)?))$/.exec(value);

  if (!match)
    throw Error('Enter minutes:seconds (for example 2:30) or total seconds.');

  const seconds = match[3] === undefined
    ? Number(match[1]) * 60 + Number(match[2])
    : Number(match[3]);

  if (!Number.isFinite(seconds) || seconds <= 0)
    throw Error('Duration must be greater than zero.');

  return seconds;
}

// The project uses whole bars. Convert via the tempo map (including tempo
// changes) and round up so the requested time is never cut short.
export function barsForDuration(project: Project, seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0)
    throw Error('Duration must be greater than zero.');

  const tempo = new TempoMap(project);
  const ticks = tempo.tickAt(seconds);
  const bars = Math.max(1, barsForTicks(project, ticks));

  if (bars > MAX_PROJECT_BARS)
    throw Error(`Duration exceeds the ${MAX_PROJECT_BARS}-bar limit.`);

  return bars;
}
