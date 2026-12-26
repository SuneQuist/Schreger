import { MAX_VOLUME } from '../core/mix';
import { clamp } from '../core/project';

// The master level is applied once to every SoundFont bank. The shared
// downstream compressor remains responsible for controlling loud peaks.
export const MASTER_GAIN = 2.8;

export function masterGain(volume: number): number {
  return clamp(volume, 0, MAX_VOLUME) / 100 * MASTER_GAIN;
}

// Apply the Soundboard fader independently of MIDI CC7 automation, while
// retaining the existing attenuation for layered voices.
export function trackGain(volume: number, voices = 1): number {
  return clamp(volume, 0, MAX_VOLUME) / 100 / Math.sqrt(Math.max(1, voices));
}
