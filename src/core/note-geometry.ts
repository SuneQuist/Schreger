import type { NoteResizeEdge } from './composition';

export type NoteHitRegion = NoteResizeEdge | 'move';

export interface NoteGrip {
  left: number;
  width: number;
}

export interface NoteGrips {
  start: NoteGrip;
  end: NoteGrip;
}

export interface NoteTarget {
  id: string;
  left: number;
  width: number;
  selected: boolean;
}

export interface NoteHit {
  id: string;
  region: NoteHitRegion;
}

// Grips are measured in screen pixels, not ticks, to stay usable at any zoom.
// On narrow selected notes they extend outward, leaving a movable centre.
export function noteGrips(left: number, width: number, selected: boolean, touch = false): NoteGrips {
  const inside = Math.min(touch ? 24 : 12, width / 3);
  const outside = selected && width < (touch ? 72 : 36) ? (touch ? 18 : 8) : 0;

  return {
    start: { left: left - outside, width: inside + outside },
    end: { left: left + width - inside, width: inside + outside }
  };
}

function contains(grip: NoteGrip, x: number): boolean {
  return x >= grip.left && x <= grip.left + grip.width;
}

export function noteHitRegion(target: NoteTarget, x: number, touch = false): NoteHitRegion | null {
  const grips = noteGrips(target.left, target.width, target.selected, touch);

  if (contains(grips.start, x))
    return 'start';

  if (contains(grips.end, x))
    return 'end';

  if (x >= target.left && x <= target.left + target.width)
    return 'move';

  return null;
}

// Selected grips are rendered above the note bodies. Match the same order in
// hit testing so a short selected note can be resized even beside a neighbour.
export function findNoteHit(targets: readonly NoteTarget[], x: number, touch = false): NoteHit | null {
  for (let index = targets.length - 1; index >= 0; index--) {
    const target = targets[index];

    if (!target.selected)
      continue;

    const region = noteHitRegion(target, x, touch);

    if (region === 'start' || region === 'end')
      return { id: target.id, region };
  }

  for (let index = targets.length - 1; index >= 0; index--) {
    const target = targets[index];
    const region = noteHitRegion(target, x, touch);

    if (region)
      return { id: target.id, region };
  }

  return null;
}
