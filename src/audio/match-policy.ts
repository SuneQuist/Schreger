import type { Track } from '../core/project';
import type { Fingerprint } from '../core/fingerprint';
import { matchFields, type MatchDepth, type MatchScope, type MatchField } from './match-fields';
import { defaultPriorities, motionKeys, objectiveKeys, type Priorities } from './match-objectives';
import type { Colour } from './reference';

export const strategies = {
  balanced:'Balanced', physical:'Physical model', closest:'Closest match',
  preserve:'Preserve instrument', performance:'Performance only', effects:'Effects only'
};
export type MatchStrategy=keyof typeof strategies;
export const isInsert=(f:MatchField)=>f.stage==='effects'||f.stage==='mix'||f.panel==='Sound';
export function searchFields(track:Track,depth:MatchDepth,scope:MatchScope,modelOnly=false,
  strategy:MatchStrategy='balanced',live=false) {
  return matchFields(track,depth,scope,modelOnly).filter(f=>{
    if(depth!=='deep') return true;
    // Ambient sound, echo and stereo texture aren't reliable evidence
    // of what was played in a live take. Keep the existing routing intact.
    if(live && /^(sound\.(reverb|chorus|echo)|effects\.(room|noise|brightness|tail|grain|drift))$/.test(f.id)) return false;
    if(strategy==='effects') return isInsert(f);
    if(strategy==='performance') return f.id!=='impact.mass' && f.note && (f.stage==='excitation'||/^(articulation\.damping|release|damping)$/.test(f.id))
      && !/variation$/i.test(f.id);
    if(strategy==='physical') return !isInsert(f) && f.stage!=='shaping' && f.id!=='model.blend' &&
      !/^(contour\.|fingerprint\.|companion\.)/.test(f.id) && !/variation$/i.test(f.id);
    return true;
  });
}

// Keep weights fixed throughout a search. Never let a trial win by
// reducing its own pitch confidence or masking a noisy part of the target.
export function effectiveWeights(input:Partial<Priorities>,live:boolean,confidence:number):Priorities {
  const values={...defaultPriorities};
  for(const k of objectiveKeys){
    const value=input[k]??values[k];
    values[k]=Number.isFinite(value)?Math.min(100,Math.max(0,value)):0;
  }
  if(input.ring!==undefined && input.timing!==undefined && motionKeys.every(k=>input[k]===undefined))
    for(const k of motionKeys)values[k]=0;
  if(input.phaseEvolution!==undefined&&input.ringTexture===undefined)values.ringTexture=0;
  if(live) {
    const pitch=.35+.65*Math.max(0,Math.min(1,confidence));
    values.fundamental*=pitch;
    values.harmonics*=pitch;
    values.body*=pitch;
    values.lowPhase*=.55*pitch;
    values.phaseEvolution*=.55*pitch;
    values.contactWave*=.5;
    values.ringTexture*=.35;
    values.energyTiming*=.8;
    values.peaks*=.75;
    values.contact*=.7;
    values.decay*=.5+.5*pitch;
    values.waveform*=.4*pitch;
    values.noise*=.35;
    values.brightness*=.8;
    values.temporal*=.8;
  }
  return values;
}

export function printRisk(print?:Fingerprint) {
  if(!print?.blend) return {cost:0,pairs:0};
  const modes=[...print.modes].sort((a,b)=>a.hz-b.hz);
  let cost=0, pairs=0;
  modes.forEach((m,i)=>{
    const a=modes[i-1];
    // Larger penalties for very narrow, high-gain resonances, and
    // alternating boosts and cuts separated by less than a third octave.
    cost+=.00055*(m.db/12)**4*(1+(m.q/25)**2);
    if (!a || a.db*m.db>=0) return;
    const spacing=Math.log2(m.hz/a.hz);
    const strength=Math.abs(m.db-a.db);
    if (strength>=12 && spacing<=1/3) pairs++;
    cost+=.003*(strength/24)**2*Math.exp(-spacing*4);
  });
  return {cost:cost*(print.blend/100)**2,pairs};
}

export function regularization(track:Track,fields:MatchField[],initial:Colour[],values:Colour[],
  amount:number,strategy:MatchStrategy) {
  let drift=0,edges=0,complexity=0;
  const limits=new Set<string>();
  for (const f of fields) {
    const position=(v:number)=>f.log ? Math.log(v/f.min)/Math.log(f.max/f.min) : (v-f.min)/(f.max-f.min);
    let count=0, movement=0, extreme=0, changed=0;
    values.forEach((row,i)=>{
      if(!(f.id in row))return;
      count++;
      const x=position(row[f.id]), y=position(initial[i][f.id]);
      if(x>=1-1e-8||x<=1e-8)limits.add(f.id);
      if(x===y)return;
      changed++;
      movement+=(x-y)**2;
      // Do not punish a neutral bypass, or charge twice for fingerprint gains.
      if(f.id.startsWith('fingerprint.') || (f.min===0 && x===0 && (isInsert(f)||f.id.endsWith('.blend'))))return;
      const excess=(v:number)=>Math.max(0,Math.abs(2*v-1)-.84)/.16;
      extreme+=Math.max(0,excess(x)**2-excess(y)**2);
    });
    if(!count)continue;
    drift+=.004*movement/count;
    edges+=.0007*extreme/count;
    complexity+=.00012*changed/count;
  }
  const bank=printRisk(track.fingerprint);
  const local=track.notes.filter(n=>n.fingerprint).map(n=>printRisk(n.fingerprint));
  const resonance=bank.cost+local.reduce((n,r)=>n+r.cost,0)/(local.length||1);
  const pairs=bank.pairs+local.reduce((n,r)=>n+r.pairs,0);
  const factor=Math.min(100,Math.max(0,amount))/100*(strategy==='preserve'?3:strategy==='closest'?.2:1);
  const terms={movement:drift*factor,limits:edges*factor,complexity:complexity*factor,resonance:resonance*factor};
  return {terms,total:Object.values(terms).reduce((a,b)=>a+b,0),limits:[...limits],pairs};
}
