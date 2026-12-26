// Gain is independent of the MIDI controller range and native velocity zones.
export const MAX_VOLUME = 200;

export interface MixEffects {
  model: 'clean' | 'tape' | 'amp';
  drive: number;
  blend: number;
  body: number;
}

export const cleanMix: MixEffects = { model: 'clean', drive: 30, blend: 50, body: 0 };
