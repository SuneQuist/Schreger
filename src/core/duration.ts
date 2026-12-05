import { barsForTicks, MAX_PROJECT_BARS, type Project, type Track } from './project';
import { TempoMap } from './tempo';

export const DEFAULT_EDITOR_BARS = 4;

// Include empty named sections as well as audible notes. Length is measured
// from the beginning of the timeline, not from the start of the largest clip.
export function trackContentEnd(track: Track): number {
  let end = 0;

  for (const note of track.notes)
    end = Math.max(end, note.start + note.duration);

  for (const section of track.sections ?? [])
    end = Math.max(end, section.start + section.duration);

  for (const point of track.automation ?? [])
    end = Math.max(end, point.tick + 1);

  return end;
}

export function trackEditorBars(project: Project, track: Track): number {
  const minimum = track.editorBars ?? DEFAULT_EDITOR_BARS;
  const occupied = barsForTicks(project, trackContentEnd(track));

  return Math.max(minimum, occupied);
}

// Empty editor space does not lengthen the exported song. Placing music in
// that space extends the arrangement atomically with the editing operation.
export function fitArrangement(project: Project): Project {
  const occupied = project.tracks.reduce((end, track) => Math.max(end, trackContentEnd(track)), 0);
  const bars = Math.max(project.bars, barsForTicks(project, occupied));

  if (bars > MAX_PROJECT_BARS)
    throw Error(`Music exceeds the ${MAX_PROJECT_BARS}-bar project limit.`);

  return bars === project.bars ? project : { ...project, bars };
}

export function formatDuration(seconds: number): string {
  const milliseconds = Math.max(0, Math.round(seconds * 1000));
  const minutes = Math.floor(milliseconds / 60000);
  const remainder = milliseconds % 60000;
  const wholeSeconds = Math.floor(remainder / 1000).toString().padStart(2, '0');
  const fraction = (remainder % 1000).toString().padStart(3, '0').replace(/0+$/, '');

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
