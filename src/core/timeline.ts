import type { EditorLayout } from './project';

export interface RulerMark {
  bar: number;
  length: number;
}

// Choose a label density appropriate to the available arrangement width.
// Each mark still spans its actual number of bars.
export function rulerMarks(bars: number, preferredCount = 16): RulerMark[] {
  preferredCount = Math.max(1, preferredCount);
  let interval = 1;

  while (Math.ceil(bars / interval) > preferredCount)
    interval *= 2;

  const marks: RulerMark[] = [];

  for (let bar = 0; bar < bars; bar += interval) {
    marks.push({
      bar,
      length: Math.min(interval, bars - bar)
    });
  }

  return marks;
}

// Retain the grid's absolute coordinates, but render only divisions near the
// horizontal viewport. Overscan avoids blank edges while scrolling.
export function visibleGridTicks(
  totalTicks: number,
  spacing: number,
  pixelsPerTick: number,
  labelWidth: number,
  scrollLeft: number,
  viewportWidth: number
): number[] {
  const overscan = 512;
  const left = (scrollLeft - labelWidth - overscan) / pixelsPerTick;
  const right = (scrollLeft + viewportWidth - labelWidth + overscan) / pixelsPerTick;

  const first = Math.max(0, Math.floor(left / spacing));
  const last = Math.min(Math.floor(totalTicks / spacing), Math.ceil(right / spacing));
  const ticks: number[] = [];

  for (let index = first; index <= last; index++)
    ticks.push(index * spacing);

  return ticks;
}

// Wider lanes leave room for percussion names without wasting space on pitches.
export function gridLabelWidth(layout: EditorLayout, compact: boolean, coarsePointer: boolean): number {
  if (layout === 'percussion')
    return compact ? 124 : coarsePointer ? 150 : 170;

  if (layout === 'tablature' || layout === 'strings')
    return compact ? 92 : coarsePointer ? 100 : 130;

  return compact ? 78 : coarsePointer ? 86 : 130;
}

export const DEFAULT_ZOOM = 100;
export const MAX_ZOOM = 400;
export const MIN_EDITOR_ZOOM = 50;
export const MIN_SCORE_ZOOM = 25;
export const MIN_ARRANGEMENT_ZOOM = 25;

export function stepZoom(zoom: number, direction: number, minimum: number): number {
  if (!direction)
    return zoom;

  // Multiplicative steps feel consistent at both low and high magnification.
  const factor = direction > 0 ? 1.25 : 1 / 1.25;
  const next = Math.round(zoom * factor);

  return Math.max(minimum, Math.min(MAX_ZOOM, next));
}

export function arrangementWidth(bars: number, viewportWidth: number, zoom: number): number {
  // A long project should have readable bars even at the default zoom.
  const baseWidth = Math.max(1, viewportWidth, bars * 48);

  return Math.max(1, Math.round(baseWidth * zoom / 100));
}

export function anchorScroll(
  scrollLeft: number,
  pointerX: number,
  oldScale: number,
  newScale: number,
  origin: number,
  maxScroll: number
): number {
  const contentX = scrollLeft + pointerX;

  if (oldScale <= 0 || newScale <= 0 || contentX <= origin)
    return Math.max(0, Math.min(maxScroll, scrollLeft));

  const distance = contentX - origin;
  const target = origin + distance * newScale / oldScale - pointerX;

  return Math.max(0, Math.min(maxScroll, target));
}

// Move only when the marker approaches an edge. Advancing in chunks is less
// distracting than shifting the whole editor by a few pixels on every frame.
export function followScroll(
  markerX: number,
  scrollLeft: number,
  viewportWidth: number,
  maxScroll: number,
  leadingInset = 0
): number {
  const visibleWidth = viewportWidth - leadingInset;

  if (visibleWidth <= 0 || !Number.isFinite(markerX))
    return scrollLeft;

  const leftMargin = Math.min(24, visibleWidth * 0.1);
  const rightMargin = Math.min(48, visibleWidth * 0.15);
  const visibleX = markerX - scrollLeft;

  if (visibleX >= leadingInset + leftMargin && visibleX <= viewportWidth - rightMargin)
    return scrollLeft;

  const target = markerX - leadingInset - visibleWidth * 0.25;

  return Math.max(0, Math.min(maxScroll, target));
}

export function transportShortcut(
  code: string,
  command: boolean,
  editingText: boolean
): 'reset' | 'toggle' | null {
  if (code !== 'Space' || editingText)
    return null;

  if (command)
    return 'reset';

  return 'toggle';
}

// Pinned labels and ruler obscure the corresponding content coordinates.
// Keep hit testing in the original musical coordinate system.
export function gridRegion(
  x: number,
  y: number,
  scrollLeft: number,
  scrollTop: number,
  labelWidth: number,
  headerHeight: number
): 'corner' | 'label' | 'ruler' | 'notes' {
  const overLabels = x < scrollLeft + labelWidth;
  const overRuler = y < scrollTop + headerHeight;

  if (overRuler)
    return overLabels ? 'corner' : 'ruler';

  return overLabels ? 'label' : 'notes';
}

// Reveal a note or keyboard cursor without hiding it under pinned chrome.
export function revealRangeScroll(
  start: number,
  length: number,
  scroll: number,
  viewport: number,
  inset: number,
  maximum: number
): number {
  if (viewport <= inset)
    return scroll;

  let next = scroll;

  if (start < scroll + inset || length > viewport - inset)
    next = start - inset;
  else if (start + length > scroll + viewport)
    next = start + length - viewport;

  return Math.max(0, Math.min(maximum, next));
}

export function workspaceShortcut(key: string, command: boolean, editingText: boolean): 'arrangement' | 'editor' | null {
  if (!command || editingText)
    return null;

  if (key === 'ArrowLeft')
    return 'arrangement';

  return key === 'ArrowRight' ? 'editor' : null;
}

// Plain keys belong to the arrangement while that workspace is visible.
// Command shortcuts and text/control editing must remain independent.
export function arrangementShortcut(
  key: string, modified: boolean, editingControl: boolean
): 'remove' | 'split' | 'clear' | null {
  if (modified || editingControl)
    return null;

  switch (key.toLowerCase()) {
    case 'delete':
    case 'backspace':
      return 'remove';
    case 'c':
      return 'split';
    case 'escape':
      return 'clear';
    default:
      return null;
  }
}

// Explicit tools make modifier-key and right-click operations available to
// touch users without inventing a second set of editing commands.
export type EditorTool = 'edit' | 'select' | 'pan' | 'seek' | 'erase';
