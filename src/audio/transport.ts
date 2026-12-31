import { barBoundaries, measureAt, songTicks, clamp, type Project, PPQ } from '../core/project';
import { eventOrder, type Event, type PlaybackPlan } from './plan';
import { TempoMap } from '../core/tempo';

export interface TransportOptions {
  // Temporary editor listening mode. Recording and export never set this.
  normalSoundFont?: boolean;
  playbackSound?: import('./soundfont-comparison').PlaybackSound;
  voiceTake?: import('./voice').VoiceTake;
  loop: boolean;
  metronome: boolean;
  startTick?: number;
  loopStart?: number;
  loopEnd?: number;
  tailSeconds?: number;
  allowSilence?: boolean;
  // Only Realistic mode uses these options; ordinary playback and exports
  // always close the audition channel and begin without a count-in.
  keepPerformance?: boolean;
  editVelocities?: boolean;
  countIn?: boolean;
  signal?: AbortSignal;
}

export interface Click {
  time: number;
  accent: boolean;
}

export function songSeconds(project: Project): number {
  return new TempoMap(project).duration;
}

// One bar at the tempo in effect at the recording marker. Compound meters
// use dotted-quarter beats, matching the normal metronome.
export function countInClicks(project: Project, marker: number): { duration: number; clicks: Click[] } {
  const [numerator, denominator] = measureAt(project, marker).meter;
  const compound = denominator === 8 && numerator >= 6 && numerator % 3 === 0;
  const count = compound ? numerator / 3 : numerator;
  const beatTicks = PPQ * 4 / denominator * (compound ? 3 : 1);
  const tempo = new TempoMap(project);
  const bpm = tempo.points.filter(point => point.tick <= marker).at(-1)?.bpm ?? project.bpm;
  const beatSeconds = beatTicks / PPQ * 60 / bpm;

  return {
    duration: count * beatSeconds,
    clicks: Array.from({ length: count }, (_, index) => ({ time: index * beatSeconds, accent: index === 0 }))
  };
}

export function buildClicks(project: Project): Click[] {
  const clicks: Click[] = [];
  const tempo = new TempoMap(project);
  const boundaries = barBoundaries(project, project.bars);
  const changes = project.meterChanges ?? [];
  let meter = project.timeSignature;
  let index = 0;

  for (let bar = 0; bar < project.bars; bar++) {
    if (changes[index]?.bar === bar)
      meter = changes[index++].timeSignature;

    const [numerator, denominator] = meter;
    const compound = denominator === 8 && numerator >= 6 && numerator % 3 === 0;
    const beat = PPQ * 4 / denominator * (compound ? 3 : 1);
    const start = boundaries[bar];

    for (let tick = start; tick < boundaries[bar + 1]; tick += beat)
      clicks.push({ time: tempo.secondsAt(tick), accent: tick === start });
  }

  return clicks;
}

// Keep loops exactly the length of the written arrangement. Delayed repetitions
// that would extend across the boundary are clipped only in the playback plan.
export function clipLoop(plan: PlaybackPlan, duration: number): PlaybackPlan {
  const events: Event[] = [];
  const active = new Set<string>();

  for (const event of plan.events) {
    if (event.control) {
      if (event.time < duration)
        events.push({ ...event });
      continue;
    }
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

  events.sort((left, right) => left.time - right.time || eventOrder(left) - eventOrder(right));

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
  const controllers = new Map<string, Event>();
  const result: Event[] = [];
  let initialized = false;

  // A retrigger or loop crop has a different lift. Never reuse timing
  // measured for the complete stroke on either kind of partial gate.
  function windowed(event:Event, time:number, held=false):Event {
    const s=event.stroke;
    if(s?.supportDelay48 && (held || event.time+s.duration>end+1e-8))
      return {...event,time,stroke:{...s,supportDelay48:undefined}};
    return {...event,time};
  }
  function includeHeldNotes() {
    for (const event of controllers.values())
      result.push({ ...event, time: 0 });
    for (const event of active.values())
      result.push(windowed(event,0,true));

    initialized = true;
  }

  for (const event of events) {
    if (event.time >= end)
      break;

    if (event.control) {
      if (event.time < start) {
        controllers.set(`${event.lane}:${event.control.parameter}`, event);
      } else {
        if (!initialized)
          includeHeldNotes();
        result.push({ ...event, time: event.time - start });
      }
      continue;
    }

    const identity = `${event.lane}:${event.key}`;

    if (!initialized && event.time >= start && !(event.time === start && !event.on))
      includeHeldNotes();

    if (event.on)
      active.set(identity, event);
    else
      active.delete(identity);

    if (event.time >= start && initialized)
      result.push(windowed(event,event.time-start));
  }

  if (!initialized)
    includeHeldNotes();

  for (const event of active.values())
    result.push({ ...event, time: end - start, on: false, velocity: 0 });

  return result.sort((left, right) => left.time - right.time || eventOrder(left) - eventOrder(right));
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


// A suspended main thread can leave several notes and controller events in the
// past. Replaying all of them at the current clock time creates an audible
// burst and additional worklet load. Chase only the final controller values,
// note-offs, and notes that are still held at the recovery point. The cursor
// retains future events and MIDI exports never use this live-only recovery.
export function catchUpMissedEvents(
  cursor: WindowCursor<Event>, startTime: number, now: number, tolerance = .075
): { events: Event[]; skipped: number } {
  const controls = new Map<string, Event>();
  const offs = new Map<string, Event>();
  const held = new Map<string, Event>();
  let skipped = 0;
  let next = cursor.peek();
  while (next && startTime + next.time < now - tolerance) {
    const event = next.item;
    if (event.control) {
      controls.set(`${event.lane}:${event.control.parameter}`, event);
    } else {
      const identity = `${event.lane}:${event.key}`;
      if (event.on) {
        held.set(identity, event);
      } else {
        held.delete(identity);
        offs.set(identity, event);
      }
    }
    skipped++;
    cursor.advance();
    next = cursor.peek();
  }
  return {
    // Note-offs first, then current controllers, then still-sounding note-ons.
    events: [...offs.values(), ...controls.values(), ...held.values()],
    skipped
  };
}
