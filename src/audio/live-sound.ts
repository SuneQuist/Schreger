import { normalSettings, bareSettings } from './soundfont-comparison';
import { sectionsForTrack } from '../core/arrangement';
import { barBoundaries, barTicks, songTicks, type ArrangementSection, type Project, type SoundSettings, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { timingAllowed } from '../core/string-timing';
import { attackVelocity, type Event, type Lane, type PlaybackPlan } from './plan';
import { positionAtElapsed, type PlaybackWindow } from './transport';

interface SourceSound {
  track: Track;
  sections: Map<string, ArrangementSection>;
}

interface SoundWindow {
  id: string;
  start: number;
}

// Undo can restore the same physical controls in a different field order.
type Controls = Record<string, unknown>;
function sameControls(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k =>
    Object.hasOwn(b, k) && sameControls((a as Controls)[k], (b as Controls)[k]));
}

// A late attack keeps its original lift, leaving less time for the measured
// return. Strip only this launch, never mutate the cursor or the shared plan.
// The monitor remaps lane indices, so both dispatchers pass the lane itself.
export function liveEvent(event: Event, lane: Lane, live: LiveSoundState | undefined,
  window: PlaybackWindow, onTimeElapsed?: number): Event {
  const stroke = event.stroke;
  if (!event.on || !stroke?.supportDelay48) return event;
  if (onTimeElapsed !== undefined && live?.acceptsTiming(lane, event, positionAtElapsed(window, onTimeElapsed)))
    return event;
  return { ...event, stroke: { ...stroke, supportDelay48: undefined } };
}

// The note plan is immutable while playing. Sound edits have their own live
// state so a shared channel can keep a held note while its section changes.
// Resolving against the audio clock also prevents an edit to a future section
// from changing the section currently using that same channel.
export class LiveSoundState {
  private sources = new Map<string, SourceSound>();
  private previews = new Map<string, { sound: SoundSettings; sectionId?: string }>();
  private windows = new WeakMap<Lane, SoundWindow[]>();
  private resolved = new WeakMap<Lane, { sound: SoundSettings; track: Track }>();
  private boundaries: number[];
  private meter: number;
  private ticks: number;
  private bars: number[];

  // Approved timing starts with no room or inserts. Follow reversible live
  // changes here as well as sound previews and the plan's editable cells.
  private readonly initialMaster: number;
  master: number;
  space = false;
  masterInsert = false;
  readonly trackInserts = new Set<string>();
  private approved = new Map<string, {
    sound: SoundSettings;
    articulation: Track['articulation'];
    velocities: { cell: { value: number }; initial: number }[];
  }>();

  constructor(project: Project, plan: PlaybackPlan, private normal = false, private bare = false) {
    this.initialMaster = this.master = project.masterVolume;
    this.meter = barTicks(project);
    this.ticks = songTicks(project);
    this.bars = barBoundaries(project, project.bars);
    const tempo = new TempoMap(project);
    for (const track of project.tracks) {
      this.sync(track);
      if (track.stringTiming && timingAllowed(project, track)) {
        // Keep a small independent snapshot, even for an in-place edit to
        // a nested control. Velocity cells can affect neighbouring attacks.
        const cells = plan.attacks?.get(track.id);
        this.approved.set(track.id, {
          sound: structuredClone(track.sound), articulation: structuredClone(track.articulation),
          velocities: cells ? Array.from(cells.values(), cell => ({ cell, initial: cell.value })) : []
        });
      }
    }

    const boundaries = new Set<number>();
    for (const lane of plan.lanes) {
      const source = this.sources.get(lane.sourceTrackId ?? lane.track.id);
      const ids = lane.sectionIds?.length ? new Set(lane.sectionIds) : undefined;
      const windows = [...source?.sections.values() ?? []]
        .filter(section => !ids || ids.has(section.id))
        .map(section => ({ id: section.id, start: tempo.secondsAt(section.start) }))
        .sort((left, right) => left.start - right.start);
      this.windows.set(lane, windows);
      for (const window of windows)
        boundaries.add(window.start);
    }
    this.boundaries = [...boundaries].sort((left, right) => left - right);
  }

  acceptsTiming(lane: Lane, event: Event, position: number): boolean {
    const id = lane.sourceTrackId ?? lane.track.id;
    const fit = this.approved.get(id);
    return !!fit && this.master === this.initialMaster && !this.space && !this.masterInsert && !this.trackInserts.has(id) &&
      attackVelocity(event) === event.stroke?.supportVelocity &&
      sameControls(fit.articulation, event.stroke?.settings) &&
      sameControls(fit.sound, this.trackAt(lane, position).sound) &&
      fit.velocities.every(({ cell, initial }) => cell.value === initial);
  }

  sync(track: Track): void {
    this.sources.set(track.id, { track, sections: new Map(sectionsForTrack(track, this.meter,
      this.ticks, this.bars).map(section => [section.id, section])) });
    this.previews.delete(track.id);
  }

  preview(trackId: string, sound: SoundSettings, sectionId?: string): void {
    this.previews.set(trackId, { sound, sectionId });
  }

  trackAt(lane: Lane, position: number): Track {
    const trackId = lane.sourceTrackId ?? lane.track.id;
    const source = this.sources.get(trackId);
    if (!source)
      return lane.track;

    const windows = this.windows.get(lane) ?? [];
    let low = 0;
    let high = windows.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (windows[middle].start <= position)
        low = middle + 1;
      else
        high = middle;
    }
    // In a rest, leave release tails on the preceding section's settings.
    // Before the first note, configure the section that is about to sound.
    const section = source.sections.get(windows[Math.max(0, low - 1)]?.id);
    const preview = this.previews.get(trackId);
    const targeted = preview && (preview.sectionId ? preview.sectionId === section?.id : !section?.sound);
    const sound = targeted ? preview.sound : section?.sound ?? source.track.sound;
    const previous = this.resolved.get(lane);
    if (previous?.sound === sound)
      return previous.track;

    // Changing voice count or timing needs a new note plan. The UI locks those
    // controls during playback; retaining the leased repetition also protects
    // previews and history from reallocating or retuning another voice.
    const track = sound === lane.track.sound ? lane.track : {
      ...lane.track, sound: { ...(this.bare ? bareSettings(sound) : this.normal ? normalSettings(sound) : sound), repetition: lane.track.sound.repetition }
    };
    this.resolved.set(lane, { sound, track });
    return track;
  }

  nextBoundaryDelay(window: PlaybackWindow, elapsed: number): number | undefined {
    if (elapsed < 0)
      return -elapsed;
    const position = positionAtElapsed(window, elapsed);
    let low = 0;
    let high = this.boundaries.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.boundaries[middle] <= position + 1e-8)
        low = middle + 1;
      else
        high = middle;
    }
    const next = this.boundaries[low];
    if (next !== undefined && next < window.end)
      return next - position;
    if (window.loop)
      return Math.max(0, window.end - position);
    return undefined;
  }
}
