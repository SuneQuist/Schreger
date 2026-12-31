import type { MotionReport } from './attack-motion';
import type { Colour } from './reference';
import type { Priorities } from './match-objectives';

const bound=(n:number,cap:number)=>Math.max(-cap,Math.min(cap,n));

// Use signed power ratios at the sustained crossing. A late deficit is not
// evidence for raising the whole attack. Change the earlier pulse separately
// from the second accent, and also test their interaction.
export function earlyMoves(report:MotionReport):Colour[]{
  const a=report.a.gates.find(g=>g.percent===10),b=report.b.gates.find(g=>g.percent===10);
  if(!a||!b||!report.a.strike||report.a.strike.fallback)return [];
  const trust=report.a.strike.confidence;
  const ratio=(x:number,y:number)=>trust*bound(10*Math.log10((x+.4)/(y+.4)),6);
  const front:Colour={},pulse:Colour={},later:Colour={};
  if(a.full&&b.full){
    const shift=ratio(a.full.first15-a.full.first10,b.full.first15-b.full.first10);
    if(Math.abs(shift)>.12)later.strikeLift=shift;
  }
  for(const band of ['mid','high'] as const){
    const x=a[band],y=b[band];
    if(!x||!y)continue;
    const prefix=band==='mid'?'mid':'air';
    const gain=ratio(x.first10,y.first10);
    const second=ratio(x.first15-x.first10,y.first15-y.first10);
    if(Math.abs(gain)>.1){
      pulse[prefix+'Pulse']=gain;
      front[prefix+'Front']=.7*gain;
      // Widen toward the second 5 ms only when it needs more gain.
      pulse[prefix+'Hold']=bound(.65*(ratio(x.first10-x.first5,y.first10-y.first5)-ratio(x.first5,y.first5)),3);
    }
    const change=second-(later.strikeLift??0);
    if(Math.abs(change)>.12)later[prefix+'Second']=bound(change,5);
  }
  return [pulse,front,{...pulse,...later},{...front,...later},later];
}

// Probe the largest sustained discrepancies both alone and together. Levels
// remain measurable when phase is unreliable. Do not extrapolate late phase
// from a single early window or from a missing fundamental.
export function pathMoves(r:MotionReport,level:boolean,phase:boolean):Colour[]{
  const paths=new Map<number,{weight:number;gains:Colour;angles:Colour}>();
  for(const w of r.partialScore?.windows??[]){
    const part=w.endMs<=80?'Start':w.endMs<=140?'Body':'End';
    const row=paths.get(w.h)??{weight:0,gains:{} as Colour,angles:{} as Colour};
    if(level&&w.confidence>0){
      const db=bound(-w.deltaDb*w.confidence,9);
      row.weight+=Math.abs(db)/9;
      if(Math.abs(db)>.12)row.gains['arc'+part+w.h]=db;
    }
    if(phase&&w.degrees!==null&&w.phaseConfidence>0){
      const turn=bound(-w.degrees*w.phaseConfidence,100);
      row.weight+=Math.abs(turn)/135;
      if(Math.abs(turn)>2)row.angles['turn'+part+w.h]=turn;
    }
    paths.set(w.h,row);
  }
  const ranked=[...paths.values()].sort((a,b)=>b.weight-a.weight);
  if(!ranked.length)return [];
  const gains=Object.assign({},...ranked.map(p=>p.gains));
  const angles=Object.assign({},...ranked.map(p=>p.angles));
  const top=ranked[0];
  return [top.gains,gains,{...top.gains,...top.angles},{...gains,...angles},angles];
}

// Retain only a small, diverse set. Scores are used to choose starting
// points, never to override the final protected and regularized ranking.
export function branchCosts(error:number,c:Priorities,p:Priorities) {
  function focus(keys:(keyof Priorities)[]){
    const weight=keys.reduce((s,k)=>s+p[k],0);
    return weight ? .45*error+.55*keys.reduce((s,k)=>s+p[k]*c[k],0)/weight : error;
  }
  return {strike:focus(['energyTiming','contactWave','contact','attack']),
    sustain:focus(['harmonics','phaseEvolution','ringTexture','noise'])};
}
