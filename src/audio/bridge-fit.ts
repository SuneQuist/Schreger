import type { MotionReport } from './attack-motion';
import type { Colour } from './reference';
import type { RingComparison } from './ring-analysis';

const hundredth=(x:number)=>Math.round(100*x)/100;

// A dip is useful only when both of its bordering peaks are already
// present. Retuning a missing peak is a separate job for mode-fit.
function valley(rows:RingComparison,pitch:number):Colour|undefined{
  let best:Colour|undefined,score=0;
  for(const row of rows){
    const w=row.windows.find(x=>x.startMs===80);
    if(!w?.b)continue;
    const {a,b}=w;
    const resolution=1000/(w.endMs-w.startMs);
    const peaks=[...a.peaks].sort((x,y)=>x.hz-y.hz);
    for(const d of a.dips){
      if(d.depthDb<6||d.confidence<.4)continue;
      const gapRatio=hundredth(d.hz/pitch);
      if(gapRatio<1||gapRatio>128)continue;
      const i=peaks.findIndex(p=>p.hz>d.hz);
      if(i<=0)continue;
      const left=peaks[i-1],right=peaks[i];
      const span=right.hz-left.hz;
      if(span<3*resolution||span<.16*pitch)continue;
      const near=(hz:number)=>b.peaks.some(q=>q.confidence>=.35&&
        Math.abs(q.hz-hz)<Math.min(.22*span,.5*resolution+.004*hz));
      if(!near(left.hz)||!near(right.hz))continue;
      const found=b.dips.filter(q=>q.hz>left.hz&&q.hz<right.hz);
      const missing=d.depthDb-Math.max(0,...found.map(q=>q.depthDb));
      if(missing<2)continue;
      const merit=missing*d.confidence*Math.sqrt(left.share*right.share)*10**(a.levelDb/20);
      if(merit<=score)continue;
      score=merit;
      // Bound the skirt by the distance to the closer peak so the notch
      // does not pull down a neighbouring line when a dip is off centre.
      const width=Math.min(.65*span,1.55*(d.hz-left.hz),1.55*(right.hz-d.hz));
      best={gapRatio,gapWidth:hundredth(Math.max(.1,Math.min(3,width/pitch))),
        gapDepth:-Math.min(18,Math.round(missing*1.25))};
    }
  }
  return best;
}

function coupling(rows:RingComparison):Colour[]{
  const mid=rows.find(x=>x.band==='mid');
  if(!mid?.a.bridge||!mid.b.bridge)return [];
  const candidates:{score:number;plan:Colour}[]=[];
  for(const target of mid.a.bridge){
    const take=mid.b.bridge.find(b=>b.ratio===target.ratio);
    if(!take||Math.abs(target.levelDb-take.levelDb)>9)continue;
    // A lower floor under the same prominent lines suggests that some
    // of their energy can be redistributed into neighbouring frequencies.
    const missing=target.flatnessDb-take.flatnessDb;
    if(missing<2)continue;
    const score=missing*10**(target.levelDb/32);
    const bridgeMotion=Math.min(80,Math.round(5*missing));
    candidates.push({score,plan:{bridgeRatio:target.ratio,bridgeMotion}});
  }
  return candidates.sort((x,y)=>y.score-x.score).slice(0,2).map(x=>x.plan);
}

// Absolute contour targets, including an independently testable version
// of each move. Rendering and lock checks remain with the search.
export function bridgePlans(report:MotionReport|undefined,key:number):Colour[]{
  const rows=report?.ringing;
  if(!rows?.length||!Number.isFinite(key)||key<0||key>127)return [];
  const motion=coupling(rows);
  const gap=valley(rows,440*2**((key-69)/12));
  if(!gap)return motion;
  const narrow={...gap,gapWidth:hundredth(Math.max(.1,.7*gap.gapWidth))};
  if(!motion.length)return [gap,narrow];
  return [{...motion[0],...gap},motion[0],gap,{...motion[0],...narrow},...motion.slice(1)];
}
