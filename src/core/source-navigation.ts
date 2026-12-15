import { sectionSourceStart } from './arrangement-render';
import type { ArrangementSection, Track } from './project';

export interface SourceLocation {
  sourceTick: number;
  arrangementTick: number;
  sectionId: string | null;
}

export interface SourceSeekOptions {
  preferredSectionId?: string | null;
  nearTick?: number;
  includeEnd?: boolean;
}

function validPosition(tick: number, arrangementEnd: number): boolean {
  return Number.isFinite(tick) && tick >= 0 && Number.isFinite(arrangementEnd) && arrangementEnd > 0;
}

function inWindow(tick: number, start: number, duration: number): boolean {
  return duration > 0 && tick >= start && tick < start + duration;
}

function atEnd(tick: number, start: number, duration: number): boolean {
  return duration > 0 && tick === start + duration;
}

// Transport time belongs to the arrangement. A gap has no corresponding
// source position; a shared boundary belongs to the section starting there.
// Include an isolated end only when retaining a stopped/paused cursor.
export function arrangementToSource(
  track: Track,
  arrangementTick: number,
  arrangementEnd: number,
  includeEnd = false
): SourceLocation | null {
  if (!validPosition(arrangementTick, arrangementEnd) || arrangementTick > arrangementEnd ||
    arrangementTick === arrangementEnd && !includeEnd)
    return null;

  if (track.sections === undefined) {
    return arrangementTick < arrangementEnd || includeEnd
      ? { sourceTick: arrangementTick, arrangementTick, sectionId: null }
      : null;
  }

  const section = track.sections.find(item => inWindow(arrangementTick, item.start, item.duration)) ??
    (includeEnd ? track.sections.find(item => atEnd(arrangementTick, item.start, item.duration)) : undefined);

  return section ? {
    sourceTick: sectionSourceStart(section) + arrangementTick - section.start,
    arrangementTick,
    sectionId: section.id
  } : null;
}

// A source passage can appear more than once. Keep the explicitly opened
// placement when it contains this tick, then prefer the placement currently
// under the arrangement indicator, then the nearest occurrence.
export function sourceToArrangement(
  track: Track,
  sourceTick: number,
  arrangementEnd: number,
  options: SourceSeekOptions = {}
): SourceLocation | null {
  if (!validPosition(sourceTick, arrangementEnd))
    return null;

  if (track.sections === undefined) {
    return sourceTick < arrangementEnd || options.includeEnd && sourceTick === arrangementEnd
      ? { sourceTick, arrangementTick: sourceTick, sectionId: null }
      : null;
  }

  const withinArrangement = (section: ArrangementSection) => {
    const tick = section.start + sourceTick - sectionSourceStart(section);
    return tick >= 0 && (tick < arrangementEnd || options.includeEnd && tick === arrangementEnd);
  };
  let candidates = track.sections.filter(section =>
    inWindow(sourceTick, sectionSourceStart(section), section.duration) && withinArrangement(section));

  if (!candidates.length && options.includeEnd) {
    candidates = track.sections.filter(section =>
      atEnd(sourceTick, sectionSourceStart(section), section.duration) && withinArrangement(section));
  }

  if (!candidates.length)
    return null;

  const nearTick = Number.isFinite(options.nearTick) ? options.nearTick! : 0;
  const preferred = candidates.find(section => section.id === options.preferredSectionId);
  const active = candidates.find(section => inWindow(nearTick, section.start, section.duration));
  const section = preferred ?? active ?? candidates.reduce((nearest, candidate) => {
    const nearestTick = nearest.start + sourceTick - sectionSourceStart(nearest);
    const candidateTick = candidate.start + sourceTick - sectionSourceStart(candidate);
    const difference = Math.abs(candidateTick - nearTick) - Math.abs(nearestTick - nearTick);
    return difference < 0 || difference === 0 && candidateTick < nearestTick ? candidate : nearest;
  });

  return {
    sourceTick,
    arrangementTick: section.start + sourceTick - sectionSourceStart(section),
    sectionId: section.id
  };
}

export interface SourceLoopRegion { start: number; end: number }

// A loop belongs to Arrangement time, but the piano-roll ruler displays
// source time. Project only the intervals of this instrument that actually
// play inside the loop; repeated source sections can produce disjoint ranges.
// This never shades the note grid itself.
export function sourceLoopRegions(
  track: Track, loopStart: number, loopEnd: number, arrangementEnd: number
): SourceLoopRegion[] {
  const start = Math.max(0, Math.min(loopStart, arrangementEnd));
  const end = Math.max(start, Math.min(loopEnd, arrangementEnd));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  if (track.sections === undefined) return [{ start, end }];

  const ranges = track.sections.flatMap(section => {
    const first = Math.max(start, section.start);
    const last = Math.min(end, section.start + section.duration);
    if (last <= first) return [];
    const sourceStart = sectionSourceStart(section);
    return [{ start: sourceStart + first - section.start, end: sourceStart + last - section.start }];
  }).sort((left, right) => left.start - right.start || left.end - right.end);

  const merged: SourceLoopRegion[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end)
      previous.end = Math.max(previous.end, range.end);
    else
      merged.push({ ...range });
  }
  return merged;
}

// An editor-ruler drag must be representable by one contiguous placed source
// window. Never accidentally loop unrelated arrangement beats when a source
// passage is unplaced or occurs across separate sections.
export function sourceLoopToArrangement(
  track: Track, first: number, last: number, arrangementEnd: number,
  options: SourceSeekOptions = {}
): { start: number; end: number; sectionId: string | null } | null {
  if (!Number.isFinite(first) || !Number.isFinite(last) || first < 0 || last <= first)
    return null;

  if (track.sections === undefined)
    return last <= arrangementEnd ? { start: first, end: last, sectionId: null } : null;

  const candidates = track.sections.filter(section =>
    first >= sectionSourceStart(section) && last <= sectionSourceStart(section) + section.duration &&
    section.start + last - sectionSourceStart(section) <= arrangementEnd);
  if (!candidates.length) return null;

  const preferred = candidates.find(section => section.id === options.preferredSectionId);
  const current = candidates.find(section => (options.nearTick ?? -1) >= section.start &&
    (options.nearTick ?? -1) < section.start + section.duration);
  const section = preferred ?? current ?? candidates[0];
  const offset = section.start - sectionSourceStart(section);
  return { start: first + offset, end: last + offset, sectionId: section.id };
}
