import { DEFAULT_ARTICULATION } from '../core/articulation';
import { type Project, type Track, PPQ } from '../core/project';
import { familyOf } from '../core/modelling';
import { isFretted } from '../core/families';
import { enhancementProbes } from './enhancement';
import { isolate, type Stem } from './stem';

export type Gesture='pick'|'pop';
export type LayerReading={key:number; velocity:number; sample:number[]; model:number[]; hybrid:number[];evidence?:import("./body-analysis").Evidence};
export function instrumentProbe(t:Track):Gesture|undefined {
  const name=t.instrument.name, f=familyOf(t);
  if(!isFretted(f)||t.instrument.isDrum||/synth|analog|saw|square|mute|warm|dark|soft|nylon|pad\b|lead\b|distort|overdriv|808|303/i.test(name))return;
  if(f==='bass' && /slap|pop/i.test(name))return 'pop';
  if(/pick|steel/i.test(name))return 'pick';
}

export function single(t:Track):Track{
  return {...t,intelligence:undefined,muted:false,solo:false,sections:undefined,automation:undefined,notes:[]};
}
export function example(tracks:Track[]):Project{
  return {version:2,name:'Preset audition',tracks,bpm:120,timeSignature:[4,4],bars:3,masterVolume:65,seed:12345};
}

export function calibration(track:Track,kind:Gesture,path:'sample'|'current'|Stem) {
  const c=enhancementProbes(track.instrument)[1].key;
  const base=single(track),settings=base.articulation??DEFAULT_ARTICULATION;
  // Three keys at one touch, three touches at one key. Near neighbours
  // check for abrupt changes of sample within the interpolation intervals.
  const probes=[[c-4,96],[c,96],[c+3,96],[c,78],[c,114],[c-3,96],[c+1,96]];
  // If the highest harmonic straddles the low-band reference edge,
  // corroborate the remaining partials on an adjacent upper key.
  if(4.5*440*2**((c+3-69)/12)>1000)probes.push([c+2,96]);
  const part:Track={...base,id:'layer',enhancement:undefined,autoPerformance:undefined,feel:undefined,
    mixEffects:undefined,gestureTones:undefined,sound:{...base.sound,reverb:0,echo:0,chorus:0},
    articulation:path==='sample'?undefined:settings,
    notes:probes.map(([key,velocity],i)=>({id:'probe-'+i,articulation:path==='sample'?undefined:kind,
      key,velocity,duration:Math.round(PPQ*.43),start:PPQ*i}))};
  return example([path==='sample'||path==='current'?part:isolate(part,path)]);
}
