import { PPQ, MIN_BPM, MAX_BPM, MAX_TEMPO_CHANGES, clamp, songTicks, type Project } from './project';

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

  if (bpm !== null && (!Number.isFinite(bpm) || bpm < MIN_BPM || bpm > MAX_BPM))
    throw Error(`Tempo must be between ${MIN_BPM} and ${MAX_BPM} BPM.`);

  if (tick === 0)
    return bpm === null ? project : { ...project, bpm };

  const changes = (project.tempoChanges ?? []).filter(change => change.tick !== tick);

  if (bpm !== null)
    changes.push({ tick, bpm: clamp(bpm, MIN_BPM, MAX_BPM) });

  if (changes.length > MAX_TEMPO_CHANGES)
    throw Error('Tempo change limit reached.');

  changes.sort((left, right) => left.tick - right.tick);

  return { ...project, tempoChanges: changes };
}

// Dragging uses the change's original tick and the pointer delta, so grabbing
// the right edge of a wide label never jumps by the width of the label.
export function tempoDestination(origin: number, deltaTicks: number, step: number, end: number) {
  const value = Math.round((origin + deltaTicks) / step) * step;
  return clamp(value, step, Math.floor((end - 1) / step) * step);
}

export function moveTempo(project: Project, origin: number, destination: number): Project {
  const changes = project.tempoChanges ?? [];
  if (!Number.isInteger(destination) || destination <= 0 || destination >= songTicks(project)
    || origin <= 0 || !changes.some(change => change.tick === origin)
    || changes.some(change => change.tick === destination)) return project;
  return {
    ...project,
    tempoChanges: changes.map(change => change.tick === origin
      ? { ...change, tick: destination } : change).sort((a,b) => a.tick - b.tick)
  };
}
