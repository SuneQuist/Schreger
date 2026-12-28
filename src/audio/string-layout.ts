import { modelTuning } from '../core/modelling';
import type { Note, Track } from '../core/project';
import type { TempoMap } from '../core/tempo';

export { bassTuning } from '../core/instruments';

export interface StringPosition {
  string: number;
  fret: number;
  open: number;
  from?: Note;  // A connected gesture can carry this note's remaining energy.
  next?: Note;  // Any later attack on this string, including a new pluck.
}

function transition(previous: Note, note: Note, tempo: TempoMap) {
  if (previous.articulation === 'dead' || previous.actions?.mute === 'dead' || note.actions?.mute === 'dead' || previous.start >= note.start) return false;
  const delta = note.key - previous.key;
  const kind = note.actions?.transition ?? note.articulation;
  const directed = note.actions?.expression?.legato ? delta !== 0 : kind === 'hammer' ? delta > 0
    : kind === 'pull' ? delta < 0
    : kind === 'slide' && delta !== 0;
  if (!directed) return false;
  // Protect overlaps and slight separations without quantizing either edge.
  const end = previous.start + previous.duration;
  return end >= note.start || tempo.secondsAt(note.start) - tempo.secondsAt(end) <= .040000001;
}

function priority(note: Note) {
  if (note.fingering) return 0;
  const kind = note.actions?.transition ?? note.articulation;
  return note.actions?.expression?.legato || kind === 'hammer' || kind === 'pull' || kind === 'slide' ? 1 : 2;
}

// Run once in arrangement time, before repetition voices and velocity layers.
// A placement can reuse a note ID, so links refer to the rendered objects.
export function stringLayout(track: Track, notes: readonly Note[], tempo: TempoMap): Map<Note, StringPosition> {
  const strings = modelTuning(track);
  const positions = new Map<Note, StringPosition>();
  const ordered = notes.filter(n => n.velocity > 0).sort((a, b) =>
    a.start - b.start || priority(a) - priority(b) || a.key - b.key ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Up to 12 strings. Look ahead through single-line gestures so a descending
  // pull can land below the open pitch of the otherwise easiest string.
  const allowed = new Uint16Array(ordered.length);
  const preferred = new Uint16Array(ordered.length);
  for (let i = ordered.length - 1; i >= 0; i--) {
    const note = ordered[i];
    for (let s = 0; s < strings.length; s++) {
      const fret = note.key - strings[s];
      if (fret >= 0 && fret <= 24) allowed[i] |= 1 << s;
    }
    // Outside the fretboard, allow a virtual extension of any string.
    // This lets a keyboard slide cross a range boundary in either direction.
    if (!allowed[i]) allowed[i] = (1 << strings.length) - 1;
    const pin = note.fingering?.string;
    if (pin !== undefined && allowed[i] & (1 << pin)) allowed[i] = 1 << pin;
    preferred[i] = allowed[i];
    const next = ordered[i + 1];
    if (next && ordered[i - 1]?.start !== note.start && ordered[i + 2]?.start !== next.start &&
        transition(note, next, tempo)) {
      preferred[i] = (allowed[i] & preferred[i + 1]) || (allowed[i] & allowed[i + 1]) || allowed[i];
    }
  }

  const last: (Note | undefined)[] = new Array(strings.length);
  const letRingUntil=new Float64Array(strings.length);
  let extra = strings.length;
  // Keep impossible fingerings and overfull chords audible without stealing
  // the string of a sustained note. These virtual voices cannot mute others.
  function independent(note: Note) {
    const open = Math.max(0, note.key - 12);
    positions.set(note, { string: extra++, open, fret: note.key - open });
  }

  for (let i = 0; i < ordered.length; i++) {
    const note = ordered[i];
    let best = Infinity, string = -1;
    let from: Note | undefined;
    for (let s = 0; s < strings.length; s++) {
      if (!(allowed[i] & (1 << s))) continue;
      const prev = last[s];
      if (prev?.start === note.start) continue;
      const connected = prev && transition(prev, note, tempo);
      if (prev && prev.start + prev.duration > note.start && !connected && note.fingering?.string !== s)
        continue;
      // Preserve a real transition first, then the upcoming phrase, then
      // choose the smallest fret movement for links or lowest fret for attacks.
      const cost = connected ? Math.abs(prev.key - note.key) : 256 + Math.abs(note.key - strings[s]);
      // Reserve a ringing string when another fingering is available.
      // An explicit string choice or a linked transition takes priority.
      const interrupt=!connected && letRingUntil[s]>note.start ? 48 : 0;
      const score = cost + interrupt + (preferred[i] & (1 << s) ? 0 : 128);
      if (score < best) {
        best = score;
        string = s;
        from = connected ? prev : undefined;
      }
    }
    if (string < 0) {
      independent(note);
      continue;
    }
    const previous = last[string];
    if (previous) positions.get(previous)!.next = note;
    // Keep the simulated fret between 0 and 24, retuning only the virtual
    // extension. Neither the MIDI pitch nor the instrument's tuning changes.
    const open = Math.min(note.key, Math.max(strings[string], note.key - 24));
    positions.set(note, { string, open, fret: note.key - open, ...(from && { from }) });
    last[string] = note;
    letRingUntil[string]=note.actions?.expression?.release==='ring' ?
      tempo.tickAt(tempo.secondsAt(note.start+note.duration)+3) : 0;
  }

  // Editable zero-velocity events can sound after a live velocity change,
  // but must never mute or carry energy from an audible note in this plan.
  for (const note of notes) if (!note.velocity) independent(note);
  return positions;
}
