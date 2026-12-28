import type { Family } from './families';
import type { Track } from './project';

export const SUSTAINED = ['bowed','brass','reed','flute','freeReed','voice','synth'] as const;
export type SustainedFamily=typeof SUSTAINED[number];
export function isSustained(f:Family): f is SustainedFamily {return SUSTAINED.some(x=>x===f);}
export interface Sustained {
  family:SustainedFamily;
  enabled:boolean;
  blend:number;
  drive:number;
  colour:number;
  shape:number;
  noise:number;
  resonance:number;
  motion:number;
  release:number;
}
export type Timbre=Exclude<keyof Sustained,'family'|'enabled'|'blend'>;
export const timbreKeys:Timbre[]=['drive','colour','shape','noise','resonance','motion','release'];
const defaults:Record<SustainedFamily,readonly number[]>={
  bowed:[58,66,34,24,58,35,46], brass:[67,54,51,17,59,12,23], reed:[52,57,38,19,64,18,30],
  flute:[52,30,53,38,44,21,24], freeReed:[60,40,47,18,65,21,30],
  voice:[53,60,55,22,78,43,38], synth:[58,74,32,8,32,18,48]
};
export function defaultSustained(family:SustainedFamily):Sustained {
  const [drive,colour,shape,noise,resonance,motion,release]=defaults[family];
  return {family,enabled:true,blend:50,drive,colour,shape,noise,resonance,motion,release};
}
export function readSustained(family:Family,data:unknown):Sustained {
  const raw=data as Sustained;
  if(!isSustained(family)||!raw||raw.family!==family||typeof raw.enabled!=='boolean') throw Error('Invalid voice model.');
  const result=defaultSustained(family);
  result.enabled=raw.enabled;
  for(const k of ['blend',...timbreKeys] as const) {
    if(!Number.isFinite(raw[k]) || raw[k]<0 || raw[k]>100) throw Error('Invalid voice setting.');
    result[k]=raw[k];
  }
  return result;
}
export function withSustained(t:Track, value:Sustained):Track {
  return {...t,modelling:{...t.modelling,sustained:{...t.modelling?.sustained,[value.family]:value}}};
}
