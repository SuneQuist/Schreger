import { PPQ, clamp, songTicks, type Project } from './project';

export interface TempoPoint {
  tick: number;
  bpm: number;
  seconds: number;
}

// A piecewise-linear mapping between musical ticks and the audio clock.
// A note crossing a tempo change integrates both tempos.
export class TempoMap {
  readonly points: TempoPoint[];
  readonly duration: number;

  constructor(project: Project) {
    const end = songTicks(project);

    this.points = [{ tick: 0, bpm: project.bpm, seconds: 0 }];

    for (const change of project.tempoChanges ?? []) {
      const previous = this.points[this.points.length - 1];

      if (change.tick <= previous.tick || change.tick >= end)
        continue;

      const seconds = previous.seconds + (change.tick - previous.tick) * 60 / (PPQ * previous.bpm);

      this.points.push({ ...change, seconds });
    }

    this.duration = this.secondsAt(end);
  }

  private pointAt(value: number, field: 'tick' | 'seconds'): TempoPoint {
    let lower = 0;
    let upper = this.points.length;

    while (lower + 1 < upper) {
      const middle = Math.floor((lower + upper) / 2);

      if (this.points[middle][field] <= value)
        lower = middle;
      else
        upper = middle;
    }

    return this.points[lower];
  }

  secondsAt(tick: number): number {
    const point = this.pointAt(Math.max(0, tick), 'tick');
    const delta = Math.max(0, tick) - point.tick;

    return point.seconds + delta * 60 / (PPQ * point.bpm);
  }

  tickAt(seconds: number): number {
    const point = this.pointAt(Math.max(0, seconds), 'seconds');
    const delta = Math.max(0, seconds) - point.seconds;

    return point.tick + delta * PPQ * point.bpm / 60;
  }
}

export function setTempoAt(project: Project, tick: number, bpm: number | null): Project {
  if (!Number.isInteger(tick) || tick < 0 || tick >= songTicks(project))
    throw Error('Tempo position must be within the arrangement.');

  if (bpm !== null && (!Number.isFinite(bpm) || bpm < 30 || bpm > 300))
    throw Error('Tempo must be between 30 and 300 BPM.');

  if (tick === 0)
    return bpm === null ? project : { ...project, bpm };

  const changes = (project.tempoChanges ?? []).filter(change => change.tick !== tick);

  if (bpm !== null)
    changes.push({ tick, bpm: clamp(bpm, 30, 300) });

  if (changes.length > 256)
    throw Error('Tempo change limit reached.');

  changes.sort((left, right) => left.tick - right.tick);

  return { ...project, tempoChanges: changes };
}
