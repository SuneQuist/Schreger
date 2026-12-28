import { fallbackTechnique, type NoteActions, DEFAULT_ARTICULATION, type Articulation, type ArticulationSettings } from '../core/articulation';
import type { Note, Track } from '../core/project';
import type { TempoMap } from '../core/tempo';
import { bassTuning, type StringPosition } from './string-layout';
import { random01 } from './feel';

// Only this value object crosses the worklet boundary. Do not retain source
// notes, projects, controller curves or presets in a resonating string.
export interface Stroke {
  kind: Articulation;
  strike?: NoteActions['strike'];
  mute?: Exclude<NoteActions['mute'], 'none'>;
  transition?: Exclude<NoteActions['transition'], 'normal'>;
  bend?: number;
  companionSample?: boolean;
  settings: ArticulationSettings;
  stringId: string;
  open: number;
  fret: number;
  neighbour?: number;
  seed: number;
  duration: number;
  from?: number;
  fromVelocity?: number;
  fromAge?: number;
  // A velocity crossfade needs both SF voices but exactly one physical voice.
  sampleOnly?: boolean;
}

export function activeStroke(stroke?: Stroke): stroke is Stroke {
  return !!stroke && (stroke.kind !== 'normal' || !!stroke.settings.physical?.enabled) && stroke.settings.enabled && stroke.settings.blend > 0;
}

export function replacesSample(stroke: Stroke) {
  return stroke.settings.blend === 100 || stroke.kind === 'dead' || stroke.mute === 'dead' || stroke.transition === 'bend' || stroke.from !== undefined;
}

export function strokeFor(track: Track, note: Note, voice: number, position: StringPosition,
  settings: ArticulationSettings, seed: number, duration: number, tempo?: TempoMap): Stroke {
  const { open, fret, string, from } = position;
  const tuning = bassTuning(track.instrument);
  const neighbour = tuning[string + 1] ?? tuning[string - 1];
  const a = note.actions;
  const kind = a ? fallbackTechnique(a) : note.articulation ?? 'normal';
  return {
    kind, settings, open, fret, neighbour, duration,
    ...(a && { strike: a.strike }),
    ...(a && a.mute !== 'none' && { mute: a.mute }),
    ...(a && a.transition !== 'normal' && { transition: a.transition }),
    ...(a?.transition === 'bend' && { bend: a.bend }),
    stringId: track.id + '/' + voice + '/' + string,
    seed: Math.floor(random01(seed, track.id + '/' + note.id + '/' + note.start, voice) * 4294967296),
    ...(from && tempo && { from: from.key, fromVelocity: from.velocity,
      fromAge: tempo.secondsAt(note.start) - tempo.secondsAt(from.start) })
  };
}

export function auditionStroke(track: Track, key: number, velocity: number, kind?: Articulation, index?: number, actions?: NoteActions) {
  if (track.instrument.isDrum || ((!kind || kind === 'normal') && !actions && !track.articulation?.physical?.enabled)) return;
  const strings = bassTuning(track.instrument);
  const first = strings.findIndex(open => key >= open && key <= open + 24);
  const string = index !== undefined && strings[index] !== undefined ? index : Math.max(0, first);
  const open = strings[string];
  const note = { id: 'preview', key, velocity, duration: 1, start: 0, articulation: kind, actions };
  return strokeFor(track, note, 0, { string, open, fret: Math.max(0, key - open) },
    track.articulation ?? DEFAULT_ARTICULATION, 0, .35);
}
