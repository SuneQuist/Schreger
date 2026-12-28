import { DEFAULT_ARTICULATION, type ArticulationSettings } from '../core/articulation';
import { appendCompanions, type SamplePartner } from './companion';
import { strokeFor, type Stroke } from './articulation';
import { stringLayout } from './string-layout';
import type { Note } from '../core/project';
import { random01, performanceFor, blendAttenuation, type Touch } from './feel';
export { random01 } from './feel';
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
    ...(project.audioTracks ? { audioTracks: [] } : {}),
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

// Source references survive time-window copies, repeated placements and
// monitor isolation. Only the transport owns these mutable velocity cells.
interface Attack { value: number }

export interface Event {
  attack?: Attack;
  touch?: Touch;
  stroke?: Stroke;
  companion?: SamplePartner;
  fade?: { threshold: number; width: number; alternate: boolean };
  minVelocity?: number;
  maxVelocity?: number;
  time: number;
  lane: number;
  key: number;
  velocity: number;
  on: boolean;
  control?: AutomationPoint;
}

export function attackVelocity(event: Event) {
  const velocity = event.attack?.value ?? event.velocity;
  if (!velocity || velocity < (event.minVelocity ?? 1) || velocity > (event.maxVelocity ?? 127)) return 0;
  if (event.fade && !Number.isFinite(attackAttenuation(event))) return 0;
  // Keep the intended preset split, silence and hard accents intact.
  return event.touch ? clamp(velocity + event.touch.velocity, 1, 127) : velocity;
}

export function attackAttenuation(event: Event) {
  const f = event.fade;
  return f ? blendAttenuation(event.attack?.value ?? event.velocity, f.threshold, f.width, f.alternate) : 0;
}

export interface PlaybackPlan {
  articulations?: Map<string, ArticulationSettings>;
  attacks?: Map<string, Map<string, Attack>>;
  lanes: Lane[];
  events: Event[];
  end: number;
}

export function buildPlan(project: Project, editable = false): PlaybackPlan {
  const attacks = editable ? new Map<string, Map<string, Attack>>() : undefined;
  const lanes: Lane[] = [];
  const events: Event[] = [];
  const tempo = new TempoMap(project);
  const articulations = new Map<string, ArticulationSettings>();
  const controls = new Map<string, AutomationPoint[]>();

  let end = tempo.duration;

  const audioSolo = project.audioTracks?.some(track => track.solo && !track.muted);
  for (const source of audibleTracks(project)) {
    if (audioSolo && !source.solo) continue;
    const runs = renderTrackSections(source);
    const articulated = !source.instrument.isDrum && (source.articulation?.physical?.enabled ||
      source.notes.some(note => note.actions || (note.articulation && note.articulation !== 'normal')));
    // Keep an editable settings cell, separate from immutable project history.
    // Time windows, monitor isolation and loop cursors share the same cell.
    const settings = { ...(source.articulation ?? DEFAULT_ARTICULATION) };
    const positions = articulated ? stringLayout(source, runs.flatMap(r => r.track.notes), tempo) : undefined;
    if (positions) articulations.set(source.id, settings);
    const timings = new Map<Note, { start: number; offs: Event[] }[]>();
    const cells = new Map<string, Attack>();
    if (attacks) {
      attacks.set(source.id, cells);
      for (const note of source.notes) cells.set(note.id, { value: note.velocity });
    }
    const fade = source.variation?.mode === 'velocity' ? source.variation.fade ?? 0 : 0;
    const split = (editable || fade) && source.variation?.mode === 'velocity' ? source.variation.threshold : 0;
    // Runs can coalesce disjoint sections. Assign takes in arrangement order,
    // before distributing events to runs, repetition voices and overlap lanes.
    const alternates = new Set<Track['notes'][number]>();
    if (source.variation && !split) {
      const next = new Set<number>();
      const ordered = runs.flatMap(run => run.track.notes).sort((a, b) => a.start - b.start);
      for (const note of ordered)
        if (chooseAlternate(source, note.key, note.velocity, next)) alternates.add(note);
    }
    for (const run of runs) {
      const track = run.track;
      if (!track.notes.length)
        continue;

      const points = sampledAutomation(track, tempo, songTicks(project));
      controls.set(track.id, points);
      // Keep attacks on their intended side of MIDI controller changes.
      const boundaries = source.feel?.timing ? points.map(point => tempo.secondsAt(point.tick)) : [];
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
        const notes = track.notes.filter(note => editable || note.velocity > 0).map(note => {
          const spread = voice === 0
            ? 0
            : repetition.random
              ? random01(project.seed, note.id, voice) * repetition.offsetMs
              : repetition.offsetMs * voice / Math.max(1, repetition.voices - 1);

          const onset = tempo.secondsAt(note.start);
          const endTime = tempo.secondsAt(note.start + note.duration);
          const touch = source.feel && performanceFor(source.feel, project.seed,
            source.id + '/' + note.id + '/' + note.start, voice);
          // Shift both edges together. Protect tick zero and very short notes.
          const limit = Math.min(onset, (endTime - onset) * .25);
          const base = onset + spread / 1000;
          let start = base + clamp((touch?.timing ?? 0) / 1000, -limit, limit);
          if (boundaries.length && start !== base) {
            let lo = 0, hi = boundaries.length;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (boundaries[mid] <= base) lo = mid + 1;
              else hi = mid;
            }
            if (lo) start = Math.max(start, boundaries[lo - 1]);
            if (lo < boundaries.length) start = Math.min(start, Math.max(base, boundaries[lo] - 1e-6));
          }
          const finish = endTime + spread / 1000 + (start - base);

          return { note, start, finish, touch };
        })
          .sort((left, right) => left.start - right.start || left.note.id.localeCompare(right.note.id));

        for (const { note, start, finish, touch } of notes) {
          const position = positions?.get(note);
          const stroke = position && strokeFor(source, note, voice, position, settings, project.seed, finish - start, tempo);
          const offs: Event[] = [];
          if (position) {
            const voices = timings.get(note) ?? [];
            voices[voice] = { start, offs };
            timings.set(note, voices);
          }
          // A live edit can cross a velocity split. Prepare both channels
          // so switching presets never interrupts a different held pitch.
          for (let side = 0; side < (split ? 2 : 1); side++) {
            const useAlternate = split ? side === 1 : alternates.has(note);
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
              ...(editable && { attack: cells.get(note.id) }),
              ...(touch && { touch }),
              ...(stroke && { stroke }),
              ...(fade ? { fade: { threshold: split, width: fade, alternate: useAlternate } } : split && { minVelocity: useAlternate ? split : 1, maxVelocity: useAlternate ? 127 : split - 1 }),
              on: true
            }, {
              time: finish,
              lane: lane.index,
              key: note.key,
              velocity: 0,
              on: false,
              ...(stroke && { stroke })
            });
            if (position) offs.push(events[events.length - 1]);

          }
          end = Math.max(end, finish);
        }
      }
    }
    // Cut at the next actual attack (after timing variation and layer
    // offsets), never at a quantized beat. A linked pull can bridge a small gap.
    if (positions && settings.enabled && settings.blend) {
      for (const [note, pos] of positions) {
        const next = pos.next;
        if (!next || (!settings.physical?.enabled && !note.actions && !next.actions && (!note.articulation || note.articulation === 'normal') &&
            (!next.articulation || next.articulation === 'normal'))) continue;
        const linked = positions.get(next)?.from === note;
        timings.get(note)?.forEach(({start, offs}, voice) => {
          const at = timings.get(next)?.[voice]?.start;
          if (at === undefined || at <= start) return;
          for (const off of offs) {
            off.time = linked ? at : Math.min(off.time, at);
            if (off.stroke) off.stroke.duration = off.time - start;
          }
        });
      }
    }
  }

  if (articulations.size) appendCompanions(lanes, events);
  // Compile one automation timeline per instrument, then replicate it over
  // its leased overlap/repetition channels. No extra synth voices are needed.
  for (const [index, lane] of lanes.entries()) {
    const points = controls.get(lane.track.id)!;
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

  return { lanes, events, end, ...(articulations.size && { articulations }), ...(attacks && { attacks }) };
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
