import { type Project, type Track, PPQ } from '../core/project';
import { enhancementProbes } from './enhancement';
import { instrumentProbe, single, example } from './layer-session';
import { buildPlan } from './plan';

// Plan only five notes at each measured key. Rank the *scheduled* sustain
// first so a muted, edited or ineligible stroke cannot be advertised as a
// demonstration of the stored fit. No new analysis or rendering is needed.
function chooseEnding(t:Track,exercise:(ending?:number,velocity?:number)=>Project){
  const e=t.enhancement,r=e?.recovery;
  if(!e?.enabled||!e.amount||!r||t.variation||r.kind!==instrumentProbe(t))return;
  let best:Project|undefined,tail=0,body=0;
  for(const key of [r.center,r.center-4,r.center+3]){
    // A splitter may choose another sample just above the measured touch.
    // Keep the 98 comparison where supported, otherwise use the probe's 96.
    const zone=r.partials?.zones[key-r.center+4];
    const candidate=exercise(key,zone&&(98<zone[1]||98>zone[2])?96:98);
    const hits=buildPlan(candidate,false,e.digest).events.filter(x=>x.on&&!x.companion);
    const last=hits.at(-1),c=last?.touch?.contour;
    if(last?.key!==key||!c)continue;
    const sustain=Math.hypot(c.autoTail||0,c.autoSustainMix||0,c.autoEnd2||0,c.autoEnd3||0,c.autoEnd4||0);
    const ring=Math.hypot(c.autoBody||0,c.autoMix||0,c.autoH2||0,c.autoH3||0,c.autoH4||0);
    if(sustain>tail||(sustain===tail&&ring>body)){
      best=candidate;
      tail=sustain;
      body=ring;
    }
  }
  return best;
}

// Choose the score before removing enhancement. Both sides start with a
// protected control at the ending's key and velocity when recovery is active.
// Dry and variation-only profiles keep the familiar repeat exercise.
export function phrase(t:Track,enabled:boolean):Project {
  const defaultKey=enhancementProbes(t.instrument)[1].key,gesture=instrumentProbe(t);
  const exercise=(ending?:number,velocity=98)=>{
    const center=ending===undefined?defaultKey:t.enhancement?.recovery?.center??defaultKey;
    const base=single(t);
    const keys=[ending??center,center,center,center+2,ending??center+5];
    const velocities=[ending===undefined?74:velocity,103,103,87,velocity];
    base.notes=keys.map((key,i)=>({key,id:'touch-'+i,start:i*PPQ/2,velocity:velocities[i],
      duration:i===4?PPQ*1.6:Math.round(PPQ*.39),...(gesture&&{articulation:gesture}),
      ...(i===0&&ending!==undefined&&{protected:true})}));
    return example([base]);
  };
  const session=chooseEnding(t,exercise)??exercise();
  if(!enabled)delete session.tracks[0].enhancement;
  return session;
}
export const phraseLength=2.28;
