import { barTicks, songTicks, clamp, type Project, PPQ } from '../core/project';
import type { Event, PlaybackPlan } from './plan';
import { TempoMap } from '../core/tempo';

export interface TransportOptions {
  loop: boolean;
  metronome: boolean;
  startTick?: number;
  loopStart?: number;
  loopEnd?: number;
  tailSeconds?: number;
}

export interface Click {
  time: number;
  accent: boolean;
}

export function songSeconds(project: Project): number {
  return new TempoMap(project).duration;
}

export function buildClicks(project: Project): Click[] {
  const [numerator, denominator] = project.timeSignature;
  const compound = denominator === 8 && numerator >= 6 && numerator % 3 === 0;
  const beatTicks = PPQ * 4 / denominator * (compound ? 3 : 1);
  const measureTicks = barTicks(project);
  const clicks: Click[] = [];
  const tempo = new TempoMap(project);

  for (let tick = 0; tick < songTicks(project); tick += beatTicks) {
    clicks.push({
      time: tempo.secondsAt(tick),
      accent: tick % measureTicks === 0
    });
  }

  return clicks;
}

// Keep loops exactly the length of the written arrangement. Delayed repetitions
// that would extend across the boundary are clipped only in the playback plan.
export function clipLoop(plan: PlaybackPlan, duration: number): PlaybackPlan {
  const events: Event[] = [];
  const active = new Set<string>();

  for (const event of plan.events) {
    const identity = `${event.lane}:${event.key}`;

    if (event.on) {
      if (event.time >= duration)
        continue;

      active.add(identity);
      events.push({ ...event });
    } else if (active.delete(identity)) {
      events.push({ ...event, time: Math.min(event.time, duration) });
    }
  }

  events.sort((left, right) => left.time - right.time || Number(left.on) - Number(right.on));

  return { ...plan, events, end: duration };
}

// Cursor state lives only in the engine, not in the project or the editors.
export class RepeatingCursor<Item extends { time: number }> {
  private index = 0;
  private cycle = 0;

  constructor(private items: readonly Item[], private duration: number, private loop: boolean) { }

  peek(): { item: Item; time: number } | null {
    if (!this.items.length || (!this.loop && this.index >= this.items.length))
      return null;

    const item = this.items[this.index];

    return { item, time: this.cycle * this.duration + item.time };
  }

  advance() {
    this.index++;

    if (this.loop && this.index === this.items.length) {
      this.index = 0;
      this.cycle++;
    }
  }
}

export type EventCursor = RepeatingCursor<Event>;

export interface PlaybackWindow {
  start: number;
  end: number;
  loopStart: number;
  loop: boolean;
}

export function playbackWindow(project: Project, options: TransportOptions, planEnd: number): PlaybackWindow {
  const tempo = new TempoMap(project);
  const totalTicks = songTicks(project);

  const loopEnd = clamp(options.loopEnd ?? totalTicks, 1, totalTicks);
  const loopStart = clamp(options.loopStart ?? 0, 0, loopEnd - 1);
  const requested = clamp(options.startTick ?? 0, 0, totalTicks);

  const startTick = options.loop
    ? requested >= loopStart && requested < loopEnd ? requested : loopStart
    : requested >= totalTicks ? 0 : requested;

  return {
    start: tempo.secondsAt(startTick),
    end: options.loop ? tempo.secondsAt(loopEnd) : planEnd,
    loopStart: tempo.secondsAt(loopStart),
    loop: options.loop
  };
}

// Retrigger notes that cross a seek boundary, and release them at the window end.
// This also gives a loop a clean boundary even when layered voices are delayed.
export function windowEvents(events: readonly Event[], start: number, end: number): Event[] {
  const active = new Map<string, Event>();
  const result: Event[] = [];
  let initialized = false;

  function includeHeldNotes() {
    for (const event of active.values())
      result.push({ ...event, time: 0 });

    initialized = true;
  }

  for (const event of events) {
    if (event.time >= end)
      break;

    const identity = `${event.lane}:${event.key}`;

    if (!initialized && event.time >= start && !(event.time === start && !event.on))
      includeHeldNotes();

    if (event.on)
      active.set(identity, event);
    else
      active.delete(identity);

    if (event.time >= start && initialized)
      result.push({ ...event, time: event.time - start });
  }

  if (!initialized)
    includeHeldNotes();

  for (const event of active.values())
    result.push({ ...event, time: end - start, on: false, velocity: 0 });

  return result.sort((left, right) => left.time - right.time || Number(left.on) - Number(right.on));
}

export function windowClicks(clicks: readonly Click[], start: number, end: number): Click[] {
  return clicks.filter(click => click.time >= start && click.time < end)
    .map(click => ({ ...click, time: click.time - start }));
}

// The first pass may begin midway through a loop. Later passes repeat the whole region.
export class WindowCursor<Item extends { time: number }> {
  private first: RepeatingCursor<Item>;
  private repeated: RepeatingCursor<Item>;

  constructor(first: readonly Item[], repeated: readonly Item[], private window: PlaybackWindow) {
    this.first = new RepeatingCursor(first, window.end - window.start, false);
    this.repeated = new RepeatingCursor(repeated, window.end - window.loopStart, window.loop);
  }

  peek(): { item: Item; time: number } | null {
    const first = this.first.peek();

    if (first || !this.window.loop)
      return first;

    const next = this.repeated.peek();

    return next && { item: next.item, time: next.time + this.window.end - this.window.start };
  }

  advance() {
    if (this.first.peek())
      this.first.advance();
    else
      this.repeated.advance();
  }
}

export function positionAtElapsed(window: PlaybackWindow, elapsed: number): number {
  const position = window.start + Math.max(0, elapsed);

  if (!window.loop || position < window.end)
    return Math.min(position, window.end);

  return window.loopStart + (position - window.end) % (window.end - window.loopStart);
}
