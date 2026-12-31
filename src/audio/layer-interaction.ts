// The relative spectrum can lose a band merely because the fundamental
// grew. Require cancellation in absolute stereo power as well.
export type Interaction = {
  interaction:number; deficit:number; balance:number; floor:number;
};
export type ZoneProbe = {key:number; evidence?:{
  zone:number;recombination:number;interaction?:Array<Interaction|undefined>;
  mix:number[];residual:number[][];
}};

// Counterfactual at the centre of one fitted band. Normalize model power
// to one and recover the real cross term from the measured power ratio.
// If the model dominates, reducing its boost can deepen the null instead.
// Reject that direction at either audition strength. No new audio filter.
export function liftsBand(m:Interaction,mix:number,gain:number){
  if(!(gain>0&&gain<=6&&mix>=0&&mix<=1.5))return false;
  const sample=10**(m.balance/10);
  const cross=(1+sample)*(10**(m.interaction/10)-1);
  return [.65,1].every(amount=>{
    const v=10**(mix*amount/20),w=10**(-gain*amount/20);
    const normal=sample*v*v+1+cross*v;
    const reduced=sample*v*v+w*w+cross*v*w;
    return normal>0&&reduced>normal*10**(.25/10);
  });
}

export function modelSustain(rows:ZoneProbe[]){
  // Index by the local contiguous sample group, never by pitch. A change
  // of velocity on the same key can veto a fit but cannot corroborate it.
  const neutral=Array<number>(8).fill(0);
  for(const zone of new Set(rows.map(r=>r.evidence?.zone))){
    if(zone===undefined||!Number.isInteger(zone)||zone<0||zone>=neutral.length)continue;
    const probes=rows.filter(r=>r.evidence?.zone===zone);
    if(new Set(probes.map(r=>r.key)).size<2)continue;
    const supported=[2,3,4].filter(h=>probes.every(({evidence:e})=>{
      const m=e?.interaction?.[h-2];
      return !!m && !!e && e.recombination>=0 && e.recombination<.04 &&
        [m.interaction,m.deficit,m.balance,m.floor].every(Number.isFinite) &&
        m.interaction<=-6 && m.deficit>=4 && Math.abs(m.balance)<=6 && m.floor> -36;
    }));
    if(supported.length!==1)continue;
    const h=supported[0],i=h-2;
    if(probes.every(({evidence:e})=>e&&liftsBand(e.interaction![i]!,e.mix[1],e.residual[1][i])))
      neutral[zone]=h;
  }
  return neutral.some(Boolean)?neutral:undefined;
}
