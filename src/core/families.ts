import type { Patch } from './project';
import type { MixEffects } from './mix';
import type { CompressorSettings, EqBand, EqSettings } from './processing';

// These are choices for instrument behaviour. A piano-roll editing layout
// says little about the mechanism of the instrument being edited.
export const FAMILIES = [
  { id: 'bass', label: 'Bass guitar' },
  { id: 'electric', label: 'Electric guitar' },
  { id: 'acoustic', label: 'Acoustic guitar' },
  { id: 'nylon', label: 'Nylon guitar' },
  { id: 'bowed', label: 'Bowed strings' },
  { id: 'piano', label: 'Piano' },
  { id: 'keys', label: 'Electric piano' },
  { id: 'flute', label: 'Flute' },
  { id: 'reed', label: 'Reeds' },
  { id: 'brass', label: 'Brass' },
  { id: 'freeReed', label: 'Free reeds' },
  { id: 'drums', label: 'Drums' },
  { id: 'metal', label: 'Metal percussion' },
  { id: 'voice', label: 'Voice' },
  { id: 'synth', label: 'Synthesizer' },
  { id: 'other', label: 'Other' }
] as const;
export type Family = typeof FAMILIES[number]['id'];

export function isFretted(family: Family): boolean {
  return family === 'bass' || family === 'electric' || family === 'acoustic' || family === 'nylon';
}

// Keep more specific names before broad ones. For instance, a bass clarinet
// belongs with reeds and a bass drum belongs with percussion.
const identities: readonly [RegExp, Family][] = [
  [/\b(kit|drum kit|drum set|drumset)\b/, 'drums'],
  [/\b(steel drums?|steelpan|agogo|gongs?|hi ?hats?|ride cym|crash|cymbals?|bells?|cowbells?|chimes?|triangle|glockenspiel|glock|vibraphone|vibes|celesta|celeste|music box)\b/, 'metal'],
  [/\b(drums?|kick|snare|toms?|timpani|taiko|bongos?|congas?|tabla|percussion|perc|wood ?block)\b/, 'drums'],
  [/\b(free reed|reed organ|harmonium|accordion|accordian|harmonica|mouth harp|bandoneon|melodica|concertina)\b/, 'freeReed'],
  [/\b(bassoon|contrabassoon|oboe|clarinets?|sax(?:ophone)?s?|english horn|cor anglais|bagpipes?|sh[e]?hnai|shenai|double reed|single reed)\b/, 'reed'],
  [/\b(flutes?|piccolo|recorder|pan ?pipes?|shakuhachi|ocarina|whistle|bottle (?:blow|chiff))\b/, 'flute'],
  [/\b(trumpets?|trombones?|cornet|horns?|tuba|brass|flugelhorn|euphonium)\b/, 'brass'],
  [/\b(voices?|vocals?|vox|choirs?|choral|singers?|vocalist|aahs?|oohs?)\b/, 'voice'],
  [/\b(synth|synthesizer|synthesiser|pad|lead|sawtooth|square wave)\b/,'synth'],
  [/\b(organ|harpsichord|harp|marimba|xylophone|kalimba|sitar|koto|shamisen|banjo|fret noise)\b/, 'other'],
  [/\b(double ?bass|contra ?bass|upright bass|violins?|violas?|cello[s]?|fiddle|arco|pizzicato)\b/, 'bowed'],
  [/\b(electric grand|grand piano|acoustic piano|upright piano|honky ?tonk)\b/, 'piano'],
  [/\b(electric piano|el piano|e ?piano|electric pno|ep|e p|rhodes|wurli(?:tzer)?|clavinet|tine piano)\b/, 'keys'],
  [/\b(piano|pno|grand)\b/, 'piano'],
  [/\b(bass|fretless|slapbass|fingerbass|ebass)\b/, 'bass'],
  [/\b(nylon|classical (?:guitar|gtr)|spanish (?:guitar|gtr))\b/, 'nylon'],
  [/\b((?:electric|el|e|jazz|clean|muted|rock|power|funk) (?:guitar|gtr)|strat(?:ocaster)?|telecaster|les paul|overdriv\w*|distort\w*|guitar harmonics)\b/, 'electric'],
  [/\b((?:acoustic|ac|steel|steel string|steel str) (?:guitar|gtr)|steel strings?|dreadnought|ukulele|mandolin)\b/, 'acoustic'],
  [/\bstrings\b/, 'bowed']
];

function gmFamily(p: number): Family {
  if (p===38 || p===39 || p>=80 && p<=103) return 'synth';
  if (p <= 3) return 'piano';
  if (p === 4 || p === 5 || p === 7) return 'keys';
  if ((p >= 8 && p <= 11) || p === 14 || (p >= 112 && p <= 114) || p === 119) return 'metal';
  if (p >= 20 && p <= 23) return 'freeReed';
  if (p === 24) return 'nylon';
  if (p === 25) return 'acoustic';
  if (p >= 26 && p <= 31) return 'electric';
  if (p >= 32 && p <= 37) return 'bass';
  if ((p >= 40 && p <= 45) || p === 48 || p === 49 || p === 110) return 'bowed';
  if (p === 47 || (p >= 115 && p <= 118)) return 'drums';
  if (p >= 52 && p <= 54) return 'voice';
  if (p >= 56 && p <= 63) return 'brass';
  if ((p >= 64 && p <= 71) || p === 109 || p === 111) return 'reed';
  if (p >= 72 && p <= 79) return 'flute';
  return 'other';
}

export function suggestedFamily(patch: Patch): Family {
  if (patch.isDrum) return 'drums';
  const name = patch.name.normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  const match = identities.find(([pattern]) => pattern.test(name));
  if (match) return match[1];
  // The built-in catalog uses GM programs. An arbitrary SF2/SF3 can put any
  // instrument at program zero, so require a stronger hint for imported banks.
  const stock = !patch.bankId || patch.bankId === 'generaluser';
  if (/\b(guitar|gtr)\b/.test(name)) {
    if (stock && patch.program >= 24 && patch.program <= 31) return gmFamily(patch.program);
    return 'acoustic';
  }
  if (stock) return gmFamily(patch.program);
  if (patch.layout === 'strings') return 'bowed';
  if (patch.tuning?.length && Math.min(...patch.tuning) < 36) return 'bass';
  if (patch.tuning?.length || patch.layout === 'tablature') return 'acoustic';
  return 'other';
}

// Conservative, editable starting points. Materialise new values every time
// the user requests a stage so editing a band never edits a preset or peer.
interface FamilyMix {
  hint: string;
  eq: EqSettings;
  compressor: CompressorSettings;
  effects: Partial<MixEffects>;
}

type Bell = [frequency: number, gain: number, q?: number];
type Shelf = [frequency: number, gain: number];
function curve(cut: number, body: Bell, lowMid: Bell, mid: Bell, presence: Bell, air: Shelf): EqSettings {
  const bell = ([frequency, gain, q = 1]: Bell): EqBand => ({ enabled: true, type: 'bell', frequency, gain, q });
  return { enabled: true, autoGain: false, bands: [
    { enabled: true, type: 'highpass', frequency: cut, gain: 0, q: .71 },
    bell(body), bell(lowMid), bell(mid), bell(presence),
    { enabled: true, type: 'highshelf', frequency: air[0], gain: air[1], q: .71 }
  ] };
}

function compression(threshold: number, ratio: number, attack: number, release: number, sidechain: number, mix = 85): CompressorSettings {
  return { enabled: true, threshold, ratio, attack, release, sidechain, mix, knee: 6, makeup: 0, autoMakeup: false };
}

// Keep the existing mechanical noise, performance settings and processing
// stages intact when the colour and room settings are applied independently.
function colour(model: MixEffects['model'], drive: number, blend: number, room: number, body = 0, cabinet = 0): Partial<MixEffects> {
  return { model, drive, blend, room, body, cabinet };
}

const mixes: Record<Family, () => FamilyMix> = {
  bass: () => ({
    hint: 'Listen for weight at 85 Hz and growl near 900 Hz. The slower attack lets the pluck through.',
    eq: curve(28, [85, 1.5], [270, -2], [900, 1.5], [2300, 1], [5500, 1]),
    compressor: compression(-21, 3, 18, 115, 58),
    effects: colour('amp', 21, 17, 4, 0, 12)
  }),
  electric: () => ({
    hint: 'Bring the pick forward at 2 kHz. Ease 4 kHz if the amp sounds harsh.',
    eq: curve(70, [155, 1], [360, -1.5], [2000, 1.5], [4000, -2, 1.5], [7200, -1]),
    compressor: compression(-18, 2.5, 14, 105, 90),
    effects: colour('amp', 36, 27, 6, 0, 38)
  }),
  acoustic: () => ({
    hint: 'Keep warmth around 150 Hz and soften boxy resonance near 320 Hz. Listen for pick definition at 3 kHz.',
    eq: curve(60, [150, 1], [320, -2], [1350, .5], [3000, 1.5], [9100, 1]),
    compressor: compression(-21, 2.2, 23, 125, 95),
    effects: colour('tape', 20, 15, 9, 8)
  }),
  nylon: () => ({
    hint: 'Bring out the wooden body at 190 Hz. Soften nail noise near 4.5 kHz and preserve the start of each note.',
    eq: curve(55, [190, 1.5], [440, -1], [1800, 1], [4500, -1.5], [8000, .5]),
    compressor: compression(-22, 1.8, 24, 150, 85),
    effects: colour('tape', 14, 10, 12, 12)
  }),
  bowed: () => ({
    hint: 'Add warmth near 300 Hz and soften bow noise at 3 kHz. Slow compression follows the phrase.',
    eq: curve(30, [145, -.5], [300, 1], [1250, 1], [3000, -1.5, 1.4], [8500, 1.5]),
    compressor: compression(-22, 1.7, 35, 185, 90, 75),
    effects: colour('tape', 16, 11, 16, 7)
  }),
  piano: () => ({
    hint: 'Keep the low register full and clear some space around 320 Hz. Listen for hammer definition at 2.8 kHz.',
    eq: curve(24, [110, 1], [320, -1.5], [1200, .5], [2800, 1.5], [9500, 1]),
    compressor: compression(-18, 2, 28, 180, 90, 75),
    effects: colour('tape', 15, 10, 12, 5)
  }),
  keys: () => ({
    hint: 'Control low-mid buildup near 380 Hz and highlight tine attack at 2.4 kHz.',
    eq: curve(45, [150, 1.5], [380, -1.5], [1050, 1], [2400, 2], [7800, -.5]),
    compressor: compression(-21, 2.3, 15, 145, 75),
    effects: colour('amp', 22, 16, 7, 0, 12)
  }),
  flute: () => ({
    hint: 'Keep the lower register clear. Smooth breath noise near 4 kHz and add air above 10 kHz.',
    eq: curve(110, [350, 1], [760, -.5], [1800, 1], [4000, -1.5], [10000, 2]),
    compressor: compression(-24, 1.8, 22, 155, 125, 70),
    effects: colour('clean', 15, 0, 14)
  }),
  reed: () => ({
    hint: 'Preserve warmth around 260 Hz and tame the nasal edge near 1.1 kHz. Ease the ratio for expressive swells.',
    eq: curve(48, [260, 1.5], [550, -.5], [1100, -1.5], [3200, 1], [7800, .5]),
    compressor: compression(-22, 2.1, 21, 145, 90),
    effects: colour('tape', 18, 13, 11, 3)
  }),
  brass: () => ({
    hint: 'Strengthen the body around 240 Hz and soften the bite near 3.6 kHz. Give the initial attack room.',
    eq: curve(38, [240, 1.5], [560, -1], [1550, 1.5], [3600, -1.5], [8200, .5]),
    compressor: compression(-19, 2.5, 19, 135, 85),
    effects: colour('tape', 24, 17, 15)
  }),
  freeReed: () => ({
    hint: 'Emphasize reed detail near 2 kHz and smooth the sharper edge near 4.4 kHz.',
    eq: curve(65, [220, 1], [650, -1], [2000, 1.5], [4400, -2], [8300, .5]),
    compressor: compression(-23, 2, 18, 115, 95),
    effects: colour('tape', 20, 15, 10)
  }),
  drums: () => ({
    hint: 'Keep kick weight at 65 Hz and stick attack near 3.5 kHz. Blend in the dry signal to retain the initial impact.',
    eq: curve(30, [65, 1.5], [360, -1.5], [1200, .5], [3500, 2], [9000, 1]),
    compressor: compression(-19, 3.5, 22, 95, 78, 65),
    effects: colour('tape', 21, 16, 8)
  }),
  metal: () => ({
    hint: 'Smooth the metallic edge around 5 kHz while preserving the upper ring. Use a gentle ratio to let the tail decay.',
    eq: curve(75, [330, -.5], [900, .5], [2500, -1], [5000, -2, 1.6], [11000, 1.5]),
    compressor: compression(-17, 1.7, 12, 220, 170, 65),
    effects: colour('clean', 12, 0, 16)
  }),
  voice: () => ({
    hint: 'Clear the low mids, emphasize words near 3 kHz and ease sibilance around 7 kHz.',
    eq: curve(70, [175, 1], [350, -1.5], [3000, 2], [7000, -2, 1.7], [11000, 1]),
    compressor: compression(-23, 2.8, 11, 115, 110, 90),
    effects: colour('tape', 15, 12, 17)
  }),
  synth: () => ({
    hint: 'Leave space under the oscillator and ease harsh upper notes around 4 kHz.',
    eq: curve(29,[130,.5],[350,-1],[920,.5],[4000,-1.5],[9000,1]),
    compressor: compression(-19,2,18,142,105,72),
    effects: colour('tape',14,9,5)
  }),
  other: () => ({
    hint: 'Start with broad, gentle adjustments and compare at matched loudness.',
    eq: curve(25, [120, .5], [330, -.5], [950, 0], [2300, .5], [9200, .5]),
    compressor: compression(-18, 1.5, 24, 170, 65, 65),
    effects: colour('tape', 12, 8, 6)
  })
};
export function familyMix(family: Family): FamilyMix {
  return mixes[family]();
}
