import { MAX_VOLUME } from '../core/mix';
import { alternateTrack, chooseAlternate } from './variation';
import { sampledAutomation, hasAutomation, wheelFromPitch, MAX_AUTOMATION_EVENTS, type AutomationPoint } from '../core/automation';
import { audibleTracks, songTicks, clamp, type Project, type Track } from '../core/project';
import { TempoMap } from '../core/tempo';
import { renderTrackSections } from '../core/arrangement-render';

export type ListeningMode = 'track' | 'ghosts' | 'all';

// Audition is a playback-only snapshot; never write these flags back to a
// saved project or use the snapshot for MIDI, MusicXML or WAV export.
export function listeningProject(project: Project, mode: ListeningMode, selectedId: string, ghosts: ReadonlySet<string>): Project {
  if (mode === 'all')
    return project;

  return {
    ...project,
    tracks: project.tracks.map(track => ({
      ...track,
      muted: track.id !== selectedId && !(mode === 'ghosts' && ghosts.has(track.id)),
      solo: false
    }))
  };
}

export interface Lane {
  track: Track;
  sourceTrackId?: string;
  sectionIds?: string[];
  soundOverride?: boolean;
  voice: number;
  lane: number;
}

export interface Event {
  time: number;
  lane: number;
  key: number;
  velocity: number;
  on: boolean;
  control?: AutomationPoint;
}

export interface PlaybackPlan {
  lanes: Lane[];
  events: Event[];
  end: number;
}

// Stable per-note/per-voice random number, unaffected by unrelated edits.
export function random01(seed: number, id: string, voice: number): number {
  let hash = (seed ^ Math.imul(voice + 1, 0x9e3779b9)) >>> 0;

  for (let index = 0; index < id.length; index++)
    hash = Math.imul(hash ^ id.charCodeAt(index), 16777619) >>> 0;

  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;

  return (hash >>> 0) / 4294967296;
}

export function buildPlan(project: Project): PlaybackPlan {
  const lanes: Lane[] = [];
  const events: Event[] = [];
  const tempo = new TempoMap(project);

  let end = tempo.duration;

  for (const source of audibleTracks(project)) {
    const runs = renderTrackSections(source);
    // Runs can coalesce disjoint sections. Assign takes in arrangement order,
    // before distributing events to runs, repetition voices and overlap lanes.
    const alternates = new Set<Track['notes'][number]>();
    if (source.variation) {
      const next = new Set<number>();
      const ordered = runs.flatMap(run => run.track.notes).sort((a, b) => a.start - b.start);
      for (const note of ordered)
        if (chooseAlternate(source, note.key, note.velocity, next)) alternates.add(note);
    }
    for (const run of runs) {
      const track = run.track;
      if (!track.notes.length)
        continue;

      const repetition = track.sound.repetition;
      const alternate = alternateTrack(track);

      for (let voice = 0; voice < repetition.voices; voice++) {
        // A lane can host different pitches, but not overlapping instances of the same pitch.
        const available: {
          index: number;
          alternate: boolean;
          keyEnd: Map<number, number>;
        }[] = [];
        // A zero-velocity note remains editable, but must never trigger the synth.
        const notes = track.notes.filter(note => note.velocity > 0).map(note => {
          const spread = voice === 0
            ? 0
            : repetition.random
              ? random01(project.seed, note.id, voice) * repetition.offsetMs
              : repetition.offsetMs * voice / Math.max(1, repetition.voices - 1);

          const start = tempo.secondsAt(note.start) + spread / 1000;
          const finish = tempo.secondsAt(note.start + note.duration) + spread / 1000;

          return { note, start, finish };
        })
          .sort((left, right) => left.start - right.start || left.note.id.localeCompare(right.note.id));

        for (const { note, start, finish } of notes) {
          const useAlternate = alternates.has(note);
          let lane = available.find(candidate => candidate.alternate === useAlternate && (candidate.keyEnd.get(note.key) ?? -1) <= start + 1e-9);

          if (!lane) {
            if (lanes.length >= 256)
              throw Error('Too many configured playback channels (limit 256). Reduce distinct section settings, layering or overlapping notes.');

            lane = { index: lanes.length, alternate: useAlternate, keyEnd: new Map() };

            lanes.push({ track: useAlternate ? alternate : track, sourceTrackId: source.id, sectionIds: run.sectionIds,
              soundOverride: run.soundOverride, voice, lane: available.length });
            available.push(lane);
          }

          lane.keyEnd.set(note.key, finish);
          if (events.length + 2 > MAX_AUTOMATION_EVENTS)
            throw Error('Playback event limit exceeded. Reduce repeated source placements or layering.');
          events.push({
            time: start,
            lane: lane.index,
            key: note.key,
            velocity: note.velocity,
            on: true
          }, {
            time: finish,
            lane: lane.index,
            key: note.key,
            velocity: 0,
            on: false
          });

          end = Math.max(end, finish);
        }
      }
    }
  }

  // Compile one automation timeline per instrument, then replicate it over
  // its leased overlap/repetition channels. No extra synth voices are needed.
  const controls = new Map<string, AutomationPoint[]>();
  for (const [index, lane] of lanes.entries()) {
    let points = controls.get(lane.track.id);
    if (!points) {
      points = sampledAutomation(lane.track, tempo, songTicks(project));
      controls.set(lane.track.id, points);
    }
    if (events.length + points.length > MAX_AUTOMATION_EVENTS)
      throw Error('Playback event limit exceeded. Reduce automation density or layering.');
    for (const control of points)
      events.push({ time: tempo.secondsAt(control.tick), lane: index, key: 0, velocity: 0, on: false, control });
  }

  // At equal timestamps, note-off precedes control changes and note-on.
  events.sort((left, right) =>
    left.time - right.time ||
    eventOrder(left) - eventOrder(right) ||
    left.lane - right.lane ||
    left.key - right.key
  );

  if (lanes.length > 256)
    throw Error('Too many configured playback channels (limit 256). Reduce distinct section settings, layering or overlapping notes.');

  if (events.length > 640000)
    throw Error('Playback event limit exceeded.');

  return { lanes, events, end };
}

export function eventOrder(event: Event): number {
  return event.control ? 1 : event.on ? 2 : 0;
}

export function voiceSettings(track: Track, voice: number) {
  const sound = track.sound;
  const voiceCount = sound.repetition.voices;

  const spread = voiceCount > 1 ? voice / (voiceCount - 1) * 2 - 1 : 0;

  return {
    volume: clamp(sound.volume / Math.sqrt(voiceCount), 0, MAX_VOLUME),
    pan: clamp(sound.pan + spread * 12, -100, 100),
    pitch: clamp(sound.pitch + (track.instrument.isDrum ? 0 : spread * .055), -12, 12)
  };
}

// Use one absolute pitch-wheel path for pitched instruments. A zero value
// explicitly returns the wheel to its center; it is not an incremental tune.
// Automation owns the wheel while a lane is playing, so knob edits cannot
// overwrite scheduled bends. Preserve the small repetition detune separately.
export function channelPitch(track: Track, voice: number, preview = false) {
  const pitch = preview ? track.sound.pitch : voiceSettings(track, voice).pitch;
  if (!preview && hasAutomation(track, 'pitch'))
    return { fineTune: (pitch - track.sound.pitch) * 100, wheel: null };

  // Drum presets may not respond to the default pitch-wheel modulator.
  // Retain the existing direct tuning path for percussion.
  if (track.instrument.isDrum)
    return { fineTune: pitch * 100, wheel: 8192 };

  return { fineTune: 0, wheel: wheelFromPitch(pitch) };
}
