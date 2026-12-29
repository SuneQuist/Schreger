import { hasProcessing, type ProcessingSettings } from './processing';
// Gain is independent of the MIDI controller range and native velocity zones.
export const MAX_VOLUME = 200;

export interface MixEffects extends Partial<Record<StudioControl, number>> {
  processing?: ProcessingSettings;
  profile?: NoiseProfile;
  model: 'clean' | 'tape' | 'amp';
  drive: number;
  blend: number;
  body: number;
}

export const cleanMix: MixEffects = { model: 'clean', drive: 30, blend: 50, body: 0 };

export const profiles = ['pick', 'hammer', 'breath', 'bow'] as const;
export type NoiseProfile = typeof profiles[number];

export const feelLimits = {
  timing: 20, velocity: 15, pitch: 12, attack: 25, decay: 30, release: 30, tone: 20, start: 2
};
export type Feel = Record<keyof typeof feelLimits, number>;
export const natural: Feel = { timing: 5, velocity: 5, pitch: 3, attack: 5, decay: 8, release: 8, tone: 5, start: 0 };
export const straight: Feel = { timing: 0, velocity: 0, pitch: 0, attack: 0, decay: 0, release: 0, tone: 0, start: 0 };

export const analogueControls = ['transformer', 'grain', 'drift'] as const;
export const studioControls = ['room', 'cabinet', 'harmonics', 'noise', 'brightness', 'tail', ...analogueControls,
  'hiss', 'wow', 'flutter', 'crosstalk', 'mic'] as const;
export type StudioControl = typeof studioControls[number];
export function hasStudioFX(fx?: MixEffects) {
  return !!fx && !!(fx.room || fx.cabinet || fx.harmonics || fx.transformer || fx.grain || fx.drift
    || fx.hiss || fx.wow || fx.flutter || fx.crosstalk || fx.mic);
}
export function hasEffects(fx?: MixEffects) {
  return !!fx && !!(fx.body || (fx.model !== 'clean' && fx.blend) || fx.noise || hasStudioFX(fx) || hasProcessing(fx.processing));
}
