import type { Family } from './families';

// Time values use milliseconds from the actual attack, never musical ticks.
// An absent member requests the original instrument behaviour.
export interface Expression {
  family?: Family;
  attack?: string;
  pressure?:number;
  delay?:number;
  fade?:number;
  curve?:'linear'|'smooth'|'snap';
  release?:'natural'|'ring'|'gradual'|'choke'|'finger';
  releaseMs?:number;
  vibrato?:number;
  tremolo?:number;
  harmonic?:number;
  growl?:number;
  onset?:number;
  span?:number;
  rate?:number;
  legato?:boolean;
  fingerMute?:boolean;
}
export const attacks: Partial<Record<Family,readonly string[]>> = {
  bowed:['Bow','Pizzicato'], brass:['Breath','Tongue'], reed:['Breath','Tongue'], flute:['Breath','Tongue'],
  freeReed:['Bellows','Accent'], voice:['Vowel','Aspirate'], synth:['Gate','Pluck'],
  piano:['Hammer','Soft hammer'], keys:['Hammer','Soft hammer'],
  metal:['Mallet','Stick'], drums:['Strike','Ghost','Brush','Rim']
};

export function readExpression(input:unknown):Expression {
  const fail=()=>{throw Error('Invalid note expression.');};
  if (!input || typeof input!=='object' || Array.isArray(input)) return fail();
  const e=input as Expression, result:Expression={};
  if (e.family!==undefined || e.attack!==undefined) {
    if(typeof e.family!=='string' || !Object.hasOwn(attacks,e.family) ||
      !e.attack || !attacks[e.family]?.includes(e.attack)) return fail();
    result.family=e.family;
    result.attack=e.attack;
  }
  for(const key of ['pressure','delay','fade','vibrato','tremolo','harmonic','growl','onset','span','rate','releaseMs'] as const) {
    const n=e[key];
    if(n===undefined) continue;
    const max=key==='rate'?16:key==='delay'||key==='span'||key==='onset'?30000:key==='fade'||key==='releaseMs'?5000:100;
    if(!Number.isFinite(n)||n<(key==='rate'?.5:0)||n>max) return fail();
    result[key]=n;
  }
  if(e.curve!==undefined){
    if(!['linear','smooth','snap'].includes(e.curve)) return fail();
    result.curve=e.curve;
  }
  if(e.release!==undefined){
    if(!['natural','ring','gradual','choke','finger'].includes(e.release)) return fail();
    result.release=e.release;
  }
  for(const k of ['legato','fingerMute'] as const) {
    if(e[k]===undefined) continue;
    if(typeof e[k]!=='boolean') return fail();
    result[k]=e[k];
  }
  return result;
}
export function curveAt(t:number, curve?:Expression['curve']) {
  t=Math.max(0,Math.min(1,t));
  return curve==='snap'?1-(1-t)**4:curve==='linear'?t:t*t*(3-2*t);
}
