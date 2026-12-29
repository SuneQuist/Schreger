// Numeric profiles only. Never persist an audio buffer or an analysis frame.
export interface Resonance {
  hz:number; db:number; q:number; decay:number; sensitivity:number; follow:number; key:number;
}
export interface Fingerprint { blend:number; count:number; keys:number[]; modes:Resonance[] }
export const excitationControls = [
  ['blend','Excitation blend','Mix in the new physical contact or sample attack. Zero preserves the original response.'],
  ['stiffness','Contact stiffness','How firmly the playing surface resists compression.'],
  ['grip','Grip','How strongly the player holds the surface before letting go.'],
  ['pull','Pull or pressure','The initial displacement, impact energy or sustained pressure.'],
  ['speed','Release speed','How quickly the finger, hammer or tongue lets the sound through.'],
  ['width','Contact width','Wider contact distributes the force and softens upper harmonics.'],
  ['angle','Release angle','Direction of the force and its balance across vibration modes.'],
  ['friction','Surface friction','Drag during contact and movement.'],
  ['residual','Residual contact','How long the playing surface continues to touch the instrument.']
] as const;
export type ExcitationKey=typeof excitationControls[number][0];
export type Excitation=Record<ExcitationKey,number>;
export const neutralExcitation:Excitation={blend:0,stiffness:50,grip:50,pull:50,speed:50,width:50,angle:50,friction:50,residual:50};

function record(raw:unknown) {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw Error('Expected numerical instrument settings.');
  return raw as Record<string,unknown>;
}
function bounded(x:unknown,lo:number,hi:number,integer=false) {
  if (typeof x!=='number'|| !Number.isFinite(x) || x<lo || x>hi || (integer&&!Number.isInteger(x)))
    throw Error('Invalid excitation or resonance value.');
  return x;
}
export function readFingerprint(raw:unknown):Fingerprint {
  const x=record(raw);
  if (!Array.isArray(x.keys)||!x.keys.length||x.keys.length>128||!Array.isArray(x.modes)||x.modes.length>10)
    throw Error('Invalid resonance profile.');
  const keys=[...new Set(x.keys.map(k=>bounded(k,0,127,true)))];
  return {blend:bounded(x.blend,0,100),count:bounded(x.count,keys.length,1000000,true),keys,
    modes:x.modes.map(row=>{
      const r=record(row);
      return {hz:bounded(r.hz,35,18000),db:bounded(r.db,-12,12),q:bounded(r.q,.4,50),
        decay:bounded(r.decay,5,1200),sensitivity:bounded(r.sensitivity,0,100),
        follow:bounded(r.follow,0,100),key:bounded(r.key,0,127,true)};
    })};
}
export function readExcitation(raw:unknown, offsets=false):Partial<Excitation>|undefined {
  const x=record(raw), values:Partial<Excitation>={};
  for (const [k] of excitationControls) {
    if (!Object.hasOwn(x,k)) continue;
    const value=bounded(x[k],offsets?-100:0,100);
    if(value!==(offsets?0:neutralExcitation[k])) values[k]=value;
  }
  return Object.keys(values).length ? values : undefined;
}
export function excitationValue(k:ExcitationKey,settings?:Partial<Excitation>,offsets?:Partial<Excitation>) {
  return Math.max(0,Math.min(100,(settings?.[k]??neutralExcitation[k])+(offsets?.[k]??0)));
}
export function resolveExcitation(settings?:Partial<Excitation>,offsets?:Partial<Excitation>):Excitation|undefined {
  if (!excitationValue('blend',settings,offsets)) return;
  const out={...neutralExcitation};
  for(const [k] of excitationControls) out[k]=excitationValue(k,settings,offsets);
  return out;
}
