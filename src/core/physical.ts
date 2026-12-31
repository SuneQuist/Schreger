// Named materials are acoustic starting points. The saved parameter values
// define the sound even if factory presets are revised in a later release.
export const MATERIALS = [
  { id: 'steel', label: 'Stainless steel' },
  { id: 'plated', label: 'Nickel-plated steel' },
  { id: 'nickel', label: 'Pure nickel' },
  { id: 'bronze', label: 'Bronze' },
  { id: 'nylon', label: 'Nylon' },
  { id: 'gut', label: 'Gut' },
  { id: 'wood', label: 'Wood' },
  { id: 'rubber', label: 'Rubber' },
  { id: 'glass', label: 'Glass' },
  { id: 'custom', label: 'Custom' }
] as const;
export type MaterialId = typeof MATERIALS[number]['id'];
export interface MaterialSettings {
  preset: MaterialId;
  stiffness: number;
  density: number;
  damping: number;
  roughness: number;
  hardness: number;
  harmonics: number;
  decay: number;
  inharmonicity: number;
  resonance: number;
}
export interface StringSettings {
  gauge: number;
  tension: number;
  scale: number; // inches
  action: number;
  sympathy: number;
  pickup: number;
  winding: 'round' | 'half' | 'flat' | 'plain';
}
export interface ContactSettings {
  hardness: number;
  duration: number;
  displacement: number;
  impact: number;
  brightness: number;
  tail: number;
  releaseNoise: number;
}
export interface CompanionSettings {
  enabled: boolean;
  count: number;
  material: MaterialId;
  interval: number;
  volume: number;
  velocity: number;
  offset: number; // milliseconds
  detune: number; // cents
  duration: number; // percentage of the nominal note gate
  damping: number;
  attack: number;
  release: number;
  pan: number;
  noise: number;
  strike: 'shared' | 'pick' | 'finger' | 'slap' | 'pop' | 'tap';
  alternate?: { name: string; program: number; bankMSB: number; bankLSB: number };
}
// An absent fret contact configuration preserves the RC23 resonator.
export const FRET_MATERIALS = ['steel', 'nickel', 'brass', 'wood'] as const;
// Missing values retain the original response and do not rewrite older projects.
export const fretDetailDefaults = { reboundTime:0, chatter:0, texture:0 };
export interface FretSettings extends Partial<typeof fretDetailDefaults> {
  enabled: boolean;
  material: typeof FRET_MATERIALS[number];
  hardness: number;
  restitution: number;
  friction: number;
  direction: number;
  residual: number;
}
export function defaultFrets(): FretSettings {
  return { enabled:true, material:'steel', hardness:64, restitution:42, friction:32, direction:72, residual:28 };
}
// Enabling the extended mode explicitly keeps older projects and velocity
// comparisons reproducible. The electrical pickup can be used independently.
export interface VibrationSettings {
  enabled: boolean;
  coupling: number;
  body: number;
}
export function defaultVibration(): VibrationSettings {
  return { enabled:true, coupling:42, body:45 };
}
export const PICKUPS = [
  { id:'single', label:'Single-coil' },
  { id:'double', label:'Humbucker' },
  { id:'split', label:'Split-coil' }
] as const;
export type Coil = typeof PICKUPS[number]['id'];
export const pickupDetailDefaults = {
  bridgeDistance:50, neckDistance:50, bridgeAperture:50, neckAperture:50,
  bridgeTone:100, neckTone:100, saturation:0
};
export interface PickupSettings extends Partial<typeof pickupDetailDefaults> {
  coil: Coil;
  active: boolean;
  blend: number;
  height: number;
  angle: number;
  width: number;
  magnet: number;
  resonance: number;
  cable: number; // pF
  volume: number;
  tone: number;
}
export function pickupPreset(coil: Coil): PickupSettings {
  const values = {
    single: [34, 47, 22, 38, 64, 420, 88],
    double: [55, 53, 58, 42, 44, 500, 76],
    split: [68, 51, 36, 36, 50, 550, 80]
  } as const;
  const [blend, height, width, magnet, resonance, cable, tone] = values[coil];
  return { coil, active:false, blend, height, angle:0, width, magnet, resonance, cable, tone, volume:100 };
}
export interface PhysicalSettings {
  // Opt into preserving the preset attack on unmarked electric strings.
  // Older projects retain their original linear blend when this is absent.
  presetFirst?: boolean;
  vibration?: VibrationSettings;
  electronics?: PickupSettings;
  frets?: FretSettings;
  enabled: boolean;
  quality: 'eco' | 'standard' | 'high';
  material: MaterialSettings;
  strings: StringSettings;
  contact: ContactSettings;
  companion: CompanionSettings;
}

// Relative controls in the order of MaterialSettings. The high-mode decay
// control is independent of the excitation spectrum and impact hardness.
const values: Record<MaterialId, readonly [number, number, number, number, number, number, number, number, number]> = {
  steel:  [83, 73, 21, 64, 87, 86, 15, 58, 76],
  plated: [62, 70, 38, 51, 65, 63, 39, 43, 62],
  nickel: [51, 76, 48, 37, 52, 48, 57, 34, 55],
  bronze: [68, 72, 30, 70, 76, 80, 31, 51, 83],
  nylon:  [21, 32, 54, 18, 22, 38, 79, 16, 44],
  gut:    [28, 38, 61, 65, 26, 48, 71, 48, 56],
  wood:   [54, 30, 64, 63, 57, 55, 74, 81, 80],
  rubber: [ 9, 41, 98, 42,  8, 15, 97,  7, 11],
  glass:  [91, 56, 12, 12, 93, 73,  8, 87, 95],
  custom: [50, 50, 50, 50, 50, 50, 50, 50, 50]
};
export function materialPreset(preset: MaterialId): MaterialSettings {
  const [stiffness, density, damping, roughness, hardness, harmonics, decay, inharmonicity, resonance] = values[preset];
  return { preset, stiffness, density, damping, roughness, hardness, harmonics, decay, inharmonicity, resonance };
}

export const DEFAULT_PHYSICAL: Readonly<PhysicalSettings> = {
  enabled: false,
  quality: 'standard',
  material: materialPreset('plated'),
  strings: { gauge: 50, tension: 50, scale: 34, action: 50, sympathy: 30, pickup: 39, winding: 'round' },
  contact: { hardness: 50, duration: 50, displacement: 50, impact: 50, brightness: 50, tail: 50, releaseNoise: 15 },
  companion: { enabled: false, count: 1, material: 'steel', interval: 12, volume: 35, velocity: 50,
    offset: 2.5, detune: 3, duration: 90, damping: 42, attack: 23, release: 41, pan: 0, noise: 18, strike: 'shared' }
};

export function eightStringBass(): PhysicalSettings {
  return {
    enabled: true, quality: 'standard',
    material: materialPreset('steel'),
    strings: { ...DEFAULT_PHYSICAL.strings, action: 32, sympathy: 36, pickup: 32 },
    contact: { ...DEFAULT_PHYSICAL.contact, impact: 65, displacement: 62 },
    companion: { ...DEFAULT_PHYSICAL.companion, enabled: true }
  };
}

// The centre of a course has exactly the selected tuning and pan. Additional
// partners flank the centre instead of doubling an identical signal in phase.
export const courseOffset = (index: number, count: number) => count <= 1 ? 0 : 2 * index / (count - 1) - 1;
export const companionVelocity = (velocity: number, response: number) => velocity <= 0 ? 0 :
  Math.min(127, Math.max(1, Math.round(100 * (velocity / 100) ** (response / 50))));

function record(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid physical settings.');
  return raw as Record<string, unknown>;
}
function choice<T extends string>(raw: unknown, options: readonly T[]): T {
  const selected = options.find(id => id === raw);
  if (!selected) throw Error('Unknown physical setting.');
  return selected;
}
function number(raw: unknown, min = 0, max = 100, integer = true) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < min || raw > max || (integer && !Number.isInteger(raw)))
    throw Error('Invalid physical control value.');
  return raw;
}
function enabled(raw: unknown) {
  if (typeof raw !== 'boolean') throw Error('Invalid physical enable switch.');
  return raw;
}
function readDetail(raw:Record<string,unknown>, defaults:Record<string,number>) {
  const values:Record<string,number>={};
  for (const key of Object.keys(defaults)) if (raw[key]!==undefined) values[key]=number(raw[key]);
  return values;
}
function readFrets(raw: unknown): FretSettings {
  const f = record(raw);
  return { ...readDetail(f,fretDetailDefaults), enabled:enabled(f.enabled), material:choice(f.material,FRET_MATERIALS),
    hardness:number(f.hardness), restitution:number(f.restitution), friction:number(f.friction),
    direction:number(f.direction), residual:number(f.residual) };
}
function readVibration(raw: unknown): VibrationSettings {
  const v=record(raw);
  return { enabled:enabled(v.enabled), coupling:number(v.coupling), body:number(v.body) };
}
function readPickup(raw: unknown): PickupSettings {
  const v=record(raw);
  return {
    ...readDetail(v,pickupDetailDefaults),
    coil:choice(v.coil,PICKUPS.map(c=>c.id)),active:enabled(v.active), blend:number(v.blend),
    height:number(v.height), angle:number(v.angle,-30,30), width:number(v.width), magnet:number(v.magnet),
    resonance:number(v.resonance), cable:number(v.cable,50,1500), volume:number(v.volume), tone:number(v.tone)
  };
}
const materialNames = MATERIALS.map(m => m.id);
export function readPhysical(raw: unknown): PhysicalSettings {
  const p = record(raw), m = record(p.material), s = record(p.strings), c = record(p.contact), b = record(p.companion);
  const companion: CompanionSettings = {
    enabled: enabled(b.enabled), count: number(b.count, 1, 3), material: choice(b.material, materialNames),
    interval: number(b.interval, -24, 24), volume: number(b.volume), velocity: number(b.velocity),
    offset: number(b.offset, 0, 40, false), detune: number(b.detune, -50, 50, false),
    duration: number(b.duration, 20, 100), damping: number(b.damping), attack: number(b.attack),
    release: number(b.release), pan: number(b.pan, -100), noise: number(b.noise),
    strike: choice(b.strike, ['shared','pick','finger','slap','pop','tap'])
  };
  if (b.alternate !== undefined) {
    const a = record(b.alternate);
    if (typeof a.name !== 'string' || a.name.length > 1024) throw Error('Invalid companion preset.');
    companion.alternate = { name: a.name, program: number(a.program, 0, 127),
      bankMSB: number(a.bankMSB, 0, 127), bankLSB: number(a.bankLSB, 0, 127) };
  }
  return {
    ...(p.presetFirst !== undefined && { presetFirst:enabled(p.presetFirst) }),
    ...(p.vibration !== undefined && { vibration:readVibration(p.vibration) }),
    ...(p.electronics !== undefined && { electronics:readPickup(p.electronics) }),
    ...(p.frets !== undefined && { frets:readFrets(p.frets) }),
    enabled: enabled(p.enabled), quality: choice(p.quality, ['eco','standard','high']), companion,
    material: { preset: choice(m.preset, materialNames), stiffness: number(m.stiffness), density: number(m.density),
      damping: number(m.damping), roughness: number(m.roughness), hardness: number(m.hardness),
      harmonics: number(m.harmonics), decay: number(m.decay), inharmonicity: number(m.inharmonicity),
      resonance: number(m.resonance) },
    strings: { gauge: number(s.gauge), tension: number(s.tension), scale: number(s.scale, 20, 40, false),
      action: number(s.action), sympathy: number(s.sympathy), pickup: number(s.pickup),
      winding: choice(s.winding, ['round','flat','half','plain']) },
    contact: { hardness: number(c.hardness), duration: number(c.duration), displacement: number(c.displacement),
      impact: number(c.impact), brightness: number(c.brightness), tail: number(c.tail),
      releaseNoise: number(c.releaseNoise) }
  };
}
