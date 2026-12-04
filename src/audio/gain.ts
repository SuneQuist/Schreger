import { clamp } from '../core/project';

// The master level is applied once to every SoundFont bank. The shared
// downstream compressor remains responsible for controlling loud peaks.
export const MASTER_GAIN = 2.8;

export function masterGain(volume: number): number {
  return clamp(volume, 0, 100) / 100 * MASTER_GAIN;
}
