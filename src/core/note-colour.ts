import { FAMILIES, isFretted } from './families';
import { impactControls, STRUCK_FAMILIES, type ImpactSettings } from './struck';
import { isSustained, timbreKeys, type Timbre } from './sustained';
import type { ArticulationSettings } from './articulation';
import { fretDetailDefaults, pickupDetailDefaults, type PhysicalSettings } from './physical';

// Relative to the active instrument so later edits to shared knobs still work.
// Retain the family tag if a note is pasted onto an unrelated instrument.
export interface NoteColour {
  profile: string;
  offsets: Record<string, number>;
}

// Keep the original short IDs in older projects. Qualify new IDs because
// several panels have different controls with the same name.
export const impactId = (key: Exclude<keyof ImpactSettings, 'technique'>) =>
  key === 'hardness' || key === 'damping' ? key : 'impact.' + key;
export const sustainId = (key: Timbre) => ['colour','resonance','release'].includes(key) ? key : 'sustain.' + key;

type Groups = Pick<PhysicalSettings, 'contact'|'strings'|'frets'|'material'|'vibration'|'electronics'|'companion'>
  & { articulation: ArticulationSettings };
type PhysicalGroup = Exclude<keyof Groups,'articulation'>;
type NumberKey<T> = { [K in keyof T]-?: NonNullable<T[K]> extends number ? K : never }[keyof T] & string;

// One allowlist for matching, project validation and playback. Never resolve
// arbitrary paths from a project file or write into shared performance cells.
function knob<S extends keyof Groups>(section:S, key:NumberKey<NonNullable<Groups[S]>>, label:string,
  stage:'excitation'|'vibration'|'pickup' = 'vibration', id = section+'.'+key, min=0, max=100, step=1, unit='%') {
  function group(a:ArticulationSettings) {
    return section==='articulation' ? a : a.physical?.[section as PhysicalGroup];
  }
  function get(a:ArticulationSettings):number|undefined {
    const source=group(a);
    if (!source || ('enabled' in source && !source.enabled)) return;
    return Reflect.get(source,key) ?? (section==='frets'? Reflect.get(fretDetailDefaults,key) :
      section==='electronics'? Reflect.get(pickupDetailDefaults,key) : undefined);
  }
  function set(a:ArticulationSettings, value:number):ArticulationSettings {
    const n=Math.max(min, Math.min(max,value));
    if (section==='articulation') return {...a,[key]:n};
    const p=a.physical, source=group(a);
    if (!p || !source) return a;
    const updated={...source,[key]:n,...(section==='material' && {preset:'custom'})};
    return {...a,physical:{...p,[section]:updated}};
  }
  return {section,key,id,label,stage,min,max,step,unit,get,set};
}

export const stringKnobs = [
  knob('articulation','strength','Strike strength','excitation'),
  knob('articulation','position','Playing position','excitation'),
  knob('articulation','buzz','Fret buzz','excitation'),
  knob('articulation','contact','Contact noise','excitation'),
  knob('articulation','friction','Friction','excitation'),
  knob('articulation','legato','Legato strength','excitation'),
  knob('articulation','variation','Articulation variation','excitation'),
  knob('contact','hardness','Contact hardness','excitation','hardness'),
  knob('contact','duration','Contact duration','excitation'),
  knob('contact','displacement','Displacement','excitation'),
  knob('contact','impact','Fret impact','excitation'),
  knob('contact','brightness','Noise brightness','excitation'),
  knob('contact','tail','Noise duration','excitation'),
  knob('contact','releaseNoise','Release noise','excitation'),
  knob('articulation','stiffness','String stiffness'),
  knob('articulation','damping','String damping'),
  knob('material','harmonics','Upper harmonics','vibration','harmonics'),
  knob('material','decay','Harmonic decay','vibration','decay'),
  knob('material','stiffness','Stiffness'),
  knob('material','density','Density'),
  knob('material','damping','Material damping'),
  knob('material','roughness','Roughness'),
  knob('material','hardness','Impact hardness'),
  knob('material','inharmonicity','Inharmonicity'),
  knob('material','resonance','Resonance'),
  knob('strings','gauge','Gauge'),
  knob('strings','action','Action height'),
  knob('strings','sympathy','Sympathy'),
  knob('strings','tension','Tension'),
  knob('strings','scale','Scale length','vibration',undefined,20,40,.1,' in'),
  knob('frets','hardness','Fret hardness'),
  knob('frets','restitution','Restitution'),
  knob('frets','friction','Fret friction'),
  knob('frets','direction','Strike direction'),
  knob('frets','residual','Residual energy'),
  knob('frets','reboundTime','Rebound time'),
  knob('frets','chatter','Fret chatter'),
  knob('frets','texture','Attack texture'),
  knob('vibration','coupling','Bridge coupling'),
  knob('vibration','body','Body tuning'),
  knob('companion','volume','Companion volume'),
  knob('companion','velocity','Companion velocity response'),
  knob('companion','offset','Companion delay','vibration',undefined,0,40,.1,' ms'),
  knob('companion','detune','Companion detune','vibration',undefined,-50,50,.1,' ct'),
  knob('companion','duration','Companion duration','vibration',undefined,20,100),
  knob('companion','damping','Companion damping'),
  knob('companion','attack','Companion attack'),
  knob('companion','release','Companion release'),
  knob('companion','noise','Companion mechanical noise'),
  knob('strings','pickup','Pickup position','pickup','pickup'),
  knob('electronics','blend','Neck blend','pickup'),
  knob('electronics','height','Pickup height','pickup'),
  knob('electronics','angle','Pickup angle','pickup',undefined,-30,30,1,'°'),
  knob('electronics','width','Sensing width','pickup'),
  knob('electronics','magnet','Magnetic pull','pickup'),
  knob('electronics','resonance','Electrical resonance','pickup'),
  knob('electronics','cable','Cable capacitance','pickup',undefined,50,1500,10,' pF'),
  knob('electronics','tone','Pickup tone','pickup'),
  knob('electronics','volume','Pickup volume','pickup'),
  knob('electronics','bridgeDistance','Bridge distance','pickup'),
  knob('electronics','neckDistance','Neck distance','pickup'),
  knob('electronics','bridgeAperture','Bridge aperture','pickup'),
  knob('electronics','neckAperture','Neck aperture','pickup'),
  knob('electronics','bridgeTone','Bridge tone','pickup'),
  knob('electronics','neckTone','Neck tone','pickup'),
  knob('electronics','saturation','Magnetic saturation','pickup')
];
const byId = new Map(stringKnobs.map(k=>[k.id,k]));
export function offsetStrings(a:ArticulationSettings, offsets:Record<string,number>) {
  for (const [id, delta] of Object.entries(offsets)) {
    const field=byId.get(id);
    if (!field || (field.section==='companion' && a.physical?.companion.alternate)) continue;
    const value=field.get(a);
    if (value!==undefined) a=field.set(a,value+delta);
  }
  return a;
}

const fields = new Map<string, ReadonlyMap<string,number>>();
for (const { id } of FAMILIES) {
  fields.set(id + ':sound', new Map([['tone',100]]));
  if (isFretted(id)) fields.set(id + ':material', new Map(stringKnobs
    .filter(k=>k.section!=='electronics' || id==='bass' || id==='electric').map(k=>[k.id,k.max-k.min])));
  if (isSustained(id)) fields.set(id + ':sustained', new Map(timbreKeys.map(k=>[sustainId(k),100])));
  const struck = STRUCK_FAMILIES.find(f => f === id);
  if (struck) fields.set(id + ':impact', new Map(impactControls(struck).map(([k])=>[impactId(k),100])));
}

export function readNoteColour(raw: unknown): NoteColour {
  const invalid = (): never => { throw Error('Invalid note colour settings.'); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
  const { profile, offsets } = raw as NoteColour;
  const keys = fields.get(profile);
  if (!keys || !offsets || typeof offsets !== 'object' || Array.isArray(offsets)) return invalid();
  const entries = Object.entries(offsets);
  if (!entries.length || entries.some(([name, n]) => !Number.isFinite(n) || Math.abs(n) > (keys.get(name) ?? -1)))
    return invalid();
  return { profile, offsets: Object.fromEntries(entries) };
}
