// Dimensionless controls for a shared impact exciter. Models map each value
// into a different contact, resonator and radiation response.
export const STRUCK_FAMILIES = ['piano', 'keys', 'drums', 'metal'] as const;
export type StruckFamily = typeof STRUCK_FAMILIES[number];
export const DRUM_TECHNIQUES = [
  { id: 'normal', label: 'Normal' },
  { id: 'rim', label: 'Rimshot' },
  { id: 'ghost', label: 'Ghost stroke' },
  { id: 'flam', label: 'Flam' },
  { id: 'roll', label: 'Roll' },
  { id: 'brush', label: 'Brush' },
  { id: 'choke', label: 'Choke' }
] as const;
export interface ImpactSettings {
  hardness: number;
  mass: number;
  position: number;
  stiffness: number;
  damping: number;
  resonance: number;
  noise: number;
  character: number;
  variation: number;
  technique?: typeof DRUM_TECHNIQUES[number]['id'];
}
export interface StruckSettings extends ImpactSettings {
  family: StruckFamily;
  enabled: boolean;
  blend: number;
  quality: 'eco' | 'standard' | 'high';
  pickup: 'tine' | 'reed';
  overrides?: Record<number, ImpactSettings>;
}
type Control = Exclude<keyof ImpactSettings, 'technique'>;
const controls: Control[] = [
  'hardness','mass','position','stiffness','damping','resonance','noise','character','variation'
];
const labels: Record<StruckFamily, readonly string[]> = {
  piano: ['Felt hardness','Hammer mass','Strike point','String stiffness','Dampers','Soundboard','Mechanism','Unison spread','Variation'],
  keys: ['Tip hardness','Hammer mass','Strike point','Stiffness','Dampers','Resonance','Key noise','Pickup proximity','Variation'],
  drums: ['Stick hardness','Stick mass','Strike radius','Head tension','Damping','Shell & air','Contact noise','Snare wires','Variation'],
  metal: ['Mallet hardness','Mallet mass','Strike radius','Rigidity','Damping','Ring','Contact noise','Inharmonicity','Variation']
};
export function impactControls(family: StruckFamily): [Control, string][] {
  return controls.map((key,i) => [key, labels[family][i]]);
}

export function defaultStruck(family: StruckFamily): StruckSettings {
  const values: Record<StruckFamily, number[]> = {
    piano:[46,51,43,35,64,43,20,36,8],
    keys: [55,50,42,38,53,34,14,54,10],
    drums:[63,52,36,50,42,48,44,58,14],
    metal:[70,42,48,57,38,64,26,52,10]
  };
  const [hardness, mass, position, stiffness, damping, resonance, noise, character, variation] = values[family];
  return { family, enabled:true, blend:65, quality:'standard', pickup:'tine',
    hardness, mass, position, stiffness, damping, resonance, noise, character, variation };
}

export function impactFor(s: StruckSettings, key: number): ImpactSettings {
  const local = s.family === 'drums' && s.overrides?.[key];
  if (local) return local;
  // Return only impact data, never the overrides map or parent switches.
  return { hardness:s.hardness, mass:s.mass, position:s.position, stiffness:s.stiffness,
    damping:s.damping, resonance:s.resonance, noise:s.noise, character:s.character,
    variation:s.variation, ...(s.technique && { technique:s.technique }) };
}

export function readStruck(raw: unknown): StruckSettings {
  function invalid(): never { throw Error('Invalid struck instrument settings.'); }
  function record(value: unknown): Record<string,unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : invalid();
  }
  function percent(value: unknown) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100 ? value : invalid();
  }
  const root = record(raw);
  const family = STRUCK_FAMILIES.find(id => id === root.family);
  const { quality, pickup, enabled } = root;
  if (!family || typeof enabled !== 'boolean' || (pickup !== 'tine' && pickup !== 'reed') ||
      (quality !== 'eco' && quality !== 'standard' && quality !== 'high')) return invalid();

  function impact(obj: Record<string,unknown>): ImpactSettings {
    const result = {} as ImpactSettings;
    for (const key of controls) result[key] = percent(obj[key]);
    if (obj.technique !== undefined) {
      const technique = DRUM_TECHNIQUES.find(t => t.id === obj.technique);
      if (!technique || family !== 'drums') return invalid();
      result.technique = technique.id;
    }
    return result;
  }

  const result: StruckSettings = { family, enabled, quality, pickup, blend:percent(root.blend), ...impact(root) };
  if (root.overrides !== undefined) {
    if (family !== 'drums') return invalid();
    result.overrides = {};
    for (const [id,value] of Object.entries(record(root.overrides))) {
      const key = Number(id);
      if (!Number.isInteger(key) || key < 0 || key > 127 || String(key) !== id) return invalid();
      result.overrides[key] = impact(record(value));
    }
  }
  return result;
}
