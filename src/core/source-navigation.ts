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
