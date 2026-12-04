import type { ScoreMeasure } from './measure';
import { bottomStep, drumSpelling, spellPitch, staffStep, type Clef } from './pitch';

// A4 portrait at the CSS reference resolution of 96 pixels per inch.
export const PAPER_WIDTH = 794;
export const PAPER_HEIGHT = 1123;
export const PAPER_MARGIN = 40;
export const PAPER_HEADER = 74;
export const PAPER_FOOTER = 30;
export const SYSTEM_GAP = 12;
export const MEASURE_GAP = 0;

export interface MeasureSize {
  width: number;
  height: number;
  extraTop: number;
  extraBottom: number;
}

export interface EngravingLayout {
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
    width: Math.max(360, 140 + distinctStarts * 64),
    height: 180 + extraTop + extraBottom,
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
    const nativeHeight = 180 + extraTop + extraBottom;
    const gap = (pending.length - 1) * MEASURE_GAP;
    // Reserve room for the measure number and caption padding.
    const scale = Math.min(1, (usableWidth - gap) / nativeWidth, (usableHeight - 22) / nativeHeight);
    const entries = pending.map((item, index) => ({
      measure: item.measure,
      scale,
      width: item.size.width * scale,
      height: nativeHeight * scale,
      engraving: {
        extraTop,
        extraBottom,
        firstInSystem: index === 0,
        lastInSystem: index === pending.length - 1
      }
    }));

    systems.push({ measures: entries, height: nativeHeight * scale + 22 });
    pending = [];
  }

  for (const measure of measures) {
    const size = measureSize(measure, clef, signature);
    const combinedWidth = pending.reduce((sum, item) => sum + item.size.width, size.width) + MEASURE_GAP;

    // At most two measures per system, unless the pair would be too small.
    if (pending.length >= 2 || (pending.length && combinedWidth > usableWidth / .72))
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
