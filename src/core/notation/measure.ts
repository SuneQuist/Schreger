import { PPQ, clamp, type Note } from '../project';

export const SCORE_STEP = PPQ / 8;

export interface ScoreSegment {
  start: number;
  duration: number;
  notes: Note[];
  tieFrom: boolean;
  tieTo: boolean;
}

export interface ScoreMeasure {
  index: number;
  start: number;
  duration: number;
  voices: ScoreSegment[][];
  voiceNumbers: number[];
}

export interface ScoreResult {
  measures: ScoreMeasure[];
  roundedCount: number;
}

interface Chord {
  start: number;
  end: number;
  notes: Note[];
}

export const DURATIONS = [
  { ticks: PPQ * 4, glyph: 'w', dots: 0, label: '1' },
  { ticks: PPQ * 3, glyph: 'h', dots: 1, label: '1/2 dotted' },
  { ticks: PPQ * 2, glyph: 'h', dots: 0, label: '1/2' },
  { ticks: PPQ * 1.5, glyph: 'q', dots: 1, label: '1/4 dotted' },
  { ticks: PPQ, glyph: 'q', dots: 0, label: '1/4' },
  { ticks: PPQ * .75, glyph: '8', dots: 1, label: '1/8 dotted' },
  { ticks: PPQ / 2, glyph: '8', dots: 0, label: '1/8' },
  { ticks: PPQ * .375, glyph: '16', dots: 1, label: '1/16 dotted' },
  { ticks: PPQ / 4, glyph: '16', dots: 0, label: '1/16' },
  { ticks: PPQ / 8, glyph: '32', dots: 0, label: '1/32' }
];

function splitDuration(start: number, end: number, notes: Note[], chord?: Chord): ScoreSegment[] {
  const segments: ScoreSegment[] = [];
  let cursor = start;

  while (cursor < end) {
    const duration = DURATIONS.find(option => option.ticks <= end - cursor)?.ticks;

    if (!duration)
      throw Error('Score rhythm is not on the display grid');

    segments.push({
      start: cursor,
      duration,
      notes,
      tieFrom: chord !== undefined && cursor > chord.start,
      tieTo: chord !== undefined && cursor + duration < chord.end
    });

    cursor += duration;
  }

  return segments;
}

export function buildScore(notes: Note[], measureTicks: number, bars: number, boundaries?: readonly number[]): ScoreResult {
  const end = boundaries?.[bars] ?? measureTicks * bars;
  const chords: Chord[] = [];
  const chordGroups = new Map<string, Chord[]>();
  let roundedCount = 0;

  for (const note of notes) {
    const start = clamp(Math.round(note.start / SCORE_STEP) * SCORE_STEP, 0, end - SCORE_STEP);
    const finish = clamp(Math.round((note.start + note.duration) / SCORE_STEP) * SCORE_STEP,
      start + SCORE_STEP, end);

    if (start !== note.start || finish !== note.start + note.duration)
      roundedCount++;

    // Only notes with matching start and end form a chord. Unisons stay separate.
    const groupKey = `${start}:${finish}:${note.notation?.voice ?? 0}`;
    const group = chordGroups.get(groupKey) ?? [];
    let chord = group.find(candidate => !candidate.notes.some(member => member.key === note.key));

    if (!chord) {
      chord = { start, end: finish, notes: [] };

      group.push(chord);
      chordGroups.set(groupKey, group);
      chords.push(chord);
    }

    chord.notes.push(note);
  }

  chords.sort((left, right) => left.start - right.start || right.end - left.end);

  // Allocate non-overlapping engraving voices. The original notes are never modified.
  const voices: Chord[][] = [];
  const voiceEnds: number[] = [];

  for (const chord of chords) {
    let voiceIndex = voiceEnds.findIndex(finish => finish <= chord.start);

    if (voiceIndex === -1) {
      voiceIndex = voices.length;

      voices.push([]);
      voiceEnds.push(0);
    }

    voices[voiceIndex].push(chord);

    voiceEnds[voiceIndex] = chord.end;
  }

  const measures: ScoreMeasure[] = [];
  const voiceCursors = voices.map(() => 0);

  for (let index = 0; index < bars; index++) {
    const start = boundaries?.[index] ?? index * measureTicks;
    const finish = boundaries?.[index + 1] ?? start + measureTicks;
    const measureVoices: ScoreSegment[][] = [];
    const voiceNumbers: number[] = [];

    for (const [voiceIndex, voice] of voices.entries()) {
      let first = voiceCursors[voiceIndex];

      while (first < voice.length && voice[first].end <= start)
        first++;

      voiceCursors[voiceIndex] = first;
      let last = first;

      while (last < voice.length && voice[last].start < finish)
        last++;

      const active = voice.slice(first, last);

      if (!active.length)
        continue;

      const segments: ScoreSegment[] = [];
      let cursor = start;

      for (const chord of active) {
        const chordStart = Math.max(start, chord.start);
        const chordEnd = Math.min(finish, chord.end);

        segments.push(...splitDuration(cursor, chordStart, []));
        segments.push(...splitDuration(chordStart, chordEnd, chord.notes, chord));

        cursor = chordEnd;
      }

      segments.push(...splitDuration(cursor, finish, []));
      measureVoices.push(segments);
      voiceNumbers.push(voiceIndex + 1);
    }

    if (!measureVoices.length) {
      measureVoices.push(splitDuration(start, finish, []));
      voiceNumbers.push(1);
    }

    measures.push({ index, start, duration: finish - start, voices: measureVoices, voiceNumbers });
  }

  return { measures, roundedCount };
}
