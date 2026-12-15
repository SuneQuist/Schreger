import { clamp, type Note } from '../core/project';

// Quantize the displacement of an existing note, not its absolute time.
// Shift disables grid snapping but MIDI tick coordinates stay integral.
export function dragTickDelta(start: number, current: number, snapTicks: number, shift: boolean): number {
  const delta = current - start;
  return shift ? Math.round(delta) : Math.round(delta / snapTicks) * snapTicks;
}

// A multi-selection with different velocities is explicitly "Mixed", rather
// than silently displaying the default velocity or the first selected note.
export function selectionVelocity(notes: readonly Note[], ids: readonly string[]): number | null {
  if (!ids.length) return 0;
  const selected = new Set(ids);
  let value: number | null = null;

  for (const note of notes) {
    if (!selected.has(note.id)) continue;
    if (value !== null && value !== note.velocity) return null;
    value = note.velocity;
  }
  return value ?? 0;
}

export function velocityEdits(notes: readonly Note[], ids: readonly string[], velocity: number): Note[] {
  if (!ids.length) return [];
  const selected = new Set(ids);
  return notes.filter(note => selected.has(note.id) && note.velocity !== velocity)
    .map(note => ({ ...note, velocity }));
}

export function enteredVelocity(raw: string): number | null {
  if (!raw.trim()) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? clamp(Math.round(value), 0, 127) : null;
}
