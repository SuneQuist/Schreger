import type { Articulation, NoteActions } from './articulation';
import type { Note } from './project';

// Evidence for reusing an approved note as automatic context. The written
// note itself always supplies playback. Only input fields used by the bass
// interpreter and the exact approved output belong in this record.
export interface KeptGesture {
  key: number;
  start: number;
  duration: number;
  velocity: number;
  voice?: number;
  mark?: string;
  pinned?: true;
  // A deliberate Play as slap override can differ from the automatic
  // suggestion. Preserve the previous gate only as context for neighbours.
  slapGate?: number;
  string?: number;
  articulation: Articulation;
  actions?: NoteActions;
}

export function keptGesture(note: Note & {articulation: Articulation}, pinned: boolean): KeptGesture {
  const { key, start, duration, velocity, articulation, notation, actions, fingering } = note;
  return { key, start, duration, velocity, articulation,
    ...(notation?.voice !== undefined && { voice: notation.voice }),
    ...(notation?.articulation !== undefined && { mark: notation.articulation }),
    ...(pinned && { pinned: true }),
    ...(fingering && { string: fingering.string }),
    ...(actions && { actions: { ...actions,
      ...(actions.expression && { expression: { ...actions.expression } }) } })
  };
}

export function sameActions(a?: NoteActions, b?: NoteActions) {
  if (a === b) return true;
  if (!a || !b || a.strike !== b.strike || a.mute !== b.mute ||
      a.transition !== b.transition || a.bend !== b.bend) return false;
  const x = a.expression, y = b.expression;
  // Expression is flat. Keys can arrive in a different order after import.
  return x === y || !!(x && y && Object.keys(x).length === Object.keys(y).length &&
    Object.keys(x).every(key => x[key as keyof typeof x] === y[key as keyof typeof y]));
}

export function unchangedGesture(n: Note, k = n.autoKept) {
  return !!k && !!n.articulation && k.key === n.key && k.start === n.start &&
    k.duration === n.duration && k.velocity === n.velocity &&
    k.voice === n.notation?.voice && k.mark === n.notation?.articulation &&
    k.articulation === n.articulation && k.string === n.fingering?.string &&
    sameActions(n.actions, k.actions);
}

// Reconstruct from the validated note only. Stale or incomplete approval
// records degrade to ordinary written instructions on import.
export function readKeptGesture(value: unknown, n: Note) {
  if (!n.articulation || !value || typeof value !== 'object') return;
  const k = value as KeptGesture;
  if (k.pinned !== undefined && (k.pinned !== true || !n.fingering)) return;
  if (!unchangedGesture(n, k)) return;
  const kept = keptGesture({ ...n, articulation: n.articulation }, !!k.pinned);
  if (k.slapGate !== undefined) {
    // Only the launch of a link can have grown. Never accept a fabricated
    // longer source span, a pinned grip, or an expressive gesture here.
    const launch = n.articulation === 'slap' || n.articulation === 'pop';
    if (!Number.isSafeInteger(k.slapGate) || k.slapGate <= 0 || k.slapGate > n.duration ||
        (!launch && (k.slapGate !== n.duration || !['hammer','pull'].includes(n.articulation))) ||
        k.pinned || n.actions || n.notation) return;
    kept.slapGate = k.slapGate;
  }
  return kept;
}
