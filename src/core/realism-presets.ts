import { cleanMix, natural, hasEffects, type Feel, type MixEffects } from './mix';
import type { Patch, Track } from './project';

export interface RealismPreset {
  name: string;
  description: string;
  feel: Feel;
  mixEffects: MixEffects;
}

// Store the resulting controls in each project. Later changes to this library
// cannot silently change the sound of an earlier composition.
function preset(name: string, description: string, feel: Partial<Feel>, fx: Partial<MixEffects>): RealismPreset {
  return { name, description, feel: { ...natural, ...feel }, mixEffects: { ...cleanMix, ...fx } };
}

export const realismPresets = {
  piano: preset('Acoustic piano', 'Light hammer contact and a short, warm room.',
    { pitch: 1, attack: 3, tone: 3 }, { profile: 'hammer', noise: 10, brightness: 45, tail: 38, body: 5, room: 12 }),
  keys: preset('Electric piano', 'A soft edge on stronger strikes and a little amp colour.',
    { timing: 4, velocity: 6, pitch: 1 }, { model: 'amp', drive: 22, blend: 16, harmonics: 14, cabinet: 12, room: 7 }),
  mallet: preset('Mallets & bells', 'Clear transients with a small reflective space.',
    { timing: 3, pitch: 1, attack: 2, decay: 5 }, { body: 4, room: 17, harmonics: 6 }),
  organ: preset('Organ', 'Steady pitch and touch with gentle speaker colour.',
    { timing: 3, velocity: 1, pitch: 0, attack: 2, decay: 2, release: 4, tone: 2 },
    { model: 'amp', drive: 19, blend: 14, cabinet: 24, room: 14 }),
  acoustic: preset('Acoustic guitar', 'Pick contact, subtle wood resonance and softened peaks.',
    { timing: 6, velocity: 7, pitch: 2, release: 10 },
    { profile: 'pick', noise: 14, brightness: 58, tail: 42, model: 'tape', drive: 20, blend: 15, body: 8, room: 9 }),
  electric: preset('Electric guitar', 'A close pick sound through a lightly driven cabinet.',
    { velocity: 6, release: 10 }, { profile: 'pick', noise: 8, tail: 34, model: 'amp', drive: 36, blend: 27, cabinet: 38, harmonics: 13, room: 6 }),
  bass: preset('Bass', 'Tight attacks and rounded low notes with a hint of string contact.',
    { timing: 3, velocity: 4, pitch: 1, attack: 3, release: 6 },
    { profile: 'pick', noise: 5, brightness: 27, tail: 35, model: 'amp', drive: 21, blend: 17, cabinet: 12, room: 3 }),
  strings: preset('Solo strings', 'Sustained bow friction and expressive attacks.',
    { timing: 6, pitch: 4, attack: 9, release: 12, tone: 6 },
    { profile: 'bow', noise: 10, brightness: 43, tail: 65, body: 7, room: 15 }),
  section: preset('String ensemble', 'Soft bow texture with more space between players.',
    { timing: 8, velocity: 4, pitch: 3, attack: 11, release: 13 },
    { profile: 'bow', noise: 6, brightness: 38, tail: 70, body: 3, room: 23 }),
  plucked: preset('Harp & plucked strings', 'Delicate contact with a ringing wooden body.',
    { timing: 5, velocity: 6, pitch: 1, attack: 2, decay: 10 },
    { profile: 'pick', noise: 5, brightness: 40, tail: 30, body: 6, room: 18 }),
  voice: preset('Voice & choir', 'Gentle onset variation and a little air around sustained vowels.',
    { timing: 8, pitch: 4, attack: 10, decay: 5, release: 12 },
    { profile: 'breath', noise: 4, brightness: 42, tail: 60, room: 22 }),
  brass: preset('Brass', 'Firm attacks with more harmonics on strong notes.',
    { velocity: 6, pitch: 3, attack: 7, tone: 7 },
    { profile: 'breath', noise: 4, brightness: 35, tail: 30, harmonics: 22, room: 16 }),
  reed: preset('Saxophone & reeds', 'A grainy breath and a warmer midrange.',
    { timing: 6, pitch: 4, attack: 7, release: 10 },
    { profile: 'breath', noise: 8, brightness: 34, tail: 49, body: 3, harmonics: 12, room: 11 }),
  flute: preset('Flute & pipes', 'A light stream of air that follows the held note.',
    { timing: 5, velocity: 4, pitch: 4, attack: 8, tone: 4 },
    { profile: 'breath', noise: 8, brightness: 53, tail: 68, room: 13 }),
  synth: preset('Synths & pads', 'Subtle tape colour with steady pitch and no contact noise.',
    { timing: 2, velocity: 3, pitch: 0, attack: 3, decay: 4, release: 5, tone: 3 },
    { model: 'tape', drive: 24, blend: 19, room: 10 }),
  drums: preset('Drums & percussion', 'Small timing and accent differences with a short live room.',
    { timing: 4, velocity: 7, pitch: 0, attack: 1, decay: 5, release: 4, tone: 3 },
    { model: 'tape', drive: 21, blend: 16, harmonics: 8, room: 8 }),
  general: preset('Gentle variation', 'A restrained starting point for any instrument.',
    { timing: 3, velocity: 3, pitch: 1, attack: 3, decay: 4, release: 5, tone: 3 }, { room: 6 })
};
export type PresetId = keyof typeof realismPresets;
export const presetIds = Object.keys(realismPresets) as PresetId[];

const names: [RegExp, PresetId][] = [
  [/electric piano|e[ .-]?piano|rhodes|wurli|clavinet/i, 'keys'],
  [/piano|grand|upright keys/i, 'piano'], [/organ|accordion/i, 'organ'],
  [/electric guitar|overdriv|distort|jazz g(uitar|tr)|muted guitar/i, 'electric'],
  [/bassoon|sax|oboe|clarinet|english horn/i, 'reed'],
  [/contrabass|double bass|violin|cello|viola|fiddle/i, 'strings'],
  [/pizz|harp|banjo|mandolin|sitar|koto/i, 'plucked'],
  [/bass/i, 'bass'], [/nylon|steel string|acoustic g/i, 'acoustic'],
  [/flute|recorder|piccolo|ocarina/i, 'flute'], [/choir|vocal|voice/i, 'voice'],
  [/trumpet|brass|tuba|trombone|french horn/i, 'brass'], [/strings/i, 'section'],
  [/vibraphone|marimba|bell|xylophone|glockenspiel/i, 'mallet'],
  [/drums?|percussion|timpani/i, 'drums']
];

export function suggestedPreset(patch: Patch): PresetId {
  if (patch.isDrum) return 'drums';
  const match = names.find(([re]) => re.test(patch.name));
  if (match) return match[1];
  const p = patch.program;
  if (/guitar|\bgtr\b/i.test(patch.name) && !(p >= 26 && p < 32)) return 'acoustic';
  if (p < 4) return 'piano';
  if (p < 8) return 'keys';
  if (p < 16) return 'mallet';
  if (p < 24) return 'organ';
  if (p < 26) return 'acoustic';
  if (p < 32) return 'electric';
  if (p < 40) return 'bass';
  if (p < 45) return 'strings';
  if (p < 47) return 'plucked';
  if (p === 47 || (p >= 112 && p < 120)) return 'drums';
  if (p < 52) return 'section';
  if (p < 55) return 'voice';
  if (p === 55) return 'general';
  if (p < 64) return 'brass';
  if (p < 72) return 'reed';
  if (p < 80) return 'flute';
  if (p < 104) return 'synth';
  if (p < 109) return 'plucked';
  return 'general';
}

export function applyRealism(track: Track, id: PresetId | 'off'): Track {
  const processing = track.mixEffects?.processing;
  if (id === 'off') return { ...track, feel: undefined, mixEffects: processing ? { ...cleanMix, processing } : undefined };
  const preset = realismPresets[id];
  return { ...track, feel: { ...preset.feel }, mixEffects: { ...preset.mixEffects, ...(processing && { processing }) } };
}

function equalControls<T extends object>(left: T, right: T) {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)] as (keyof T)[]);
  return [...keys].every(k => left[k] === right[k]);
}

export function activePreset(track: Track): string {
  const { feel } = track;
  const mixEffects = track.mixEffects && { ...track.mixEffects };
  if (mixEffects) delete mixEffects.processing;
  if (!feel && !hasEffects(mixEffects)) return 'Off';
  const match = presetIds.find(id => feel && mixEffects && equalControls(feel, realismPresets[id].feel)
    && equalControls(mixEffects, realismPresets[id].mixEffects));
  return match ? realismPresets[match].name : 'Custom';
}

export function unsetRealism(track: Track) {
  return track.feel === undefined && track.mixEffects === undefined;
}

export function applySuggested(track: Track) {
  return unsetRealism(track) ? applyRealism(track, suggestedPreset(track.instrument)) : track;
}
