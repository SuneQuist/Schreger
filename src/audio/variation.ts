import type { Track } from '../core/project';

// Alternate only audible attacks of the same key. The sequencer makes this
// decision before spreading voices, so all copies of an attack agree.
export function chooseAlternate(track: Track, key: number, velocity: number, next: Set<number>): boolean {
  const variation = track.variation;
  if (!variation || velocity <= 0) return false;
  if (variation.mode === 'velocity') return velocity >= variation.threshold;
  if (next.delete(key)) return true;
  next.add(key);
  return false;
}

export function alternateTrack(track: Track): Track {
  return track.variation
    ? { ...track, instrument: { ...track.instrument, ...track.variation.alternate } }
    : track;
}
