import { Accidental, Annotation, Dot, Formatter, Renderer, Stave, StaveNote, StaveTie, Voice } from 'vexflow';
import { DURATIONS, type ScoreMeasure, type ScoreSegment } from '../../core/notation/measure';
import { drumSpelling, spellPitch, staffStep, type Clef } from '../../core/notation/pitch';
import type { Note } from '../../core/project';
import { ENGRAVING_HEIGHT, STAVE_Y, measureSize, type EngravingLayout } from '../../core/notation/page';

export interface NoteHit {
  id: string;
  start: number;
  x: number;
  y: number;
}

interface Anchor {
  tick: number;
  x: number;
}

export interface ScoreGeometry {
  width: number;
  height: number;
  bottom: number;
  spacing: number;
  anchors: Anchor[];
  hits: NoteHit[];
}

interface EngravedSegment {
  source: ScoreSegment;
  glyph: StaveNote;
  notes: Note[];
}

function engravingKey(note: Note, clef: Clef, signature: string) {
  return clef === 'percussion' ? drumSpelling(note.key) : spellPitch(note, signature);
}

function makeGlyph(
  segment: ScoreSegment,
  clef: Clef,
  signature: string,
  voiceIndex: number,
  voiceCount: number
): EngravedSegment {
  const duration = DURATIONS.find(option => option.ticks === segment.duration);

  if (!duration)
    throw Error('Unsupported written duration');

  const notes = [...segment.notes].sort((left, right) =>
    staffStep(engravingKey(left, clef, signature)) - staffStep(engravingKey(right, clef, signature)));

  const keys = notes.map(note => engravingKey(note, clef, signature));
  const restKey = clef === 'bass' ? 'd/3' : clef === 'alto' ? 'c/4' : 'b/4';
  const glyph = new StaveNote({
    keys: keys.length ? keys : [restKey],
    duration: duration.glyph + (keys.length ? '' : 'r'),
    dots: duration.dots,
    clef,
    autoStem: voiceCount === 1,
    stemDirection: voiceCount > 1 ? (voiceIndex % 2 === 0 ? 1 : -1) : undefined
  });

  if (duration.dots)
    Dot.buildAndAttach([glyph], { all: true });

  if (clef === 'percussion' && notes.length) {
    // Labels make even nonstandard kit mappings identifiable. No inferred pitch is played.
    glyph.addModifier(new Annotation(notes.map(note => String(note.key)).join('/')), 0);
  }

  return { source: segment, glyph, notes };
}

function drawTies(segments: EngravedSegment[], context: ReturnType<Renderer['getContext']>) {
  segments.forEach((segment, index) => {
    const { source, glyph, notes } = segment;

    if (!notes.length)
      return;

    const indexes = notes.map((_, noteIndex) => noteIndex);
    const previous = segments[index - 1];
    const next = segments[index + 1];

    if (source.tieFrom && !previous) {
      new StaveTie({ lastNote: glyph, lastIndexes: indexes }).setContext(context).draw();
    }

    if (source.tieTo) {
      new StaveTie({
        firstNote: glyph,
        lastNote: next?.glyph,
        firstIndexes: indexes,
        lastIndexes: indexes
      }).setContext(context).draw();
    }
  });
}

export function renderMeasure(
  host: HTMLDivElement,
  measure: ScoreMeasure,
  clef: Clef,
  signature: string,
  meter: [number, number],
  layout?: EngravingLayout,
  showMeter = false
): ScoreGeometry {
  host.replaceChildren();

  if (measure.voices.length > 16)
    throw Error('This measure has more than 16 overlapping notation voices. Use the simplified editor for it.');

  const size = measureSize(measure, clef, signature);
  const width = layout?.width ?? size.width;
  const extraTop = layout?.extraTop ?? size.extraTop;
  const extraBottom = layout?.extraBottom ?? size.extraBottom;
  const height = ENGRAVING_HEIGHT + extraTop + extraBottom;
  const renderer = new Renderer(host, Renderer.Backends.SVG);

  renderer.resize(width, height);

  const context = renderer.getContext();
  const firstInSystem = layout?.firstInSystem ?? true;
  const lastInSystem = layout?.lastInSystem ?? true;
  const leftMargin = firstInSystem ? 12 : 1;
  const rightMargin = lastInSystem ? 12 : 1;
  const stave = new Stave(leftMargin, STAVE_Y + extraTop, width - leftMargin - rightMargin);

  if (firstInSystem) {
    stave.addClef(clef);

    if (clef !== 'percussion')
      stave.addKeySignature(signature);
  }

  if (!layout || firstInSystem || measure.index === 0 || showMeter)
    stave.addTimeSignature(meter.join('/'));
  stave.setContext(context).draw();

  const engraving = measure.voices.map((segments, voiceIndex) =>
    segments.map(segment => makeGlyph(segment, clef, signature, voiceIndex, measure.voices.length)));

  const voices = engraving.map(segments => new Voice({
    numBeats: meter[0],
    beatValue: meter[1]
  }).addTickables(segments.map(segment => segment.glyph)));

  if (clef !== 'percussion')
    Accidental.applyAccidentals(voices, signature);

  new Formatter().joinVoices(voices).formatToStave(voices, stave);

  for (const voice of voices)
    voice.draw(context, stave);

  for (const segments of engraving)
    drawTies(segments, context);

  const hits: NoteHit[] = [];
  const tickPositions = new Map<number, number>();

  for (const { source, glyph, notes } of engraving.flat()) {
    const x = (glyph.getNoteHeadBeginX() + glyph.getNoteHeadEndX()) / 2;
    const ys = glyph.getYs();

    tickPositions.set(source.start, x);

    notes.forEach((note, index) => {
      hits.push({ id: note.id, start: source.start, x, y: ys[index] });
    });
  }

  tickPositions.set(measure.start + measure.duration, stave.getNoteEndX());

  const anchors = [...tickPositions].map(([tick, x]) => ({ tick, x }))
    .sort((left, right) => left.tick - right.tick);

  return {
    width,
    height,
    bottom: stave.getYForLine(4),
    spacing: stave.getSpacingBetweenLines(),
    anchors,
    hits
  };
}

// VexFlow's engraving is not a linear time grid. Interpolate between actual tick positions.
export function tickAtX(anchors: Anchor[], x: number): number {
  if (x <= anchors[0].x)
    return anchors[0].tick;

  for (let index = 1; index < anchors.length; index++) {
    const left = anchors[index - 1];
    const right = anchors[index];

    if (x <= right.x) {
      const fraction = (x - left.x) / Math.max(1, right.x - left.x);

      return left.tick + fraction * (right.tick - left.tick);
    }
  }

  return anchors[anchors.length - 1].tick;
}

export function xAtTick(anchors: Anchor[], tick: number): number {
  if (tick <= anchors[0].tick)
    return anchors[0].x;

  for (let index = 1; index < anchors.length; index++) {
    const left = anchors[index - 1];
    const right = anchors[index];

    if (tick <= right.tick) {
      const fraction = (tick - left.tick) / (right.tick - left.tick);

      return left.x + fraction * (right.x - left.x);
    }
  }

  return anchors[anchors.length - 1].x;
}
