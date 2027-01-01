import { catalogOptions, type CatalogBank, type InstrumentOption } from './catalog';
import { suggestedFamily } from './families';
import { type InstrumentProfile, regionFor } from './instrument-profile';
import { familyOf } from './modelling';
import { clamp, patchId, type Note, type Track } from './project';
import { guidanceFor } from './reference-guidance';
import { presetAllowed, withPreset } from '../audio/preset-selection';
import type { PerformanceRole } from './reconstruct-score';

function identity(name:string){
  return name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
}
function speciality(name:string){
  return identity(name).match(/\b(pizz\w*|trem\w*|slap\w*|mute\w*|harmonic\w*|dist\w*|arco|sul|spicc\w*|stacc\w*|fretless|sfx|reverse|swell)\b/)?.[0]?.slice(0,4);
}
export function presetGuard(t:Track){
  if(t.variation||t.articulation?.physical?.companion.alternate||
      Object.values(t.modelling?.strings??{}).some(s=>s?.physical?.companion.alternate))return 'Bank-specific layer';
  if(t.stringTiming||t.stringTimings?.length||t.reconstruction?.notes.length||
     t.intelligence?.decisions?.some(d=>d.choice==='keep'))return 'Saved performance references the current preset';
  if(t.enhancement||t.fingerprint||t.gestureTones||t.notes.some(n=>n.protected||n.autoKept||n.pianoBalance||n.fingerprint))
    return 'Protected or preset-specific treatment';
  return '';
}

// Catalogue identity precedes any audio rating. A common program number
// alone is unsafe for arbitrary imported banks. Keep one slot per library
// before adding variants, and always measure the currently chosen patch.
export function candidatePresets(t:Track,banks:readonly CatalogBank[]):InstrumentOption[]{
  const current=t.instrument,id=patchId(current),name=identity(current.name),family=familyOf(t);
  const known={id,instrument:current,bankName:banks.find(b=>b.id===(current.bankId??'generaluser'))?.name??'Current bank'};
  const names=new Set(name.split(' ').filter(x=>x.length>3));
  const others=catalogOptions(banks).flatMap(o=>{
    const patch=o.instrument,other=identity(patch.name);
    if(o.id===id||!presetAllowed(t,patch,'family')||suggestedFamily(patch)!==family||
        speciality(other)!==speciality(name))return [];
    const exact=other===name,program=patch.program===current.program;
    if(family==='other'&&!exact)return [];
    const common=other.split(' ').some(x=>names.has(x));
    if(!exact&&!program&&!(common&&['keys','piano','voice','bass'].includes(family)))return [];
    if(['bowed','reed','brass','flute'].includes(family)&&!common&&!exact)return [];
    if(current.isDrum&&!program)return [];
    return [{o,value:Number(exact)*8+Number(program)*4+Number(common)*2+Number(patch.bankMSB===current.bankMSB)}];
  }).sort((a,b)=>b.value-a.value||a.o.id.localeCompare(b.o.id));
  const selected:InstrumentOption[]=[known],seen=new Set([current.bankId??'generaluser']);
  for(const {o} of others){
    const bank=o.instrument.bankId??'generaluser';
    if(!seen.has(bank)){selected.push(o);seen.add(bank);}
  }
  for(const {o} of others)if(!selected.includes(o))selected.push(o);
  return selected.slice(0,4);
}

export function chosenPreset(t:Track,option:InstrumentOption,profile:InstrumentProfile){
  if(option.id===patchId(t.instrument))return t;
  if(presetGuard(t)||!presetAllowed(t,option.instrument,'family')||profile.patch!==option.id||
      profile.family!==familyOf(t))throw Error('This performance needs its original preset.');
  const next=withPreset(t,option.instrument);
  if(next.intelligence)next.intelligence={...next.intelligence,profile};
  return next;
}
export function zoneTargets(notes:readonly Note[]){
  // Inspect velocity extremes at each used pitch, plus the median and one
  // example of each exact velocity if the complete set stays bounded.
  const pitches=new Map<number,Set<number>>();
  for(const n of notes)if(n.velocity>0){
    const set=pitches.get(n.key)??new Set<number>();
    set.add(n.velocity);pitches.set(n.key,set);
  }
  const exact=Array.from(pitches.values()).reduce((a,s)=>a+s.size,0)<=384;
  const points=[...pitches].flatMap(([key,velocities])=>{
    const v=[...velocities].sort((a,b)=>a-b);
    const chosen=exact||v.length<4?v:[v[0],v[v.length>>1],v[v.length-1]];
    return chosen.map(velocity=>({key,velocity}));
  });
  return {points,exact};
}

const mean=(a:number[])=>a.reduce((s,n)=>s+n,0)/Math.max(1,a.length);
export function fitPreset(track:Track,notes:readonly Note[],role:PerformanceRole,profile:InstrumentProfile,tempo:number){
  const n=notes.filter(x=>x.velocity);
  const touched=n.filter(x=>regionFor(profile,x.key,x.velocity));
  const map=new Map<number,typeof profile.regions>();
  for(const r of profile.regions){
    const list=map.get(r.key)??[];list.push(r);map.set(r.key,list);
  }
  const ranges=[...map.values()].filter(rs=>rs.length>1).map(rs=>{
    const levels=rs.sort((a,b)=>a.velocity-b.velocity);
    return levels.at(-1)!.level-levels[0].level;
  });
  const dynamics=mean(ranges);
  let min=127,max=0,repeated=0,short=0,long=0,articulated=0;
  for(const [i,note] of n.entries()){
    if(n[i-1]?.key===note.key)repeated++;
    if(note.articulation&&note.articulation!=='normal'||note.actions)articulated++;
    if(note.duration<tempo*.4)short++;
    if(note.duration>tempo*1.25)long++;
    min=Math.min(min,note.velocity);max=Math.max(max,note.velocity);
  }
  const hint=guidanceFor(track);
  const targetAttack=(role==='melody'?19:role==='percussion'?7:26)*(1-.5*short/Math.max(1,n.length))*
    (1-.32*(hint?.attack??0)*(hint?.confidence??0));
  const targetDynamics=clamp(7+(max-min)*.12+(hint?.dynamics??0)*2,6,19);
  const attack=mean(profile.regions.map(r=>r.attackMs));
  const sustain=mean(profile.regions.map(r=>r.decayDb));
  const release=mean(profile.regions.map(r=>r.releaseDb));
  const repeat=mean(profile.regions.map(r=>r.repeat));
  const voices=mean(profile.regions.map(r=>r.voices));
  const layers=profile.regions.filter(r=>r.low>1||r.high<127).length/profile.regions.length;
  const supported=profile.regions.filter(r=>r.body||r.strike).length;
  const coverage=touched.length/Math.max(1,n.length);
  const bright=mean(profile.regions.map(r=>r.centroid));
  const held=long/Math.max(1,n.length),quick=short/Math.max(1,n.length);
  const technique=articulated/Math.max(1,n.length);
  // Score differences in level *within a key*, never absolute output.
  // Tonal balance is a weak role prior. Native loudness is excluded.
  const score=100 - (1-coverage)*15-(1-profile.confidence)*13
    -Math.min(14,Math.abs(attack-targetAttack)*(.16+technique*.08))
    -Math.min(12,Math.abs(dynamics-targetDynamics)*.84)
    -Math.min(8,Math.max(0,-sustain-8))*held
    -Math.min(5,Math.max(0,release+18)*.22)*quick
    -Math.min(4,Math.max(0,voices-2)*.8)
    -Math.max(0,repeat-.92)*65*repeated/Math.max(1,n.length)
    -Math.max(0,technique-layers)*3
    -Math.min(3,role==='melody'?Math.max(0,400-bright)/130:role==='accompaniment'?Math.max(0,bright-2600)/640:0)
    +Math.min(1,supported*.15);
  return {score:Math.round(clamp(score,0,100)*10)/10,attack,dynamics,coverage,voices,release,repeat,
    sustain,layers,bright,supported,technique,confidence:profile.confidence};
}
