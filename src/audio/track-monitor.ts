import type { SoundSettings, Track } from '../core/project';
import type { Event, Lane, PlaybackPlan } from './plan';
import { liveEvent, type LiveSoundState } from './live-sound';
import { catchUpMissedEvents, positionAtElapsed, windowEvents, WindowCursor, type PlaybackWindow } from './transport';

export interface MonitorPlaybackSource {
  plan: PlaybackPlan;
  window: PlaybackWindow;
  start: number;
  liveSound?: LiveSoundState;
}

// The monitor has a separate synthesizer so shared effects and channel output
// rollover cannot introduce another instrument's sound into its analyzer.
export interface MonitorDriver {
  now(): number;
  acquire(count: number): Promise<number[]>;
  release(channels: number[], fence: number): void;
  configure(channel: number, track: Track, voice: number, preview?: boolean): void;
  applySound(channel: number, track: Track, voice: number, preview?: boolean): void;
  send(channel: number, event: Event, time: number): void;
  silence(channel: number, fence: number): void;
}

interface MonitorPlayback {
  channels: number[];
  lanes: Lane[];
  cursor: WindowCursor<Event>;
  start: number;
  window: PlaybackWindow;
  appliedSound: SoundSettings[];
  lastSent: number;
}

export function isolateTrack(plan: PlaybackPlan, trackId: string): PlaybackPlan {
  const lanes: Lane[] = [];
  const mapping = new Map<number, number>();

  plan.lanes.forEach((lane, index) => {
    if ((lane.sourceTrackId ?? lane.track.id) !== trackId)
      return;

    mapping.set(index, lanes.length);
    lanes.push(lane);
  });

  const events: Event[] = [];

  for (const event of plan.events) {
    const lane = mapping.get(event.lane);

    if (lane !== undefined)
      events.push({ ...event, lane });
  }

  return { lanes, events, end: plan.end };
}

export function monitorWindow(source: MonitorPlaybackSource, now: number) {
  // When opened during playback, join the same audio clock. A short lead time
  // lets the new worklet receive its messages before the first note sounds.
  const start = Math.max(source.start, now + .03);
  const position = positionAtElapsed(source.window, start - source.start);
  const window = { ...source.window, start: position };

  return { start, window };
}

export class TrackMonitor {
  private playback: MonitorPlayback | undefined;
  private source: MonitorPlaybackSource | undefined;
  private previewTrack: Track | undefined;
  private sound: SoundSettings | undefined;
  private sectionId: string | undefined;
  private generation = 0;
  private closed = false;
  private queue = Promise.resolve();

  constructor(
    readonly trackId: string,
    private driver: MonitorDriver,
    private onError: (error: unknown) => void
  ) { }

  private withSound(track: Track, preview = false, lane?: Lane): Track {
    const targeted = this.sectionId ? lane?.sectionIds?.includes(this.sectionId) : !lane?.soundOverride;
    if (!this.sound || !preview && !targeted)
      return track;

    const sound = preview
      ? this.sound
      : { ...this.sound, repetition: track.sound.repetition };

    return { ...track, sound };
  }

  setSound(sound: SoundSettings, sectionId?: string) {
    this.sound = sound;
    this.sectionId = sectionId;

    this.refreshSound();

    if (this.previewTrack)
      this.driver.applySound(0, this.withSound(this.previewTrack, true), 0, true);
  }

  refreshSound(): void {
    const playback = this.playback;
    if (!playback || this.closed)
      return;
    const position = positionAtElapsed(playback.window, this.driver.now() - playback.start);
    playback.lanes.forEach((lane, index) => {
      const track = this.source?.liveSound?.trackAt(lane, position) ?? this.withSound(lane.track, false, lane);
      if (playback.appliedSound[index] === track.sound)
        return;
      this.driver.applySound(playback.channels[index], track, lane.voice);
      playback.appliedSound[index] = track.sound;
    });
  }

  follow(source: MonitorPlaybackSource | undefined): Promise<void> {
    if (this.closed || this.source === source)
      return this.queue;

    this.stopPlayback();
    this.source = source;

    if (!source)
      return this.queue;

    const generation = this.generation;
    const cancelled = () => this.closed || generation !== this.generation;

    // Serialize channel allocation across rapid seeks, stops and restarts.
    this.queue = this.queue.then(async () => {
      if (cancelled())
        return;

      const plan = isolateTrack(source.plan, this.trackId);

      if (!plan.lanes.length)
        return;

      const channels = await this.driver.acquire(plan.lanes.length);

      if (cancelled()) {
        if (!this.closed)
          this.driver.release(channels, this.driver.now());

        return;
      }

      try {
        const { start, window } = monitorWindow(source, this.driver.now());

        if (!window.loop && window.start >= window.end) {
          this.driver.release(channels, this.driver.now());
          return;
        }

        const first = windowEvents(plan.events, window.start, window.end);
        const repeated = window.loop ? windowEvents(plan.events, window.loopStart, window.end) : [];

        if (!first.length && !repeated.length) {
          this.driver.release(channels, this.driver.now());
          return;
        }

        const appliedSound: SoundSettings[] = [];
        plan.lanes.forEach((lane, index) => {
          const track = source.liveSound?.trackAt(lane, window.start) ?? this.withSound(lane.track, false, lane);
          this.driver.configure(channels[index], track, lane.voice);
          appliedSound.push(track.sound);
        });

        this.playback = {
          channels,
          lanes: plan.lanes,
          cursor: new WindowCursor(first, repeated, window),
          start,
          window,
          appliedSound,
          lastSent: start
        };

        this.pump(this.driver.now() + .12);
      } catch (error) {
        // A failing analyzer must not interrupt normal song playback.
        this.driver.release(channels, this.driver.now());
        throw error;
      }
    }).catch(error => {
      if (!cancelled())
        this.onError(error);
    });

    return this.queue;
  }

  pump(horizon: number) {
    const playback = this.playback;

    if (!playback || this.closed)
      return;

    try {
      const now = this.driver.now();
      // Engine refreshes isolated channels on sound edits and section
      // boundaries; doing it again per 30 ms audio pump wastes a second
      // full lane scan, especially on layered/repeated passages.
      let next = playback.cursor.peek();
      if (next && now - (playback.start + next.time) > .075) {
        const caught = catchUpMissedEvents(playback.cursor, playback.start, now);
        for (const event of caught.events)
          this.driver.send(playback.channels[event.lane],
            liveEvent(event, playback.lanes[event.lane], this.source?.liveSound, playback.window), now);
        if (caught.events.length)
          playback.lastSent = Math.max(playback.lastSent, now);
        next = playback.cursor.peek();
      }

      while (next && playback.start + next.time <= horizon) {
        const event = next.item;
        const scheduled = playback.start + next.time;
        const time = Math.max(now, scheduled);
        const clock = event.on && event.stroke?.supportDelay48 ? this.driver.now() : now;
        this.driver.send(playback.channels[event.lane], liveEvent(event, playback.lanes[event.lane],
          this.source?.liveSound, playback.window, clock > scheduled + 1e-8 ? undefined : next.time), time);
        playback.lastSent = Math.max(playback.lastSent, time);
        playback.cursor.advance();
        next = playback.cursor.peek();
      }
    } catch (error) {
      this.onError(error);
    }
  }

  preview(track: Track, key: number, velocity: number, touch?: Event['touch'], stroke?: Event['stroke']) {
    if (this.closed || track.id !== this.trackId)
      return;

    if (stroke?.from === undefined || !this.previewTrack) {
      this.stopPreview();
      if (velocity <= 0) return;
      this.previewTrack = track;
      this.driver.configure(0, this.withSound(track, true), 0, true);
    }
    this.driver.send(0, { lane: 0, key, velocity, ...(stroke && { stroke }), ...(touch && { touch: { ...touch, velocity: 0 } }), on: true, time: 0 }, this.driver.now());
  }

  releasePreview(key: number) {
    if (this.previewTrack)
      this.driver.send(0, { lane: 0, key, velocity: 0, on: false, time: 0 }, this.driver.now());
  }

  stopPreview() {
    if (!this.previewTrack)
      return;

    this.previewTrack = undefined;
    this.driver.silence(0, this.driver.now());
  }

  private stopPlayback() {
    this.generation++;
    this.stopPreview();

    const playback = this.playback;
    this.playback = undefined;

    if (!playback)
      return;

    const fence = Math.max(this.driver.now(), playback.lastSent) + .025;

    for (const channel of playback.channels)
      this.driver.silence(channel, fence);

    this.driver.release(playback.channels, fence + .025);
  }

  close() {
    if (this.closed)
      return;

    this.closed = true;
    this.source = undefined;
    this.stopPlayback();
  }
}
