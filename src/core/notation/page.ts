import type { ScoreMeasure } from './measure';
import { bottomStep, drumSpelling, spellPitch, staffStep, type Clef } from './pitch';

// A4 portrait at the CSS reference resolution of 96 pixels per inch.
export const PAPER_WIDTH = 794;
export const PAPER_HEIGHT = 1123;
export const PAPER_MARGIN = 36;
export const PAPER_VIEW_PADDING = 18;

// At 100% score zoom, show the complete A4 page inside the workspace.
// Use the outer viewport dimensions so scrollbars appearing at higher zoom
// levels do not change the base scale.
export function fitPaperScale(viewportWidth: number, viewportHeight: number): number {
  if (viewportWidth <= 0 || viewportHeight <= 0)
    return 0.5;

  const inset = PAPER_VIEW_PADDING * 2 + 3; // Border and rounding allowance.
  const availableWidth = Math.max(1, viewportWidth - inset);
  const availableHeight = Math.max(1, viewportHeight - inset);

  return Math.min(1, availableWidth / PAPER_WIDTH, availableHeight / PAPER_HEIGHT);
}
export const PAPER_HEADER = 54;
export const PAPER_FOOTER = 24;
export const SYSTEM_GAP = 8;
export const MEASURE_GAP = 0;

// VexFlow positions its staff below the stave's Y origin. Keep enough room
// for stems above and below the staff, adding ledger-line room as needed.
export const STAVE_Y = 4;
export const ENGRAVING_HEIGHT = 136;
const PREFERRED_SCALE = 0.88;
const MIN_PACKING_SCALE = 0.78;
const MAX_MEASURES_PER_SYSTEM = 4;

export interface MeasureSize {
  width: number;
  height: number;
  extraTop: number;
  extraBottom: number;
}

export interface EngravingLayout {
  width: number;
  extraTop: number;
  extraBottom: number;
  firstInSystem: boolean;
  lastInSystem: boolean;
}

export interface PageMeasure {
  measure: ScoreMeasure;
  scale: number;
  width: number;
  height: number;
  engraving: EngravingLayout;
}

export interface ScoreSystem {
  measures: PageMeasure[];
  height: number;
}

export interface ScorePage {
  systems: ScoreSystem[];
  firstMeasure: number;
  lastMeasure: number;
}

// Share the actual engraving dimensions with pagination. VexFlow is only
// used by the renderer; page layout can be tested independently of the DOM.
export function measureSize(measure: ScoreMeasure, clef: Clef, signature: string): MeasureSize {
  const segments = measure.voices.flat();
  const positions = segments.flatMap(segment => segment.notes.map(note => {
    const spelling = clef === 'percussion' ? drumSpelling(note.key) : spellPitch(note, signature);

    return staffStep(spelling);
  }));

  const lowest = Math.min(bottomStep(clef), ...positions);
  const highest = Math.max(bottomStep(clef) + 8, ...positions);
  const extraTop = (highest - bottomStep(clef) - 8) * 5;
  const extraBottom = (bottomStep(clef) - lowest) * 5;
  const distinctStarts = new Set(segments.map(segment => segment.start)).size;

  return {
    width: Math.max(190, 140 + distinctStarts * 64),
    height: ENGRAVING_HEIGHT + extraTop + extraBottom,
    extraTop,
    extraBottom
  };
}

export function paginateScore(measures: readonly ScoreMeasure[], clef: Clef, signature: string): ScorePage[] {
  const usableWidth = PAPER_WIDTH - PAPER_MARGIN * 2;
  const usableHeight = PAPER_HEIGHT - PAPER_MARGIN * 2 - PAPER_HEADER - PAPER_FOOTER;
  const systems: ScoreSystem[] = [];
  let pending: { measure: ScoreMeasure; size: MeasureSize }[] = [];

  function flushSystem() {
    if (!pending.length)
      return;

    const nativeWidth = pending.reduce((sum, item) => sum + item.size.width, 0);
    const extraTop = Math.max(...pending.map(item => item.size.extraTop));
    const extraBottom = Math.max(...pending.map(item => item.size.extraBottom));
    const nativeHeight = ENGRAVING_HEIGHT + extraTop + extraBottom;
    const gap = (pending.length - 1) * MEASURE_GAP;
    const scale = Math.min(PREFERRED_SCALE, (usableWidth - gap) / nativeWidth, usableHeight / nativeHeight);

    // Justify the system to the page without enlarging noteheads or staff
    // spacing. Sparse measures gain horizontal room rather than larger glyphs.
    const extraWidth = Math.max(0, (usableWidth - gap) / scale - nativeWidth) / pending.length;
    const entries = pending.map((item, index) => {
      const engravingWidth = item.size.width + extraWidth;

      return {
        measure: item.measure,
        scale,
        width: engravingWidth * scale,
        height: nativeHeight * scale,
        engraving: {
          width: engravingWidth,
          extraTop,
          extraBottom,
          firstInSystem: index === 0,
          lastInSystem: index === pending.length - 1
        }
      };
    });

    systems.push({ measures: entries, height: nativeHeight * scale });
    pending = [];
  }

  for (const measure of measures) {
    const size = measureSize(measure, clef, signature);
    const combinedWidth = pending.reduce((sum, item) => sum + item.size.width, size.width) + MEASURE_GAP;

    // Fit up to four bars at a readable scale. Dense measures keep the room
    // they need rather than forcing every line to have the same bar count.
    if (pending.length >= MAX_MEASURES_PER_SYSTEM || (pending.length && combinedWidth > usableWidth / MIN_PACKING_SCALE))
      flushSystem();

    pending.push({ measure, size });
  }

  flushSystem();

  const pages: ScorePage[] = [];
  let pageSystems: ScoreSystem[] = [];
  let usedHeight = 0;

  function flushPage() {
    if (!pageSystems.length)
      return;

    const first = pageSystems[0].measures[0].measure.index;
    const last = pageSystems.at(-1)!.measures.at(-1)!.measure.index;

    pages.push({ systems: pageSystems, firstMeasure: first, lastMeasure: last });
    pageSystems = [];
    usedHeight = 0;
  }

  for (const system of systems) {
    const gap = pageSystems.length ? SYSTEM_GAP : 0;

    if (pageSystems.length && usedHeight + gap + system.height > usableHeight)
      flushPage();

    usedHeight += (pageSystems.length ? SYSTEM_GAP : 0) + system.height;
    pageSystems.push(system);
  }

  flushPage();

  return pages;
}

export function pageForMeasure(pages: readonly ScorePage[], measureIndex: number): number {
  const index = pages.findIndex(page => measureIndex >= page.firstMeasure && measureIndex <= page.lastMeasure);

  return index < 0 ? Math.max(0, pages.length - 1) : index;
}
